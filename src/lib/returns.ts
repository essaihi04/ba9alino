// Retours clients (المرتجعات) — règles communes à l'admin, la caisse et le commercial.
//
// Un retour validé :
//  1. remet les produits au stock (stock_movements type 'return', réversible) ;
//  2. déduit d'abord le montant de la dette de la vente (paiement 'return') ;
//  3. le reste (vente déjà payée) : espèces rendues (paiement cash 'refunded'),
//     ou avoir du client (credit_amount), ou échange (avoir utilisé tout de suite).
// Chaque étape est inscrite dans return_events (qui / quand / quoi).
// Annuler un retour remet tout en place, et l'annulation est elle-même tracée.
import { supabase } from './supabase'
import { syncReferenceStock } from './stockMovements'
import { fetchInvoiceBalance, saveInvoicePaid, newPaymentNumber, invoiceRemaining, isBillableInvoice } from './invoiceBalance'
import { getActiveProfile } from './activeProfile'
import { normalizeUnitType, saleBaseFactor, variantsForLine } from '../utils/units'

export type ReturnStatus = 'pending' | 'validated' | 'refused' | 'cancelled'
export type ReturnSource = 'admin' | 'pos' | 'commercial'
/** Que faire du montant qui dépasse la dette de la vente */
export type RefundMode = 'cash' | 'credit' | 'exchange'

export interface ReturnLine {
  product_id: string
  primary_variant_id?: string | null
  unit_type: string
  product_name: string
  quantity: number
  unit_price: number
  total: number
}

export interface ReturnableLine extends ReturnLine {
  key: string
  sold: number
  already_returned: number
  max: number
}

export const RETURN_STATUS_LABELS: Record<ReturnStatus, string> = {
  pending: 'في الانتظار',
  validated: 'مقبول',
  refused: 'مرفوض',
  cancelled: 'ملغى',
}
export const RETURN_SOURCE_LABELS: Record<ReturnSource, string> = {
  admin: 'الإدارة',
  pos: 'الكايس',
  commercial: 'التجاري',
}
export const REFUND_MODE_LABELS: Record<RefundMode, string> = {
  cash: 'استرجاع نقدا',
  credit: 'رصيد (avoir)',
  exchange: 'استبدال بمنتوج آخر',
}
export const RETURN_EVENT_LABELS: Record<string, string> = {
  requested: 'طلب إرجاع',
  created: 'إنشاء الإرجاع',
  validated: 'قبول الإرجاع',
  stock: 'رجوع السلعة إلى المخزون',
  debt: 'خصم من الدين',
  cash_refund: 'استرجاع نقدي',
  credit: 'رصيد للزبون (avoir)',
  refused: 'رفض الطلب',
  cancelled: 'إلغاء الإرجاع',
  updated: 'تعديل الإرجاع',
  stock_reverted: 'إلغاء رجوع السلعة',
  debt_reverted: 'إرجاع الدين',
  cash_reverted: 'إلغاء الاسترجاع النقدي',
  credit_reverted: 'إلغاء الرصيد',
}

const round2 = (n: number) => Math.round((Number(n) || 0) * 100) / 100
export const returnLineKey = (l: { product_id: string; primary_variant_id?: string | null; unit_type?: string | null }) =>
  `${l.product_id}|${l.primary_variant_id || ''}|${normalizeUnitType(l.unit_type || 'unit')}`

// ─── Qui fait l'action (traçabilité) ─────────────────────────────────────
export async function currentActor(): Promise<{ id: string; name: string; role: string }> {
  const profile = getActiveProfile() || 'admin'
  if (profile === 'commercial') {
    return {
      id: localStorage.getItem('commercial_id') || '',
      name: localStorage.getItem('commercial_name') || 'تجاري',
      role: 'commercial',
    }
  }
  if (profile === 'employee') {
    return {
      id: localStorage.getItem('employee_id') || '',
      name: localStorage.getItem('employee_name') || 'موظف',
      role: 'employee',
    }
  }
  try {
    const { data } = await supabase.auth.getUser()
    const u: any = data?.user
    const meta = u?.user_metadata || {}
    return {
      id: String(u?.id || ''),
      name: String(meta.full_name || meta.name || meta.username || u?.email || 'admin'),
      role: 'admin',
    }
  } catch {
    return { id: '', name: 'admin', role: 'admin' }
  }
}

