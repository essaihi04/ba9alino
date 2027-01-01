// Supprimer une vente (المبيعات), une commande (الطلبات) ou un achat (المشتريات), admin.
//
// « Supprimer » = ANNULER et retirer de la liste, jamais effacer la ligne : une
// ligne effacée laisserait ses paiements comptés sans vente, et aucune trace.
// Tout ce que la vente avait fait est défait :
//  1. ses retours sont annulés (stock, dette, avoir : règle de cancelReturn) ;
//  2. son stock revient (sync_reference_stock, targets = []) ;
//  3. ses paiements sont annulés (lignes gardées, ils ne comptent plus) ;
//  4. sa commande revient à « confirmée » ou est annulée, au choix ;
//  5. la facture passe à « annulée », avec qui / quand / pourquoi dans notes.
// Le statut est écrit EN DERNIER et chaque étape est rejouable : après une
// coupure, la vente est toujours dans la liste et il suffit de recommencer.
import { supabase } from './supabase'
import { fetchStockTotals, purchaseStockLines, syncReferenceStock, type StockLine } from './stockMovements'
import { isBillableInvoice, isRealSale } from './invoiceBalance'
import { cancelReturn, currentActor, logReturnEvent } from './returns'
import { isSoldStatus } from './orderStatus'
import { isBrowserOffline } from './offline/network'
import { normalizeUnitType, saleBaseFactor, variantsForLine } from '../utils/units'

// Début du journal stock_movements : une vente plus ancienne n'y figure pas,
// mais elle avait bien sorti ses lignes du stock.
const STOCK_JOURNAL_START = Date.parse('2026-12-09T17:53:00Z')

const isCancelled = (status: any) => ['cancelled', 'canceled'].includes(String(status || ''))
const round2 = (n: number) => Math.round((Number(n) || 0) * 100) / 100

async function soldStockLines(items: any[], warehouseId: string | null) {
  const cache = new Map<string, any[]>()
  const out: { product_id: string; warehouse_id: string | null; quantity: number }[] = []
  for (const l of items || []) {
    const pid = String(l?.product_id || '')
    const qty = Number(l?.quantity) || 0
    if (!pid || !qty) continue
    let variants = cache.get(pid)
    if (!variants) {
      const { data, error } = await supabase
        .from('product_variants')
        .select('id, unit_type, is_active, quantity_contained, primary_variant_id, base_factor')
        .eq('product_id', pid)
      if (error) throw error
      variants = (data || []).map((v: any) => ({ ...v, unit_type: normalizeUnitType(v.unit_type) }))
      cache.set(pid, variants)
    }
    const scoped = variantsForLine(variants as any[], String(l?.primary_variant_id || ''))
    const factor = saleBaseFactor(normalizeUnitType(String(l?.unit_type || 'unit')), scoped as any)
    out.push({ product_id: pid, warehouse_id: warehouseId, quantity: -(qty * factor) })
  }
  return out
}

export interface SaleContext {
  inv: any
  order: any | null
  /** Dernière vente de sa commande : la commande suit la suppression */
  ownsOrder: boolean
  /** Paiements à annuler */
  payments: any[]
  /** Paiements d'une AUTRE commande rattachés par erreur : seulement détachés */
  foreignIds: string[]
  /** Autres factures (jamais passées en caisse) de la même commande */
  siblingIds: string[]
  /** Une autre facture de la commande est passée en caisse : c'est elle qui a sorti le stock */
  soldElsewhere: boolean
}

export async function loadSale(invoiceId: string): Promise<SaleContext> {
  const payCols = 'id, amount, status, order_id, invoice_id, payment_source'
  const { data: inv, error } = await supabase
    .from('invoices')
    .select(`id, invoice_number, client_name, status, order_id, items, notes, total_amount, warehouse_id, cash_session_id, created_at, payments(${payCols})`)
    .eq('id', invoiceId)
    .maybeSingle()
  if (error) throw error
  if (!inv) throw new Error('الفاتورة غير موجودة')
  const row: any = inv
  const linked: any[] = Array.isArray(row.payments) ? row.payments : []
  const foreign = linked.filter(p => row.order_id && p.order_id && p.order_id !== row.order_id)
  const payments = linked.filter(p => !foreign.includes(p))

  let order: any = null
  let ownsOrder = false
  let siblingIds: string[] = []
  let soldElsewhere = false
  if (row.order_id) {
    const [ordRes, invRes, payRes] = await Promise.all([
      supabase.from('orders').select('id, order_number, status').eq('id', row.order_id).maybeSingle(),
      supabase.from('invoices').select('id, status, cash_session_id').eq('order_id', row.order_id),
      supabase.from('payments').select(payCols).eq('order_id', row.order_id),
    ])
    for (const r of [ordRes, invRes, payRes]) if (r.error) throw r.error
    order = ordRes.data || null
    const others = (invRes.data || []).filter((i: any) => i.id !== row.id)
    // Une autre vente existe pour cette commande (doublon) : la commande et ses
    // autres paiements lui appartiennent, on n'y touche pas.
    ownsOrder = !others.some(isRealSale)
    soldElsewhere = others.some((i: any) => i.cash_session_id)
    siblingIds = others.filter(isBillableInvoice).map((i: any) => String(i.id))
    if (ownsOrder) for (const p of (payRes.data || []) as any[]) if (!payments.some(x => x.id === p.id)) payments.push(p)
  }
  return { inv: row, order, ownsOrder, payments, foreignIds: foreign.map(p => String(p.id)), siblingIds, soldElsewhere }
}

