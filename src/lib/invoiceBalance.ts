// Solde des factures et des commandes : UNE seule règle pour tout le système.
//
// Problème corrigé (2026-12-02) : la table `invoices` a deux paires de colonnes
// de paiement (`paid_amount`/`remaining_amount` et l'ancienne
// `amount_paid`/`amount_due`). Chaque écran n'en mettait à jour qu'une partie
// (parfois aucune, à cause d'une colonne `payment_status` qui n'existe pas sur
// `invoices`), puis chaque écran lisait des champs différents : une dette payée
// pouvait rester affichée ailleurs, et le statut de paiement des commandes
// n'était presque jamais mis à jour.
//
// Lecture : montant payé = le plus grand de paid_amount, amount_paid et de la
// somme des paiements de la facture (un écran qui a oublié un champ ne crée
// plus de fausse dette).
// Écriture : saveInvoicePaid() met à jour TOUS les champs + le statut, puis le
// statut de paiement de la commande liée.

import { supabase } from './supabase'

const num = (v: any) => {
  const n = Number(v)
  return Number.isFinite(n) ? n : 0
}
const round2 = (n: number) => Math.round(n * 100) / 100
const EPS = 0.009

export type PaymentState = 'paid' | 'partial' | 'unpaid'

// Factures qui ne sont pas des dettes : brouillons (mise en attente caisse) et annulées
export const isBillableInvoice = (inv: any) =>
  !['draft', 'cancelled', 'canceled'].includes(String(inv?.status || ''))

// Paiements encaissés moins remboursés
export const paymentsNet = (payments?: any[] | null) => {
  if (!Array.isArray(payments)) return 0
  let net = 0
  for (const p of payments) {
    const st = String(p?.status || 'completed')
    if (st === 'completed') net += num(p?.amount)
    else if (st === 'refunded') net -= num(p?.amount)
  }
  return net
}

// Vraie vente : passée en caisse, ni brouillon ni annulée. La facture préparée
// automatiquement avec une commande (sans session de caisse) n'en est pas une.
export const isRealSale = (inv: any) =>
  Boolean(inv?.cash_session_id) && !['draft', 'cancelled', 'canceled'].includes(String(inv?.status || ''))

export const invoiceTotal = (inv: any) => num(inv?.total_amount ?? inv?.final_amount)

const isChequeMethod = (m: any) => ['check', 'cheque'].includes(String(m || ''))
export const isChequeInvoice = (inv: any) => isChequeMethod(inv?.payment_method)

// Facture réglée (en tout ou partie) par chèque : méthode de la facture, ou au
// moins un paiement chèque encaissé. Sert uniquement au suivi des chèques :
// la dette, elle, est toujours le reste réel (invoiceRemaining), chèque ou non.
export const hasChequePayment = (inv: any) =>
  isChequeInvoice(inv) ||
  (Array.isArray(inv?.payments) && inv.payments.some((p: any) =>
    isChequeMethod(p?.payment_method) && String(p?.status || 'completed') === 'completed'))

export const invoicePaid = (inv: any, payments: any[] | null | undefined = inv?.payments) => {
  const total = invoiceTotal(inv)
  // Paiements d'une AUTRE commande rattachés à cette facture (ancien bug des
  // numéros de commande en double) : ils ne la paient pas. Avant, une vente à
  // crédit paraissait payée avec l'argent d'autres clients.
  if (Array.isArray(payments) && inv?.order_id) {
    payments = payments.filter((p: any) => !p?.order_id || p.order_id === inv.order_id)
  }
  const fromFields = Math.max(num(inv?.paid_amount), num(inv?.amount_paid))
  // Chèques : suivis explicitement (encaissé / rejeté) via les champs de la
  // facture ; la ligne de paiement du chèque reste même s'il est rejeté.
  const paid = isChequeInvoice(inv) ? fromFields : Math.max(fromFields, paymentsNet(payments), 0)
  return round2(total > 0 ? Math.min(paid, total) : paid)
}

export const invoiceRemaining = (inv: any, payments?: any[] | null) =>
  round2(Math.max(0, invoiceTotal(inv) - invoicePaid(inv, payments ?? inv?.payments)))

export const paymentStateOf = (total: number, paid: number): PaymentState => {
  if (total > 0 && paid >= total - EPS) return 'paid'
  if (paid > EPS) return 'partial'
  return total <= EPS ? 'paid' : 'unpaid'
}

