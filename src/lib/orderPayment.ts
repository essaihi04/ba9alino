// Encaissement d'une commande et date de paiement prévue. UNE seule façon de
// l'écrire : saisie de commande (commercial, admin) et encaissement plus tard.
// Avant la vente, l'argent reçu est un acompte : la caisse le déduit à la vente.
import { supabase } from './supabase'
import {
  fetchOrderBalance, invoicePaid, invoiceRemaining, invoiceTotal, isBillableInvoice,
  newPaymentNumber, paymentStateOf, saveInvoicePaid, syncOrderPaymentStatus, type PaymentState,
} from './invoiceBalance'
import { insertPaymentRow, paymentMetaColumns, todayLocal } from './paymentMeta'

export interface OrderPay {
  /** true = argent reçu maintenant ; false = paiement plus tard */
  now: boolean
  /** Vide = tout le reste à payer */
  amount: string
  method: string
  /** Date d'encaissement */
  date: string
  payer: string
  /** Date de paiement prévue pour le reste */
  due: string
  bankName: string
  checkNumber: string
  checkDate: string
}

export const emptyOrderPay = (now = false, due = ''): OrderPay => ({
  now, amount: '', method: 'cash', date: todayLocal(), payer: '', due, bankName: '', checkNumber: '', checkDate: '',
})

const round2 = (n: number) => Math.round(n * 100) / 100
export const orderPayAmount = (pay: OrderPay, remaining: number) =>
  !pay.now ? 0 : pay.amount.trim() === '' ? round2(remaining) : round2(Number(pay.amount.replace(',', '.')) || 0)

/** Message (arabe) si la saisie n'est pas correcte, null sinon. */
export const orderPayError = (pay: OrderPay, remaining: number): string | null => {
  if (!pay.now) return null
  const amount = orderPayAmount(pay, remaining)
  if (!(amount > 0)) return 'يرجى إدخال مبلغ التحصيل'
  if (amount > remaining + 0.009) return `المبلغ يتجاوز المبلغ المتبقي (${remaining.toFixed(2)} MAD)`
  if (!pay.date) return 'يرجى إدخال تاريخ التحصيل'
  if (pay.date > todayLocal()) return 'تاريخ التحصيل لا يمكن أن يكون في المستقبل'
  if (pay.method === 'check' && !pay.checkNumber.trim()) return 'يرجى إدخال رقم الشيك'
  return null
}

/** Date prévue à garder : seulement s'il reste quelque chose à payer. */
export const orderPayDue = (pay: OrderPay, remaining: number) =>
  pay.due && orderPayAmount(pay, remaining) < remaining - 0.009 ? pay.due : null

type PayOrder = { id: string; client_id?: string | null; total_amount?: number | null; final_amount?: number | null }

/** `fresh` : commande créée à l'instant, sans facture ni paiement (rien à relire). */
export async function recordOrderPayment(
  order: PayOrder,
  pay: OrderPay,
  opts: { source?: string; collectedBy?: string | null; fresh?: boolean } = {},
): Promise<{ paid: number; state: PaymentState }> {
  const total = Number(order.final_amount || order.total_amount || 0)
  const before = opts.fresh ? { total, paid: 0, remaining: total } : await fetchOrderBalance(order)
  const problem = orderPayError(pay, before.remaining)
  if (problem) throw new Error(problem)
  const amount = orderPayAmount(pay, before.remaining)

  // Facture de la commande à créditer (celle qui a encore un reste) : le paiement
  // est alors vu partout (dettes, suivi client, ventes, commercial...)
  let target: any = null
  if (!opts.fresh) {
    const { data, error } = await supabase
      .from('invoices')
      .select('id, total_amount, paid_amount, amount_paid, status, order_id, payment_method, created_at, payments(amount, status, order_id)')
      .eq('order_id', order.id)
      .order('created_at', { ascending: true })
    if (error) throw error
    target = (data || []).filter(isBillableInvoice).find((inv: any) => invoiceRemaining(inv) > 0.009) || null
  }

  const { error: payError } = await insertPaymentRow('payments', {
    order_id: order.id,
    invoice_id: target?.id || null,
    payment_number: newPaymentNumber(),
    client_id: order.client_id || null,
    amount,
    payment_method: pay.method,
    payment_date: pay.date,
    status: 'completed',
    ...(pay.method === 'check' ? {
      check_number: pay.checkNumber.trim() || null,
      bank_name_ar: pay.bankName.trim() || null,
      check_deposit_date: pay.checkDate || null,
    } : {}),
    ...(opts.source ? { payment_source: opts.source } : {}),
    ...(opts.collectedBy ? { collected_by: opts.collectedBy } : {}),
    ...paymentMetaColumns(pay.payer),
  })
  if (payError) throw payError

  const paid = round2(before.paid + amount)
  const state = paymentStateOf(before.total, paid)
  if (target) {
    const { error } = await saveInvoicePaid(target.id, invoiceTotal(target), invoicePaid(target) + amount, target.status, order.id)
    if (error) throw error
  } else if (!opts.fresh) {
    await syncOrderPaymentStatus(order.id)
  }
  await supabase.from('orders')
    .update({ payment_method: pay.method, ...(opts.fresh ? { payment_status: state } : {}) })
    .eq('id', order.id)
  return { paid, state }
}

/** Date de paiement prévue : sur la commande et sur ses factures non soldées. */
export async function saveOrderDueDate(orderId: string, due: string | null) {
  const { error } = await supabase.from('orders').update({ debt_due_date: due }).eq('id', orderId)
  if (error) throw error
  const { data, error: readError } = await supabase
    .from('invoices')
    .select('id, total_amount, paid_amount, amount_paid, status, order_id, payment_method, payments(amount, status, order_id)')
    .eq('order_id', orderId)
  if (readError) throw readError
  const ids = (data || []).filter(isBillableInvoice).filter((i: any) => invoiceRemaining(i) > 0.009).map((i: any) => i.id)
  if (!ids.length) return
  const { error: invError } = await supabase.from('invoices').update({ debt_due_date: due }).in('id', ids)
  if (invError) throw invError
}

/** Argent déjà encaissé sur une commande (avant de l'annuler, la refuser ou la supprimer). */
export async function orderCollected(orderId: string): Promise<number> {
  const { data, error } = await supabase.from('payments').select('amount, status').eq('order_id', orderId)
  if (error) throw error
  return round2((data || []).reduce((s: number, p: any) =>
    s + (String(p.status || 'completed') === 'completed' ? Number(p.amount) || 0 : p.status === 'refunded' ? -(Number(p.amount) || 0) : 0), 0))
}

/** « 2026-12-26 » → « 26/12/2026 », sans passer par UTC */
export const dayLabel = (v?: string | null) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(v || ''))
  return m ? `${m[3]}/${m[2]}/${m[1]}` : ''
}