export async function logReturnEvent(returnId: string, action: string, details?: any, actor?: { id: string; name: string; role: string }) {
  const who = actor || await currentActor()
  const { error } = await supabase.from('return_events').insert({
    return_id: returnId,
    action,
    actor_id: who.id || null,
    actor_name: who.name || null,
    actor_role: who.role || null,
    details: details ?? null,
  })
  if (error) console.warn('Journal du retour non enregistré:', error)
}

// ─── Numéro RET-2026-0001 ─────────────────────────────────────────────────
async function nextReturnNumber(): Promise<string> {
  const year = new Date().getFullYear()
  const prefix = `RET-${year}-`
  const { data } = await supabase
    .from('returns')
    .select('return_number')
    .like('return_number', `${prefix}%`)
    .order('return_number', { ascending: false })
    .limit(1)
  const last = Number(String((data as any)?.[0]?.return_number || '').slice(prefix.length)) || 0
  return `${prefix}${String(last + 1).padStart(4, '0')}`
}

// ─── Ce qu'on peut encore rendre d'une vente ──────────────────────────────
export async function loadReturnableInvoice(invoiceId: string) {
  const { data: inv, error } = await supabase
    .from('invoices')
    .select('id, invoice_number, order_id, client_id, client_name, warehouse_id, cash_session_id, status, total_amount, paid_amount, amount_paid, payment_method, created_at, invoice_date, items, clients(company_name_ar), payments(amount, status, order_id)')
    .eq('id', invoiceId)
    .maybeSingle()
  if (error) throw error
  if (!inv) throw new Error('الفاتورة غير موجودة')

  const { data: prev, error: prevErr } = await supabase
    .from('returns')
    .select('id, status, items, settlement, return_number, created_at')
    .eq('invoice_id', invoiceId)
    .in('status', ['pending', 'validated'])
  if (prevErr) throw prevErr

  const returned = new Map<string, number>()
  for (const r of (prev || []) as any[]) {
    // Lignes « مرتجع » du ticket : rendues EN PLUS, pas prises sur ses propres ventes
    if (r.settlement === 'ticket') continue
    for (const it of (Array.isArray(r.items) ? r.items : []) as any[]) {
      const k = returnLineKey(it)
      returned.set(k, (returned.get(k) || 0) + (Number(it.quantity) || 0))
    }
  }

  // Lignes vendues (hors cadeaux), regroupées par produit + unité
  const sold = new Map<string, ReturnableLine>()
  for (const it of (Array.isArray((inv as any).items) ? (inv as any).items : []) as any[]) {
    if (!it?.product_id || it.is_gift) continue
    const qty = Number(it.quantity) || 0
    if (qty <= 0) continue
    const total = Number(it.total ?? it.line_total ?? 0) || qty * (Number(it.unit_price) || 0)
    const k = returnLineKey(it)
    const cur = sold.get(k)
    if (cur) {
      cur.sold += qty
      cur.total = round2(cur.total + total)
      cur.unit_price = cur.sold > 0 ? round2(cur.total / cur.sold) : cur.unit_price
    } else {
      sold.set(k, {
        key: k,
        product_id: String(it.product_id),
        primary_variant_id: it.primary_variant_id || null,
        unit_type: normalizeUnitType(it.unit_type || 'unit'),
        product_name: String(it.product_name || it.product_name_ar || it.name_ar || 'منتج'),
        quantity: 0,
        // Prix réellement payé (remise de ligne comprise)
        unit_price: qty > 0 ? round2(total / qty) : Number(it.unit_price) || 0,
        total,
        sold: qty,
        already_returned: 0,
        max: 0,
      })
    }
  }
  const lines = [...sold.values()].map(l => {
    const already = returned.get(l.key) || 0
    return { ...l, already_returned: already, max: Math.max(0, Number((l.sold - already).toFixed(3))) }
  })

  return {
    invoice: inv as any,
    lines,
    previous: (prev || []) as any[],
    remaining: isBillableInvoice(inv) ? invoiceRemaining(inv) : 0,
  }
}