// Charge une facture avec ses paiements pour connaître son solde AVANT un paiement
export async function fetchInvoiceBalance(invoiceId: string) {
  const { data, error } = await supabase
    .from('invoices')
    .select('id, total_amount, paid_amount, amount_paid, status, order_id, payment_method, payments(amount, status, order_id)')
    .eq('id', invoiceId)
    .maybeSingle()
  if (error) throw error
  if (!data) return null
  return {
    id: data.id as string,
    total: invoiceTotal(data),
    paid: invoicePaid(data),
    status: (data as any).status as string | null,
    order_id: (data as any).order_id as string | null,
  }
}

const isRetryableColumnError = (error: any) => {
  const code = String(error?.code || '')
  const msg = String(error?.message || '')
  return code === 'PGRST204' || code === '42703' || code === '428C9' || code === '23514' ||
    msg.includes('column') || msg.includes("Could not find the '")
}

// Écrit le nouveau montant payé d'une facture dans TOUS les champs + statut,
// puis met à jour le statut de paiement de la commande liée.
export async function saveInvoicePaid(
  invoiceId: string,
  total: number,
  newPaid: number,
  prevStatus?: string | null,
  orderId?: string | null
): Promise<{ error: any | null }> {
  const paid = round2(Math.max(0, newPaid))
  const remaining = round2(Math.max(0, total - paid))
  const keep = ['draft', 'cancelled', 'canceled'].includes(String(prevStatus || ''))
  const status = remaining <= EPS
    ? 'paid'
    : keep
      ? String(prevStatus)
      : paid > EPS ? 'partial' : (prevStatus && prevStatus !== 'paid' ? String(prevStatus) : 'sent')

  const attempts: any[] = [
    { paid_amount: paid, remaining_amount: remaining, amount_paid: paid, amount_due: remaining, status },
    { paid_amount: paid, remaining_amount: remaining, amount_paid: paid, status },
    { paid_amount: paid, remaining_amount: remaining, status },
    { paid_amount: paid, remaining_amount: remaining },
    { paid_amount: paid },
  ]
  let lastError: any = null
  for (const payload of attempts) {
    const { error } = await supabase.from('invoices').update(payload).eq('id', invoiceId)
    if (!error) { lastError = null; break }
    lastError = error
    if (!isRetryableColumnError(error)) break
  }
  if (lastError) return { error: lastError }

  if (orderId) {
    try { await syncOrderPaymentStatus(orderId) } catch (e) { console.warn('syncOrderPaymentStatus failed', e) }
  }
  return { error: null }
}

// Ajoute `amount` au payé d'une facture (solde lu AVANT l'insertion du paiement)
export async function addToInvoicePaid(
  before: { id: string; total: number; paid: number; status?: string | null; order_id?: string | null },
  amount: number
) {
  return saveInvoicePaid(before.id, before.total, before.paid + amount, before.status, before.order_id)
}

// ─── Commandes ────────────────────────────────────────────────────────────
// Payé d'une commande = le plus grand de :
//   (a) payé de ses factures (hors brouillons/annulées) + acomptes de la
//       commande pas encore rattachés à une facture ;
//   (b) tous les paiements portant cette commande (order_id), quelle que soit
//       leur facture. Nécessaire pour l'historique : à cause des numéros de
//       commande en double, la caisse rattachait les ventes à la facture d'une
//       AUTRE commande ; le paiement garde pourtant le bon order_id.

// Commandes créées AVANT la règle commune (déployée le 2026-12-02) : on garde
// leur statut de paiement ENREGISTRÉ (corrigé à la main si besoin) au lieu de
// le recalculer, et on ne le modifie plus automatiquement.
export const BALANCE_RULE_START = '2026-12-02T00:00:00Z'
export const isLegacyOrder = (order: { created_at?: string | null; order_date?: string | null } | null | undefined) => {
  const d = order?.created_at || order?.order_date
  if (!d) return true
  return new Date(d).getTime() < new Date(BALANCE_RULE_START).getTime()
}

export interface OrderBalance {
  total: number
  paid: number
  remaining: number
  state: PaymentState
  hasInvoice: boolean
  // Prochaine échéance (date du crédit) d'une facture non soldée, si connue
  dueDate: string | null
  // Vente en caisse de cette commande (numéro affiché sur la commande)
  sale: { id: string; number: string } | null
  // Date du dernier encaissement
  lastPaid: string | null
}