export const withTrace = (notes: any, actorName: string, reason: string) =>
  [notes, `[حذف ${new Date().toLocaleString('fr-FR')} - ${actorName}]${reason ? ` ${reason}` : ''}`].filter(Boolean).join('\n')

// Argent vraiment encaissé : sans la part « retour » (pas un encaissement),
// moins ce qui a déjà été rendu.
const moneyReceived = (payments: any[]) => round2(payments.reduce((s, p) => {
  const st = String(p?.status || 'completed')
  if (st === 'refunded') return s - (Number(p.amount) || 0)
  return st === 'completed' && p.payment_source !== 'return' ? s + (Number(p.amount) || 0) : s
}, 0))

export interface SaleDeletionInfo {
  id: string
  number: string
  client: string
  total: number
  /** À rendre au client */
  received: number
  /** Commande qui suivra la suppression */
  orderNumber: string | null
  returns: number
  /** Le stock sorti reviendra */
  stockBack: boolean
  /** Commande livrée sans facture de vente (ancien système) : sortie de stock inconnue */
  stockUnknown?: boolean
  /** Achat : quantités qui sortiront du stock */
  lines?: StockLine[]
}

/** Ce que la suppression va défaire (relu en base au moment de confirmer). */
export async function previewSaleDeletion(invoiceId: string): Promise<SaleDeletionInfo> {
  const { inv, order, ownsOrder, payments } = await loadSale(invoiceId)
  const { data, error } = await supabase.from('returns').select('id').eq('invoice_id', invoiceId).in('status', ['validated', 'pending'])
  if (error) throw error
  return {
    id: inv.id,
    number: String(inv.invoice_number || ''),
    client: String(inv.client_name || ''),
    total: round2(inv.total_amount),
    received: Math.max(0, moneyReceived(payments)),
    orderNumber: order && ownsOrder && !isCancelled(order.status) ? String(order.order_number || '') : null,
    returns: (data || []).length,
    stockBack: Boolean(inv.cash_session_id || (order && isSoldStatus(order.status))),
  }
}