// ─── Stock : quantité en unité de base ────────────────────────────────────
async function stockTargets(lines: ReturnLine[], warehouseId: string | null) {
  const cache = new Map<string, any[]>()
  const out: { product_id: string; warehouse_id: string | null; quantity: number }[] = []
  for (const l of lines) {
    const qty = Number(l.quantity) || 0
    if (!l.product_id || qty <= 0) continue
    let variants = cache.get(l.product_id)
    if (!variants) {
      const { data } = await supabase
        .from('product_variants')
        .select('id, unit_type, is_active, quantity_contained, primary_variant_id, base_factor')
        .eq('product_id', l.product_id)
      variants = (data || []).map((v: any) => ({ ...v, unit_type: normalizeUnitType(v.unit_type) }))
      cache.set(l.product_id, variants)
    }
    const scoped = variantsForLine(variants, l.primary_variant_id)
    const factor = saleBaseFactor(normalizeUnitType(l.unit_type || 'unit'), scoped)
    out.push({ product_id: l.product_id, warehouse_id: warehouseId, quantity: qty * factor })
  }
  return out
}

// ─── Avoir du client ──────────────────────────────────────────────────────
/** Avoir disponible = avoirs des retours validés − avoirs déjà utilisés en caisse */
export async function clientAvoirBalance(clientId: string): Promise<number> {
  if (!clientId) return 0
  const [{ data: rets }, { data: used }] = await Promise.all([
    supabase.from('returns').select('credit_amount').eq('client_id', clientId).eq('status', 'validated'),
    supabase.from('payments').select('amount').eq('client_id', clientId).eq('payment_method', 'avoir').eq('status', 'completed'),
  ])
  const credit = (rets || []).reduce((s: number, r: any) => s + (Number(r.credit_amount) || 0), 0)
  const spent = (used || []).reduce((s: number, p: any) => s + (Number(p.amount) || 0), 0)
  return round2(Math.max(0, credit - spent))
}

// ─── Créer un retour ──────────────────────────────────────────────────────
export async function createReturn(params: {
  invoiceId: string
  lines: ReturnLine[]
  source: ReturnSource
  /** true : validé tout de suite (admin, caisse) ; false : demande (commercial) */
  validateNow: boolean
  refundMode?: RefundMode
  reason?: string
  notes?: string
  cashSessionId?: string | null
  warehouseId?: string | null
}) {
  const lines = params.lines.filter(l => Number(l.quantity) > 0)
  if (lines.length === 0) throw new Error('اختر منتوجا واحدا على الأقل للإرجاع')

  // Contrôle : jamais plus que ce qui reste à rendre de la vente
  const { invoice, lines: returnable, previous } = await loadReturnableInvoice(params.invoiceId)
  const byKey = new Map(returnable.map(l => [l.key, l]))
  for (const l of lines) {
    const r = byKey.get(returnLineKey(l))
    if (!r) throw new Error(`${l.product_name} : غير موجود في هذه الفاتورة`)
    if (Number(l.quantity) > r.max + 1e-9) throw new Error(`${l.product_name} : أقصى كمية قابلة للإرجاع ${r.max}`)
  }

  const clean: ReturnLine[] = lines.map(l => ({
    product_id: l.product_id,
    primary_variant_id: l.primary_variant_id || null,
    unit_type: normalizeUnitType(l.unit_type || 'unit'),
    product_name: l.product_name,
    quantity: Number(l.quantity),
    unit_price: round2(l.unit_price),
    total: round2(Number(l.quantity) * Number(l.unit_price)),
  }))
  const total = round2(clean.reduce((s, l) => s + l.total, 0))

  // Même retour (mêmes produits, mêmes quantités) déjà fait il y a moins d'une
  // heure sur cette vente : le stock et la dette bougeraient deux fois
  const signature = (items: any[]) => items.map(i => `${returnLineKey(i)}=${Number(i.quantity)}`).sort().join('|')
  const twin = previous.find(r => r.settlement !== 'ticket' && Array.isArray(r.items) &&
    Date.now() - new Date(r.created_at).getTime() < 3600_000 && signature(r.items) === signature(clean))
  if (twin && !confirm(`⚠️ نفس الإرجاع مسجل قبل قليل (${twin.return_number}) بنفس المنتجات والكميات.\nهل هو إرجاع ثان فعلا؟`)) {
    throw new Error('تم الإلغاء: الإرجاع مسجل من قبل')
  }
  const actor = await currentActor()

  let inserted: any = null
  for (let attempt = 0; attempt < 3 && !inserted; attempt++) {
    const { data, error } = await supabase.from('returns').insert({
      return_number: await nextReturnNumber(),
      client_id: invoice.client_id || null,
      client_name: invoice.clients?.company_name_ar || invoice.client_name || null,
      invoice_id: invoice.id,
      invoice_number: invoice.invoice_number || null,
      order_id: invoice.order_id || null,
      warehouse_id: params.warehouseId || invoice.warehouse_id || null,
      cash_session_id: params.cashSessionId || null,
      status: 'pending',
      source: params.source,
      items: clean,
      total_amount: total,
      reason: params.reason || null,
      notes: params.notes || null,
      requested_by: actor.id || null,
      requested_by_name: actor.name || null,
    }).select('*').single()
    if (!error) inserted = data
    else if (String(error.code) !== '23505') throw error // 23505 : numéro déjà pris, on réessaie
  }
  if (!inserted) throw new Error('تعذر إنشاء رقم الإرجاع، حاول مرة أخرى')

  await logReturnEvent(inserted.id, params.validateNow ? 'created' : 'requested', {
    invoice_number: invoice.invoice_number,
    total,
    lines: clean.map(l => ({ name: l.product_name, qty: l.quantity, unit: l.unit_type, price: l.unit_price })),
    reason: params.reason || null,
  }, actor)

  if (params.validateNow) {
    await validateReturn(inserted.id, params.refundMode || 'credit', { cashSessionId: params.cashSessionId || null })
  }
  return inserted
}