export const computeOrderBalance = (
  orderTotal: number,
  invoices: any[],
  orderPayments: any[]
): OrderBalance => {
  const billable = invoices.filter(isBillableInvoice)
  const total = billable.length > 0 ? billable.reduce((s, i) => s + invoiceTotal(i), 0) : num(orderTotal)
  const unlinked = orderPayments.filter(p => !p?.invoice_id)
  const viaInvoices = billable.reduce((s, i) => s + invoicePaid(i), 0) + paymentsNet(unlinked)
  const viaOrderPayments = paymentsNet(orderPayments)
  const paid = round2(Math.min(
    total > 0 ? total : Number.POSITIVE_INFINITY,
    Math.max(viaInvoices, viaOrderPayments, 0)
  ))
  const remaining = round2(Math.max(0, total - paid))
  const dueDates = billable
    .filter(i => invoiceRemaining(i) > EPS && i?.debt_due_date)
    .map(i => String(i.debt_due_date))
    .sort()
  const sale = invoices.find(isRealSale)
  const paidOn = [...orderPayments, ...billable.flatMap(i => (i?.payments || []).filter((p: any) => !p?.order_id || p.order_id === i.order_id))]
    .filter(p => p?.payment_date && String(p?.status || 'completed') === 'completed')
    .map(p => String(p.payment_date).slice(0, 10))
    .sort()
  return {
    lastPaid: paidOn[paidOn.length - 1] || null,
    sale: sale ? { id: String(sale.id), number: String(sale.invoice_number || '') } : null,
    total: round2(total),
    paid,
    remaining,
    state: paymentStateOf(total, paid),
    hasInvoice: billable.length > 0,
    dueDate: remaining > EPS ? (dueDates[0] || null) : null,
  }
}

const chunk = <T,>(arr: T[], size: number) => {
  const out: T[][] = []
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size))
  return out
}

// Soldes de plusieurs commandes en une fois (pour les listes)
export async function fetchOrderBalances(
  orders: { id: string; total_amount?: number | null; final_amount?: number | null }[]
): Promise<Map<string, OrderBalance>> {
  const result = new Map<string, OrderBalance>()
  const ids = orders.map(o => o.id).filter(Boolean)
  const invoicesByOrder = new Map<string, any[]>()
  const paymentsByOrder = new Map<string, any[]>()

  const invSelect = 'id, invoice_number, cash_session_id, order_id, total_amount, paid_amount, amount_paid, status, payment_method, debt_due_date, payments(amount, status, order_id, payment_date)'
  const paySelect = 'order_id, invoice_id, amount, status, payment_date'
  const add = (map: Map<string, any[]>, row: any) => {
    const k = String(row?.order_id)
    const list = map.get(k)
    if (list) list.push(row)
    else map.set(k, [row])
  }

  // Performance : avant, 2 requêtes par lot de 150 commandes, l'une après
  // l'autre (16 allers-retours pour 1 100 commandes). Pour une grande liste on
  // charge en 2 requêtes toutes les factures / paiements liés à une commande ;
  // sinon les lots partent en parallèle.
  const results: { data: any[] | null; error: any }[][] = ids.length > 300
    ? [await Promise.all([
        supabase.from('invoices').select(invSelect).not('order_id', 'is', null),
        supabase.from('payments').select(paySelect).not('order_id', 'is', null),
      ]) as any]
    : await Promise.all(chunk(ids, 150).map(part => Promise.all([
        supabase.from('invoices').select(invSelect).in('order_id', part),
        supabase.from('payments').select(paySelect).in('order_id', part),
      ]) as any))

  for (const [invRes, payRes] of results) {
    if (invRes.error) throw invRes.error
    if (payRes.error) throw payRes.error
    for (const inv of invRes.data || []) add(invoicesByOrder, inv)
    for (const p of payRes.data || []) add(paymentsByOrder, p)
  }

  for (const o of orders) {
    result.set(o.id, computeOrderBalance(
      num(o.final_amount ?? o.total_amount),
      invoicesByOrder.get(o.id) || [],
      paymentsByOrder.get(o.id) || []
    ))
  }
  return result
}

export async function fetchOrderBalance(order: { id: string; total_amount?: number | null; final_amount?: number | null }) {
  const map = await fetchOrderBalances([order])
  return map.get(order.id)!
}

