// Supprimer des paiements (admin) : toutes les دفعات d'une facture, ou une seule.
//
// Un paiement client n'est jamais effacé : il passe à « ملغاة » avec qui / quand /
// pourquoi, et la dette de la facture revient. Les parts « مرتجع » ne sont pas des
// paiements : elles ne bougent qu'en annulant le retour.
import { supabase } from './supabase'
import { loadSale, withTrace, type SaleContext } from './deleteSale'
import { fetchOrderBalance, invoicePaid, invoiceTotal, isBillableInvoice, paymentsNet, saveInvoicePaid } from './invoiceBalance'
import { PAYMENT_DELETED_EVENT, PAYMENT_SAVED_EVENT } from './paymentMeta'
import { currentActor } from './returns'
import { removeRow, type DeleteSpec } from './deleteRecords'

const round2 = (n: number) => Math.round((Number(n) || 0) * 100) / 100
const isActive = (p: any) => ['completed', 'refunded'].includes(String(p?.status || 'completed'))
const isReturnPart = (p: any) => p?.payment_source === 'return'
/** Le statut « partiel / payé » n'a plus de sens après la suppression : il est recalculé */
const baseStatus = (s: any) => (['paid', 'partial'].includes(String(s || '')) ? 'sent' : s)

/** Historiques ouverts et page en cours : à recharger */
export const announcePaymentDeleted = () => {
  for (const name of [PAYMENT_SAVED_EVENT, PAYMENT_DELETED_EVENT]) window.dispatchEvent(new CustomEvent(name))
}

async function cancelPaymentRow(id: string, actorName: string, reason: string) {
  const { data, error } = await supabase.from('payments').select('notes').eq('id', id).maybeSingle()
  if (error) throw error
  const { error: upErr } = await supabase.from('payments')
    .update({ status: 'cancelled', notes: withTrace((data as any)?.notes, actorName, reason) }).eq('id', id)
  if (upErr) throw upErr
}

/** Statut de paiement recalculé, même pour une ancienne commande : l'admin l'a demandé. */
async function refreshOrder(orderId: string) {
  const { data, error } = await supabase.from('orders').select('*').eq('id', orderId).maybeSingle()
  if (error) throw error
  if (!data) return
  const { state } = await fetchOrderBalance(data as any)
  if ((data as any).payment_status === state) return
  const { error: upErr } = await supabase.from('orders').update({ payment_status: state }).eq('id', orderId)
  if (upErr) throw upErr
}

// Ce qui reste payé après la suppression : seulement la part des retours
const keptPaid = (ctx: SaleContext, invoiceId: string) =>
  Math.max(0, round2(paymentsNet(ctx.payments.filter(p => isReturnPart(p) && p.invoice_id === invoiceId))))

async function paidFields(invoiceId: string) {
  const { data, error } = await supabase.from('invoices')
    .select('id, total_amount, paid_amount, amount_paid, payment_method, status, order_id').eq('id', invoiceId).maybeSingle()
  if (error) throw error
  return data as any
}

export async function deleteInvoicePayments(invoiceId: string, reason: string) {
  const ctx = await loadSale(invoiceId)
  const actor = await currentActor()
  for (const p of ctx.payments) if (isActive(p) && !isReturnPart(p)) await cancelPaymentRow(String(p.id), actor.name, reason)
  // Paiement d'une autre commande rattaché par erreur : il ne paie pas cette facture
  if (ctx.foreignIds.length) {
    const { error } = await supabase.from('payments').update({ invoice_id: null }).in('id', ctx.foreignIds)
    if (error) throw error
  }
  // La facture en dernier : après une coupure elle paraît encore payée, on recommence
  for (const id of ctx.ownsOrder ? [...ctx.siblingIds, String(ctx.inv.id)] : [String(ctx.inv.id)]) {
    const inv = await paidFields(id)
    const { error } = await saveInvoicePaid(id, invoiceTotal(inv), keptPaid(ctx, id), baseStatus(inv.status), null)
    if (error) throw error
  }
  if (ctx.order) await refreshOrder(String(ctx.order.id))
}

export const invoicePaymentsSpec: DeleteSpec = {
  what: 'دفعات فواتير',
  load: ids => Promise.all(ids.map(async id => {
    const [ctx, inv] = await Promise.all([loadSale(id), paidFields(id)])
    const mine = ctx.payments.filter(p => isActive(p) && !isReturnPart(p))
    const amount = round2(Math.max(0, invoicePaid(inv, ctx.payments) - keptPaid(ctx, id)))
    return {
      id,
      title: String(ctx.inv.client_name || 'عميل عام'),
      sub: `#${ctx.inv.invoice_number || ''} · ${mine.length} دفعة`,
      amount,
      blocked: !isBillableInvoice(ctx.inv) && ctx.inv.status !== 'draft' ? 'فاتورة محذوفة'
        : amount <= 0.009 && mine.length === 0 ? 'لا توجد دفعات' : undefined,
    }
  })),
  effects: () => ['تلغى الدفعات وتبقى في السجل مع علامة « ملغاة ».', 'ترجع الفواتير إلى الديون (غير مدفوعة).', 'لا تحذف الفاتورة ولا يتغير المخزون.'],
  warning: items => {
    const sum = items.reduce((s, i) => s + (i.amount || 0), 0)
    return sum > 0.009 ? `سيزيد دين الزبناء بـ ${sum.toFixed(2)} MAD.` : null
  },
  remove: deleteInvoicePayments,
}

// ─── Une seule دفعة (سجل الدفعات) ─────────────────────────────────────────