// ─── Valider : stock + dette + espèces / avoir ────────────────────────────
export async function validateReturn(returnId: string, refundMode: RefundMode, opts?: { cashSessionId?: string | null; warehouseId?: string | null }) {
  const { data: ret, error } = await supabase.from('returns').select('*').eq('id', returnId).maybeSingle()
  if (error) throw error
  if (!ret) throw new Error('الإرجاع غير موجود')
  if ((ret as any).status !== 'pending') throw new Error('هذا الإرجاع ليس في الانتظار')
  const r: any = ret
  const actor = await currentActor()
  const lines: ReturnLine[] = Array.isArray(r.items) ? r.items : []
  const total = round2(Number(r.total_amount) || 0)
  const warehouseId = opts?.warehouseId || r.warehouse_id || null
  const cashSessionId = opts?.cashSessionId ?? r.cash_session_id ?? null
  if (refundMode === 'cash' && !cashSessionId) {
    // Le remboursement en espèces doit sortir d'une caisse ouverte (traçable)
    throw new Error('للاسترجاع نقدا يجب أن يكون الكايس مفتوحا (استعمل الكايس أو اختر رصيدا)')
  }

  // 1) Stock
  const targets = await stockTargets(lines, warehouseId)
  await syncReferenceStock({
    referenceType: 'return',
    referenceId: String(r.id),
    type: 'return',
    targets,
    note: String(r.return_number || ''),
  })
  await logReturnEvent(r.id, 'stock', { lines: targets.map(t => ({ product_id: t.product_id, base_qty: t.quantity })), warehouse_id: warehouseId }, actor)

  // 2) Dette de la vente
  let debt = 0
  if (r.invoice_id) {
    const before = await fetchInvoiceBalance(r.invoice_id)
    if (before && isBillableInvoice({ status: before.status })) {
      debt = round2(Math.min(total, Math.max(0, before.total - before.paid)))
      if (debt > 0) {
        const { error: payErr } = await supabase.from('payments').insert({
          payment_number: newPaymentNumber(),
          invoice_id: r.invoice_id,
          order_id: r.order_id || null,
          client_id: r.client_id || null,
          amount: debt,
          payment_method: 'return',
          payment_method_ar: 'مرتجع',
          status: 'completed',
          payment_date: new Date().toISOString().slice(0, 10),
          reference_number: r.return_number,
          payment_source: 'return',
          notes: `مرتجع ${r.return_number}`,
        })
        if (payErr) throw payErr
        const saved = await saveInvoicePaid(before.id, before.total, before.paid + debt, before.status, before.order_id)
        if (saved.error) throw saved.error
        await logReturnEvent(r.id, 'debt', { invoice_number: r.invoice_number, amount: debt, remaining_before: round2(before.total - before.paid) }, actor)
      }
    }
  }

  // 3) Le reste : espèces, avoir ou échange
  const rest = round2(total - debt)
  let cash = 0
  let credit = 0
  if (rest > 0) {
    if (refundMode === 'cash') {
      cash = rest
      const { error: cashErr } = await supabase.from('payments').insert({
        payment_number: newPaymentNumber(),
        client_id: r.client_id || null,
        amount: cash,
        payment_method: 'cash',
        payment_method_ar: 'نقدي',
        status: 'refunded',
        payment_date: new Date().toISOString().slice(0, 10),
        reference_number: r.return_number,
        payment_source: 'return',
        cash_session_id: cashSessionId,
        notes: `استرجاع نقدي — مرتجع ${r.return_number}`,
      })
      if (cashErr) throw cashErr
      await logReturnEvent(r.id, 'cash_refund', { amount: cash, cash_session_id: cashSessionId }, actor)
    } else {
      credit = rest
      await logReturnEvent(r.id, 'credit', { amount: credit, mode: refundMode }, actor)
    }
  }

  const settlement = [debt > 0 && 'debt', cash > 0 && 'cash', credit > 0 && (refundMode === 'exchange' ? 'exchange' : 'credit')].filter(Boolean) as string[]
  const { error: upErr } = await supabase.from('returns').update({
    status: 'validated',
    debt_amount: debt,
    cash_amount: cash,
    credit_amount: credit,
    settlement: settlement.length > 1 ? 'mixed' : settlement[0] || 'debt',
    warehouse_id: warehouseId,
    cash_session_id: cashSessionId,
    validated_by: actor.id || null,
    validated_by_name: actor.name || null,
    validated_at: new Date().toISOString(),
  }).eq('id', r.id)
  if (upErr) throw upErr
  await logReturnEvent(r.id, 'validated', { total, debt, cash, credit, refund_mode: refundMode }, actor)
  return { debt, cash, credit }
}