// Recalcule et enregistre orders.payment_status à partir de ses factures/acomptes
export async function syncOrderPaymentStatus(orderId: string) {
  const { data: order, error } = await supabase
    .from('orders')
    .select('*') // final_amount n'existe pas partout : '*' évite une erreur de colonne
    .eq('id', orderId)
    .maybeSingle()
  if (error || !order) return
  const bal = await fetchOrderBalance(order as any)
  const stored = String((order as any).payment_status || '')
  let next: PaymentState = bal.state
  // Anciennes commandes : appelé seulement après une NOUVELLE action (paiement,
  // vente...). Avant, leur statut restait figé (un paiement partiel laissait
  // « غير مدفوع »). On le met à jour, sans jamais le faire régresser : leur
  // statut enregistré a pu être corrigé à la main et leurs factures sont
  // parfois incomplètes (ancien bug des numéros en double).
  if (isLegacyOrder(order as any)) {
    const rank: Record<string, number> = { unpaid: 0, partial: 1, paid: 2 }
    if (stored in rank && rank[stored] >= rank[next]) return
  }
  if (stored === next) return
  await supabase.from('orders').update({ payment_status: next }).eq('id', orderId)
}

// Numéro de paiement unique (l'ancien « dernier + 1 » créait des doublons)
export const newPaymentNumber = () =>
  `PAY-${Date.now()}-${String(Math.floor(Math.random() * 1000)).padStart(3, '0')}`

// ─── Remettre en dette (action manuelle de l'admin) ──────────────────────
// Un bon enregistré « payé » par erreur (vente modifiée, mauvais type de
// paiement...) repasse en NON PAYÉ :
//  - ses paiements sont ANNULÉS (status 'cancelled' : lignes gardées pour
//    l'historique, ils ne comptent plus nulle part, ni en caisse) ;
//  - les paiements d'AUTRES commandes rattachés par erreur à sa facture en
//    sont détachés (ils restent sur leur propre commande) ;
//  - ses factures repassent à 0 payé, statut 'sent' (dette).
// Rien n'est supprimé.
export async function markUnpaid(target: { orderId?: string | null; invoiceId?: string | null }) {
  const orderId = target.orderId || null
  let invoiceIds: string[] = []
  if (orderId) {
    const { data, error } = await supabase.from('invoices').select('id, status').eq('order_id', orderId)
    if (error) throw error
    invoiceIds = (data || []).filter(isBillableInvoice).map((i: any) => String(i.id))
  }
  if (target.invoiceId && !invoiceIds.includes(target.invoiceId)) invoiceIds.push(target.invoiceId)

  // Paiements de la commande
  if (orderId) {
    // Les parts de retours (المرتجعات) ne sont pas des paiements : on les garde
    const { error } = await supabase.from('payments').update({ status: 'cancelled' })
      .eq('order_id', orderId).eq('status', 'completed')
      .or('payment_source.is.null,payment_source.neq.return')
    if (error) throw error
  }
  for (const invId of invoiceIds) {
    const { data: pays, error } = await supabase.from('payments').select('id, order_id, status, payment_source').eq('invoice_id', invId)
    if (error) throw error
    const { data: inv } = await supabase.from('invoices').select('id, order_id, total_amount').eq('id', invId).maybeSingle()
    const invOrder = (inv as any)?.order_id || orderId
    const foreign = (pays || []).filter((p: any) => invOrder && p.order_id && p.order_id !== invOrder).map((p: any) => p.id)
    const own = (pays || []).filter((p: any) => !foreign.includes(p.id) && p.status === 'completed' && p.payment_source !== 'return').map((p: any) => p.id)
    if (foreign.length) {
      const r = await supabase.from('payments').update({ invoice_id: null }).in('id', foreign)
      if (r.error) throw r.error
    }
    if (own.length) {
      const r = await supabase.from('payments').update({ status: 'cancelled' }).in('id', own)
      if (r.error) throw r.error
    }
    const total = invoiceTotal(inv)
    const { error: upErr } = await saveInvoicePaid(invId, total, 0, 'sent', null)
    if (upErr) throw upErr
  }
  if (orderId) {
    const { error } = await supabase.from('orders').update({ payment_status: 'unpaid' }).eq('id', orderId)
    if (error) throw error
  } else if (target.invoiceId) {
    const { data: inv } = await supabase.from('invoices').select('order_id').eq('id', target.invoiceId).maybeSingle()
    if ((inv as any)?.order_id) await supabase.from('orders').update({ payment_status: 'unpaid' }).eq('id', (inv as any).order_id)
  }
}