export async function deleteClientPayment(paymentId: string, reason: string) {
  const { data, error } = await supabase.from('payments').select('*').eq('id', paymentId).maybeSingle()
  if (error) throw error
  const pay: any = data
  if (!pay) throw new Error('الدفعة غير موجودة')
  if (!isActive(pay)) return // déjà annulée
  if (isReturnPart(pay)) throw new Error('هذه الدفعة تابعة لمرتجع : ألغ المرتجع من صفحة المرتجعات')
  const signed = (pay.status === 'refunded' ? -1 : 1) * (Number(pay.amount) || 0)

  // Factures dont le payé contient ce versement
  let invoices: any[] = []
  const cols = 'id, total_amount, paid_amount, amount_paid, payment_method, status, order_id, payments(id, amount, status, order_id)'
  if (pay.invoice_id || pay.order_id) {
    const r = await supabase.from('invoices').select(cols).eq(pay.invoice_id ? 'id' : 'order_id', pay.invoice_id || pay.order_id)
    if (r.error) throw r.error
    invoices = ((r.data || []) as any[]).filter(isBillableInvoice)
  }
  const foreign = (inv: any) => pay.order_id && inv.order_id && pay.order_id !== inv.order_id

  // Le payé de la facture d'abord, le paiement ensuite : tant que le paiement est
  // actif, il compte dans le solde et recommencer donne le même résultat.
  let unlinked = signed
  for (const inv of invoices) {
    if (foreign(inv)) continue
    const own = (inv.payments || []).filter((p: any) => !p.order_id || !inv.order_id || p.order_id === inv.order_id)
    const before = invoicePaid(inv, own)
    let next: number
    if (pay.invoice_id) {
      next = Math.max(paymentsNet(own.filter((p: any) => p.id !== pay.id)), before - signed)
    } else {
      // Acompte de la commande : la facture ne le contient que si son payé dépasse ses propres paiements
      const part = Math.min(Math.max(0, unlinked), Math.max(0, before - Math.max(0, paymentsNet(own))))
      if (part <= 0.009) continue
      unlinked -= part
      next = before - part
    }
    const { error: e } = await saveInvoicePaid(inv.id, invoiceTotal(inv), Math.max(0, next), baseStatus(inv.status), null)
    if (e) throw e
  }
  const actor = await currentActor()
  await cancelPaymentRow(paymentId, actor.name, reason)
  const orderId = pay.order_id || invoices[0]?.order_id
  if (orderId) await refreshOrder(String(orderId))
}

/** Versement d'un achat : effacé (table sans statut), sa copie va au journal des suppressions. */
async function deletePurchasePayment(row: any, reason: string) {
  const { data, error } = await supabase.from('purchases').select('id, total_amount, paid_amount, remaining_amount, payment_status').eq('id', row.purchase_id).maybeSingle()
  if (error) throw error
  const pu: any = data
  if (pu) {
    const total = Number(pu.total_amount) || 0
    const paid = Math.max(0, round2((Number(pu.paid_amount) || 0) - (Number(row.amount) || 0)))
    const remaining = Math.max(0, round2(total - paid))
    const { error: e } = await supabase.from('purchases')
      .update({ paid_amount: paid, remaining_amount: remaining, payment_status: remaining <= 0.009 ? 'paid' : paid > 0 ? 'partial' : 'pending' })
      .eq('id', pu.id)
    if (e) throw e
  }
  try {
    await removeRow('purchase_payments', row.id, `دفعة شراء ${Number(row.amount || 0).toFixed(2)} MAD`, reason)
  } catch (e) {
    // Refusé : l'achat est remis comme avant
    if (pu) await supabase.from('purchases').update({ paid_amount: pu.paid_amount, remaining_amount: pu.remaining_amount, payment_status: pu.payment_status }).eq('id', pu.id)
    throw e
  }
}

async function findSupplierPayment(id: string) {
  for (const table of ['supplier_payments', 'purchase_payments'] as const) {
    const { data, error } = await supabase.from(table).select('*').eq('id', id).maybeSingle()
    if (error) throw error
    if (data) return { table, row: data as any }
  }
  return null
}

const payTitle = (p: any) => `${String(p?.payment_date || p?.created_at || '').slice(0, 10)}${p?.paid_by_name ? ` · ${p.paid_by_name}` : ''}`

export const onePaymentSpec = (supplier: boolean): DeleteSpec => ({
  what: 'دفعة',
  load: ids => Promise.all(ids.map(async id => {
    if (supplier) {
      const found = await findSupplierPayment(id)
      return { id, title: payTitle(found?.row), amount: Number(found?.row?.amount) || 0, blocked: found ? undefined : 'الدفعة غير موجودة' }
    }
    const { data, error } = await supabase.from('payments').select('*').eq('id', id).maybeSingle()
    if (error) throw error
    const p: any = data
    return {
      id,
      title: payTitle(p),
      amount: Number(p?.amount) || 0,
      blocked: !p ? 'الدفعة غير موجودة' : !isActive(p) ? 'ملغاة من قبل' : isReturnPart(p) ? 'تابعة لمرتجع : ألغ المرتجع من صفحة المرتجعات' : undefined,
    }
  })),
  effects: () => supplier
    ? ['تحذف الدفعة ويرجع المبلغ إلى دين المورد.']
    : ['تلغى الدفعة وتبقى في السجل مع علامة « ملغاة ».', 'يرجع المبلغ إلى دين الزبون.'],
  remove: async (id, reason) => {
    if (!supplier) return deleteClientPayment(id, reason)
    const found = await findSupplierPayment(id)
    if (!found) return
    if (found.table === 'purchase_payments') return deletePurchasePayment(found.row, reason)
    await removeRow('supplier_payments', id, `دفعة مورد ${Number(found.row.amount || 0).toFixed(2)} MAD`, reason)
  },
})