export async function refuseReturn(returnId: string, reason: string) {
  const actor = await currentActor()
  const { data, error } = await supabase.from('returns').update({ status: 'refused' })
    .eq('id', returnId).eq('status', 'pending').select('id')
  if (error) throw error
  if (!data || data.length === 0) throw new Error('هذا الإرجاع ليس في الانتظار')
  await logReturnEvent(returnId, 'refused', { reason }, actor)
}

// ─── Annuler un retour validé : tout est remis en place ───────────────────
export async function cancelReturn(returnId: string, reason: string) {
  const { data: ret, error } = await supabase.from('returns').select('*').eq('id', returnId).maybeSingle()
  if (error) throw error
  const r: any = ret
  if (!r) throw new Error('الإرجاع غير موجود')
  if (r.status === 'pending') return refuseReturn(returnId, reason)
  if (r.status !== 'validated') throw new Error('لا يمكن إلغاء هذا الإرجاع')
  // Retour saisi dans un ticket : stock et montant sont dans la facture elle-même
  if (r.settlement === 'ticket') throw new Error(`هذا المرتجع سطر في الفاتورة ${r.invoice_number || ''} : عدّل الفاتورة في الكايس واحذف السطر`)
  const actor = await currentActor()

  // L'avoir déjà dépensé ne peut pas être repris
  const credit = Number(r.credit_amount) || 0
  if (credit > 0 && r.client_id) {
    const balance = await clientAvoirBalance(r.client_id)
    if (balance + 1e-6 < credit) {
      throw new Error(`لا يمكن الإلغاء : الزبون استعمل الرصيد (المتبقي ${balance.toFixed(2)} من ${credit.toFixed(2)})`)
    }
  }

  // 1) Stock : le retour n'apporte plus rien
  await syncReferenceStock({ referenceType: 'return', referenceId: String(r.id), type: 'return', targets: [], note: `إلغاء ${r.return_number}` })
  await logReturnEvent(r.id, 'stock_reverted', null, actor)

  // 2) Paiements du retour annulés (gardés pour l'historique)
  const { data: pays, error: payErr } = await supabase.from('payments')
    .select('id, payment_method, amount, status')
    .eq('reference_number', r.return_number).eq('payment_source', 'return')
  if (payErr) throw payErr
  const ids = (pays || []).filter((p: any) => ['completed', 'refunded'].includes(String(p.status))).map((p: any) => p.id)
  if (ids.length) {
    const { error: cErr } = await supabase.from('payments').update({ status: 'cancelled' }).in('id', ids)
    if (cErr) throw cErr
  }

  // 3) La dette de la vente revient
  const debt = Number(r.debt_amount) || 0
  if (debt > 0 && r.invoice_id) {
    const bal = await fetchInvoiceBalance(r.invoice_id)
    if (bal) {
      const saved = await saveInvoicePaid(bal.id, bal.total, Math.max(0, bal.paid - debt), bal.status, bal.order_id)
      if (saved.error) throw saved.error
    }
    await logReturnEvent(r.id, 'debt_reverted', { amount: debt }, actor)
  }
  if ((Number(r.cash_amount) || 0) > 0) await logReturnEvent(r.id, 'cash_reverted', { amount: Number(r.cash_amount) }, actor)
  if (credit > 0) await logReturnEvent(r.id, 'credit_reverted', { amount: credit }, actor)

  const { error: upErr } = await supabase.from('returns').update({ status: 'cancelled' }).eq('id', r.id)
  if (upErr) throw upErr
  await logReturnEvent(r.id, 'cancelled', { reason }, actor)
}