/** `keepOrder` : appelé par deleteOrder, qui annule la commande lui-même à la fin. */
export async function deleteSale(invoiceId: string, opts: { reason?: string; cancelOrder?: boolean; keepOrder?: boolean } = {}) {
  if (isBrowserOffline()) throw new Error('الحذف يحتاج الاتصال بالأنترنت')
  const first = await loadSale(invoiceId)
  if (isCancelled(first.inv.status)) return // déjà supprimée (autre poste, double clic)
  const number = String(first.inv.invoice_number || '')
  const reason = String(opts.reason || '').trim()
  const label = `حذف الفاتورة ${number}${reason ? ` : ${reason}` : ''}`
  const actor = await currentActor()

  // 1) Retours. Un avoir déjà dépensé bloque ici, avant toute autre écriture.
  const { data: rets, error: retErr } = await supabase
    .from('returns').select('id, settlement, status').eq('invoice_id', invoiceId).in('status', ['validated', 'pending'])
  if (retErr) throw retErr
  for (const r of (rets || []) as any[]) if (r.settlement !== 'ticket') await cancelReturn(r.id, label)
  for (const r of (rets || []) as any[]) {
    if (r.settlement !== 'ticket') continue
    // Ligne « مرتجع » du ticket : son stock repart avec celui de la facture
    const { error } = await supabase.from('returns').update({ status: 'cancelled' }).eq('id', r.id)
    if (error) throw error
    await logReturnEvent(r.id, 'cancelled', { reason: label }, actor)
  }

  // Relu après l'annulation des retours (elle change les paiements)
  const { inv, order, ownsOrder, payments, foreignIds, siblingIds, soldElsewhere } = await loadSale(invoiceId)

  // 2) Stock
  const soldBeforeJournal = Date.parse(inv.created_at) < STOCK_JOURNAL_START &&
    Boolean(inv.cash_session_id || (order && isSoldStatus(order.status) && !soldElsewhere))
  await syncReferenceStock({
    referenceType: 'invoice',
    referenceId: String(inv.id),
    type: 'sale',
    targets: [],
    baseline: soldBeforeJournal ? await soldStockLines(inv.items || [], inv.warehouse_id || null) : [],
    note: `حذف ${number}`,
  })

  // 3) Paiements
  const payIds = payments.filter(p => ['completed', 'refunded'].includes(String(p.status || 'completed'))).map(p => p.id)
  if (payIds.length) {
    const { error } = await supabase.from('payments').update({ status: 'cancelled' }).in('id', payIds)
    if (error) throw error
  }
  if (foreignIds.length) {
    const { error } = await supabase.from('payments').update({ invoice_id: null }).in('id', foreignIds)
    if (error) throw error
  }

  // 4) Commande
  if (order && ownsOrder && !opts.keepOrder && !isCancelled(order.status)) {
    const status = opts.cancelOrder ? 'cancelled' : isSoldStatus(order.status) ? 'confirmed' : order.status
    const { error } = await supabase.from('orders').update({ status, payment_status: 'unpaid' }).eq('id', order.id)
    if (error) throw error
    if (opts.cancelOrder && siblingIds.length) {
      const { error: sibErr } = await supabase.from('invoices').update({ status: 'cancelled' }).in('id', siblingIds)
      if (sibErr) throw sibErr
    }
  }

  // 5) La facture, en dernier
  const { error: upErr } = await supabase.from('invoices').update({
    status: 'cancelled',
    paid_amount: 0,
    amount_paid: 0,
    remaining_amount: 0,
    amount_due: 0,
    notes: withTrace(inv.notes, actor.name, reason),
  }).eq('id', inv.id)
  if (upErr) throw upErr
}

// ─── Commandes (page الطلبات) ─────────────────────────────────────────────
// Ses ventes sont d'abord supprimées (règle ci-dessus), puis ses acomptes, et
// la commande passe à « annulée » en dernier : rejouable après une coupure.

async function loadOrder(orderId: string) {
  const [ordRes, invRes, payRes] = await Promise.all([
    supabase.from('orders').select('id, order_number, status, notes, total_amount, client:clients(company_name_ar, company_name_en)').eq('id', orderId).maybeSingle(),
    supabase.from('invoices').select('id, status, cash_session_id, payments(id, amount, status, order_id, payment_source)').eq('order_id', orderId),
    supabase.from('payments').select('id, amount, status, order_id, payment_source').eq('order_id', orderId),
  ])
  for (const r of [ordRes, invRes, payRes]) if (r.error) throw r.error
  if (!ordRes.data) throw new Error('الطلب غير موجود')
  const invoices = ((invRes.data || []) as any[]).filter(i => !isCancelled(i.status))
  const payments: any[] = [...(payRes.data || [])]
  for (const i of invoices) for (const p of i.payments || []) {
    if ((!p.order_id || p.order_id === orderId) && !payments.some(x => x.id === p.id)) payments.push(p)
  }
  return { order: ordRes.data as any, invoices, payments }
}

export async function previewOrderDeletion(orderId: string): Promise<SaleDeletionInfo> {
  const { order, invoices, payments } = await loadOrder(orderId)
  let returns = 0
  if (invoices.length) {
    const { data, error } = await supabase.from('returns').select('id').in('invoice_id', invoices.map(i => i.id)).in('status', ['validated', 'pending'])
    if (error) throw error
    returns = (data || []).length
  }
  const sold = isSoldStatus(order.status)
  return {
    id: order.id,
    number: String(order.order_number || ''),
    client: String(order.client?.company_name_ar || order.client?.company_name_en || ''),
    total: round2(order.total_amount),
    received: Math.max(0, moneyReceived(payments)),
    orderNumber: null,
    returns,
    stockBack: invoices.some(i => i.cash_session_id) || (sold && invoices.length > 0),
    stockUnknown: sold && invoices.length === 0,
  }
}

