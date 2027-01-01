// Supprimer une vente (page المبيعات, admin).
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
import { syncReferenceStock } from './stockMovements'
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

interface SaleContext {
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
}

async function loadSale(invoiceId: string): Promise<SaleContext> {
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
    siblingIds = others.filter(isBillableInvoice).map((i: any) => String(i.id))
    if (ownsOrder) for (const p of (payRes.data || []) as any[]) if (!payments.some(x => x.id === p.id)) payments.push(p)
  }
  return { inv: row, order, ownsOrder, payments, foreignIds: foreign.map(p => String(p.id)), siblingIds }
}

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
  }
}

export async function deleteSale(invoiceId: string, opts: { reason?: string; cancelOrder?: boolean } = {}) {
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
  const { inv, order, ownsOrder, payments, foreignIds, siblingIds } = await loadSale(invoiceId)

  // 2) Stock
  const soldBeforeJournal = Date.parse(inv.created_at) < STOCK_JOURNAL_START &&
    Boolean(inv.cash_session_id || (order && isSoldStatus(order.status)))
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
  if (order && ownsOrder && !isCancelled(order.status)) {
    const status = opts.cancelOrder ? 'cancelled' : isSoldStatus(order.status) ? 'confirmed' : order.status
    const { error } = await supabase.from('orders').update({ status, payment_status: 'unpaid' }).eq('id', order.id)
    if (error) throw error
    if (opts.cancelOrder && siblingIds.length) {
      const { error: sibErr } = await supabase.from('invoices').update({ status: 'cancelled' }).in('id', siblingIds)
      if (sibErr) throw sibErr
    }
  }

  // 5) La facture, en dernier
  const trace = `[حذف ${new Date().toLocaleString('fr-FR')} - ${actor.name}]${reason ? ` ${reason}` : ''}`
  const { error: upErr } = await supabase.from('invoices').update({
    status: 'cancelled',
    paid_amount: 0,
    amount_paid: 0,
    remaining_amount: 0,
    amount_due: 0,
    notes: [inv.notes, trace].filter(Boolean).join('\n'),
  }).eq('id', inv.id)
  if (upErr) throw upErr
}