// ─── Lignes « مرتجع » d'un ticket de caisse ───────────────────────────────
// Le total et le stock sont déjà dans la facture (quantité négative) : ici on
// inscrit seulement le retour dans la page المرتجعات et son journal.
// Rejouable : relit la facture enregistrée et n'écrit que si quelque chose change.
export async function syncTicketReturn(invoiceId: string) {
  const { data: inv, error } = await supabase
    .from('invoices')
    .select('id, invoice_number, order_id, client_id, client_name, warehouse_id, cash_session_id, items')
    .eq('id', invoiceId)
    .maybeSingle()
  if (error) throw error
  if (!inv) return
  const invoice: any = inv
  const lines: ReturnLine[] = ((Array.isArray(invoice.items) ? invoice.items : []) as any[])
    .filter(it => it?.product_id && Number(it.quantity) < 0)
    .map(it => {
      const quantity = Math.abs(Number(it.quantity))
      const total = round2(Math.abs(Number(it.total ?? quantity * Number(it.unit_price || 0))))
      return {
        product_id: String(it.product_id),
        primary_variant_id: it.primary_variant_id || null,
        unit_type: normalizeUnitType(it.unit_type || 'unit'),
        product_name: String(it.product_name || 'منتج'),
        quantity,
        unit_price: round2(total / quantity),
        total,
      }
    })

  const { data: rows, error: readErr } = await supabase
    .from('returns')
    .select('id, items')
    .eq('invoice_id', invoiceId)
    .eq('settlement', 'ticket')
    .eq('status', 'validated')
    .limit(1)
  if (readErr) throw readErr
  const existing: any = (rows || [])[0] || null
  if (!existing && lines.length === 0) return

  const actor = await currentActor()
  const total = round2(lines.reduce((s, l) => s + l.total, 0))
  const details = {
    invoice_number: invoice.invoice_number,
    total,
    lines: lines.map(l => ({ name: l.product_name, qty: l.quantity, unit: l.unit_type, price: l.unit_price })),
  }

  if (existing) {
    const sign = (ls: any[]) => JSON.stringify((ls || []).map(l => [returnLineKey(l), Number(l.quantity), Number(l.total)]).sort())
    if (lines.length === 0) {
      const { error: e } = await supabase.from('returns').update({ status: 'cancelled' }).eq('id', existing.id)
      if (e) throw e
      await logReturnEvent(existing.id, 'cancelled', { reason: `حذف السطر من الفاتورة ${invoice.invoice_number || ''}` }, actor)
    } else if (sign(existing.items) !== sign(lines)) {
      const { error: e } = await supabase.from('returns').update({ items: lines, total_amount: total }).eq('id', existing.id)
      if (e) throw e
      await logReturnEvent(existing.id, 'updated', details, actor)
    }
    return
  }

  for (let attempt = 0; attempt < 3; attempt++) {
    const { data, error: insErr } = await supabase.from('returns').insert({
      return_number: await nextReturnNumber(),
      client_id: invoice.client_id || null,
      client_name: invoice.client_name || null,
      invoice_id: invoice.id,
      invoice_number: invoice.invoice_number || null,
      order_id: invoice.order_id || null,
      warehouse_id: invoice.warehouse_id || null,
      cash_session_id: invoice.cash_session_id || null,
      status: 'validated',
      source: 'pos',
      items: lines,
      total_amount: total,
      settlement: 'ticket',
      requested_by: actor.id || null,
      requested_by_name: actor.name || null,
      validated_by: actor.id || null,
      validated_by_name: actor.name || null,
      validated_at: new Date().toISOString(),
    }).select('id').single()
    if (!insErr) {
      await logReturnEvent((data as any).id, 'created', details, actor)
      return
    }
    if (String(insErr.code) !== '23505') throw insErr // 23505 : numéro déjà pris
  }
  throw new Error('تعذر إنشاء رقم الإرجاع')
}

export async function fetchReturnEvents(returnId: string) {
  const { data, error } = await supabase
    .from('return_events')
    .select('*')
    .eq('return_id', returnId)
    .order('created_at', { ascending: true })
  if (error) throw error
  return data || []
}