export async function deleteOrder(orderId: string, opts: { reason?: string } = {}) {
  if (isBrowserOffline()) throw new Error('الحذف يحتاج الاتصال بالأنترنت')
  const first = await loadOrder(orderId)
  if (isCancelled(first.order.status)) return // déjà supprimée
  const reason = String(opts.reason || '').trim()
  for (const i of first.invoices) await deleteSale(i.id, { reason: reason || `حذف الطلب ${first.order.order_number || ''}`, keepOrder: true })

  // Relu : les acomptes sans facture restent à annuler
  const { order, payments } = await loadOrder(orderId)
  const ids = payments.filter(p => ['completed', 'refunded'].includes(String(p.status || 'completed'))).map(p => p.id)
  if (ids.length) {
    const { error } = await supabase.from('payments').update({ status: 'cancelled' }).in('id', ids)
    if (error) throw error
  }
  const actor = await currentActor()
  const { error } = await supabase.from('orders').update({
    status: 'cancelled',
    payment_status: 'unpaid',
    notes: withTrace(order.notes, actor.name, reason),
  }).eq('id', order.id)
  if (error) throw error
}

// ─── Achats (page المشتريات) ──────────────────────────────────────────────
// Même principe : la marchandise ressort du stock et l'achat passe à « annulé ».
// Ses versements (purchase_payments, sans statut) restent en base : ils ne
// comptent plus parce que les dettes ne lisent que les achats « received ».
async function loadPurchase(id: string) {
  const { data, error } = await supabase
    .from('purchases')
    .select('id, purchase_number, status, items, notes, total_amount, paid_amount, warehouse_id, supplier:suppliers(name_ar)')
    .eq('id', id)
    .maybeSingle()
  if (error) throw error
  if (!data) throw new Error('فاتورة الشراء غير موجودة')
  const row: any = data
  let items = row.items
  if (typeof items === 'string') { try { items = JSON.parse(items) } catch { items = [] } }
  return { row, lines: purchaseStockLines(Array.isArray(items) ? items : [], row.status, row.warehouse_id) }
}

export async function previewPurchaseDeletion(id: string): Promise<SaleDeletionInfo> {
  const { row, lines } = await loadPurchase(id)
  return {
    id: row.id,
    number: String(row.purchase_number || ''),
    client: String(row.supplier?.name_ar || 'مورد غير محدد'),
    total: round2(row.total_amount),
    received: Math.max(0, round2(row.paid_amount)),
    orderNumber: null,
    returns: 0,
    stockBack: lines.length > 0,
    lines,
  }
}

/** Produits dont le stock deviendrait négatif (marchandise déjà vendue). */
export async function purchaseShortages(infos: SaleDeletionInfo[]): Promise<number> {
  const out = new Map<string, { product: string; warehouse: string | null; qty: number }>()
  for (const l of infos.flatMap(i => i.lines || [])) {
    const warehouse = l.warehouse_id || null
    const key = `${l.product_id}|${warehouse || ''}`
    const e = out.get(key) || { product: l.product_id, warehouse, qty: 0 }
    e.qty += Number(l.quantity) || 0
    out.set(key, e)
  }
  const rows = [...out.values()]
  const short = new Set<string>()
  await Promise.all([...new Set(rows.map(r => r.warehouse))].map(async warehouse => {
    const part = rows.filter(r => r.warehouse === warehouse)
    const stock = await fetchStockTotals(part.map(r => r.product), warehouse)
    for (const r of part) if (r.qty > 0 && (stock[r.product] || 0) - r.qty < -0.0001) short.add(r.product)
  }))
  return short.size
}

export async function deletePurchase(id: string, opts: { reason?: string } = {}) {
  if (isBrowserOffline()) throw new Error('الحذف يحتاج الاتصال بالأنترنت')
  const { row, lines } = await loadPurchase(id)
  if (isCancelled(row.status)) return // déjà supprimé
  const actor = await currentActor()
  await syncReferenceStock({
    referenceType: 'purchase',
    referenceId: String(row.id),
    type: 'purchase',
    targets: [],
    baseline: lines, // ignoré si le journal connaît déjà cet achat
    note: `${row.purchase_number} (حذف)`,
  })
  const paid = round2(row.paid_amount)
  const reason = [String(opts.reason || '').trim(), paid > 0 ? `(المدفوع: ${paid.toFixed(2)} MAD)` : ''].filter(Boolean).join(' ')
  const { error } = await supabase.from('purchases').update({
    status: 'cancelled',
    paid_amount: 0,
    remaining_amount: 0,
    notes: withTrace(row.notes, actor.name, reason),
  }).eq('id', row.id)
  if (error) throw error
}
