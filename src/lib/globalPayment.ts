// Paiement global d'un client ou d'un fournisseur : un seul versement réparti sur ses dettes, de la
// plus ancienne à la plus récente (la première est soldée avant de passer à la
// suivante). Une ligne `payments` par facture, toutes avec la même référence
// (GLB-…) : l'historique les montre comme un seul versement.
import { supabase } from './supabase'
import { invoicePaid, invoiceRemaining, invoiceTotal, isBillableInvoice, isChequeInvoice, newPaymentNumber, saveInvoicePaid } from './invoiceBalance'
import { currentActorName, insertPaymentRow, paymentMetaColumns, todayLocal } from './paymentMeta'

export const GLOBAL_PAYMENT_PREFIX = 'GLB-'

const cents = (n: number) => Math.round((Number(n) || 0) * 100)

export interface Debt {
  id: string
  kind: 'invoice' | 'purchase' | 'opening'
  // Compte qui a enregistré l'achat (dettes fournisseurs)
  by?: string
  number: string
  date: string | null
  orderId: string | null
  status: string | null
  total: number
  paid: number
  remaining: number
}

export interface DispatchLine {
  debt: Debt
  applied: number
  after: number
}

export interface DebtList {
  debts: Debt[]
  chequeRemaining: number
}

// Dettes du client, les plus anciennes d'abord. Les factures suivies par chèque
// ne sont pas réparties (leur payé suit l'état du chèque) : montant donné à part.
export async function loadClientDebts(clientId: string): Promise<DebtList> {
  const { data, error } = await supabase
    .from('invoices')
    .select('id, invoice_number, invoice_date, created_at, order_id, status, total_amount, paid_amount, amount_paid, payment_method, payments(amount, status, order_id)')
    .eq('client_id', clientId)
    .order('created_at', { ascending: true })
  if (error) throw error
  const open = ((data || []) as any[]).filter(inv => isBillableInvoice(inv) && invoiceRemaining(inv) > 0.009)
  const day = (inv: any) => String(inv.invoice_date || inv.created_at || '').slice(0, 10)
  const debts = open
    .filter(inv => !isChequeInvoice(inv))
    .sort((a, b) => day(a).localeCompare(day(b)) || String(a.created_at || '').localeCompare(String(b.created_at || '')))
    .map((inv): Debt => ({
      id: inv.id,
      kind: 'invoice',
      number: inv.invoice_number || String(inv.id).slice(0, 8),
      date: inv.invoice_date || inv.created_at || null,
      orderId: inv.order_id || null,
      status: inv.status || null,
      total: invoiceTotal(inv),
      paid: invoicePaid(inv),
      remaining: invoiceRemaining(inv),
    }))
  return {
    debts,
    chequeRemaining: open.filter(isChequeInvoice).reduce((s, inv) => s + cents(invoiceRemaining(inv)), 0) / 100,
  }
}

export const debtsTotal = (debts: Debt[]) => debts.reduce((s, d) => s + cents(d.remaining), 0) / 100

// Répartition (calculée en centimes : la somme tombe toujours juste)
export function planDispatch(debts: Debt[], amount: number): DispatchLine[] {
  let left = Math.max(0, cents(amount))
  return debts.map(debt => {
    const due = cents(debt.remaining)
    const applied = Math.min(due, left)
    left -= applied
    return { debt, applied: applied / 100, after: (due - applied) / 100 }
  })
}

export interface GlobalPaymentInput {
  clientId: string
  amount: number
  method: string
  date: string
  payer: string
  notes?: string
  checkNumber?: string
  bankName?: string
  // Encaissé par un commercial (sinon : caisse ouverte sur cet appareil)
  commercialId?: string | null
}

export interface GlobalPaymentResult {
  applied: number
  settled: number
  partial: number
  // Fournisseur payé plus que la dette : enregistré comme avance
  advance: number
  // Répartition arrêtée avant la fin : montant NON enregistré et raison
  notApplied: number
  error: string | null
}

export async function recordGlobalPayment(input: GlobalPaymentInput): Promise<GlobalPaymentResult> {
  // Soldes relus au moment d'enregistrer : un paiement a pu être fait ailleurs
  const { debts } = await loadClientDebts(input.clientId)
  const total = debtsTotal(debts)
  if (cents(input.amount) <= 0) throw new Error('يرجى إدخال مبلغ صحيح')
  if (cents(input.amount) > cents(total)) throw new Error(`المبلغ أكبر من إجمالي الدين (${total.toFixed(2)} MAD)`)

  let cashSessionId: string | null = null
  if (!input.commercialId && input.method === 'cash' && input.date === todayLocal()) {
    // Espèces reçues aujourd'hui : comptées dans la caisse ouverte sur cet appareil
    try { cashSessionId = localStorage.getItem('pos_cash_session_id') || null } catch {}
  }
  const reference = `${GLOBAL_PAYMENT_PREFIX}${Date.now()}-${Math.floor(Math.random() * 1000)}`
  const result: GlobalPaymentResult = { applied: 0, settled: 0, partial: 0, advance: 0, notApplied: 0, error: null }
  let appliedCents = 0

  for (const line of planDispatch(debts, input.amount)) {
    if (line.applied <= 0) break
    const { debt } = line
    // Le paiement d'abord : s'il échoue, la dette n'est pas touchée et on s'arrête
    const { error } = await insertPaymentRow('payments', {
      payment_number: newPaymentNumber(),
      invoice_id: debt.id,
      order_id: debt.orderId,
      client_id: input.clientId,
      amount: line.applied,
      payment_method: input.method,
      payment_date: input.date,
      status: 'completed',
      reference_number: reference,
      notes: input.notes?.trim() || 'دفعة إجمالية موزعة على الديون',
      ...(input.method === 'check' ? { check_number: input.checkNumber || null, bank_name_ar: input.bankName || null } : {}),
      ...(input.commercialId ? { collected_by: input.commercialId, payment_source: 'commercial' } : {}),
      ...(cashSessionId ? { cash_session_id: cashSessionId } : {}),
      ...paymentMetaColumns(input.payer),
    })
    if (error) {
      result.error = String(error.message || error.code || 'error')
      break
    }
    appliedCents += cents(line.applied)
    if (line.after <= 0.009) result.settled += 1
    else result.partial += 1
    const saved = await saveInvoicePaid(debt.id, debt.total, debt.paid + line.applied, debt.status, debt.orderId)
    if (saved.error) {
      // Paiement enregistré : le solde lu reste juste (il tient compte des
      // paiements), mais on ne continue pas avec une base qui refuse les écritures
      result.error = String(saved.error.message || 'error')
      break
    }
  }
  result.applied = appliedCents / 100
  result.notApplied = (cents(input.amount) - appliedCents) / 100
  return result
}

// ─── Fournisseurs ─────────────────────────────────────────────────────────
// Dette = solde d'ouverture + achats reçus − payé sur chaque achat − paiements
// généraux (supplier_payments). Même calcul que la page des dettes fournisseurs :
// les paiements généraux, rattachés à aucun achat, couvrent les plus anciennes.
const isChequePurchase = (p: any) => ['check', 'cheque'].includes(String(p?.payment_type || ''))

export async function loadSupplierDebts(supplierId: string): Promise<DebtList> {
  const [sup, pur, pay] = await Promise.all([
    supabase.from('suppliers').select('*').eq('id', supplierId).maybeSingle(),
    supabase.from('purchases').select('*').eq('supplier_id', supplierId).eq('status', 'received'),
    supabase.from('supplier_payments').select('amount').eq('supplier_id', supplierId),
  ])
  for (const r of [sup, pur, pay]) if (r.error) throw r.error

  const purchases = [...((pur.data || []) as any[])]
  const key = (p: any) => `${String(p.purchase_date || p.created_at || '').slice(0, 10)}|${p.created_at || ''}|${p.purchase_number || ''}`
  purchases.sort((a, b) => key(a).localeCompare(key(b)))

  const all: { debt: Debt; cheque: boolean }[] = []
  const opening = Number((sup.data as any)?.opening_balance) || 0
  if (opening > 0) {
    all.push({ cheque: false, debt: { id: 'opening', kind: 'opening', number: 'دين سابق', date: null, orderId: null, status: null, total: opening, paid: 0, remaining: opening } })
  }
  for (const p of purchases) {
    const total = cents(p.total_amount) / 100
    const paid = Math.min(Math.max(cents(p.paid_amount) / 100, 0), total)
    all.push({
      cheque: isChequePurchase(p),
      debt: {
        id: p.id, kind: 'purchase', number: p.purchase_number || String(p.id).slice(0, 8), date: p.purchase_date || p.created_at || null,
        by: p.recorded_by_name || '', orderId: null, status: p.payment_status || null, total, paid, remaining: (cents(total) - cents(paid)) / 100,
      },
    })
  }
  let general = Math.max(0, ((pay.data || []) as any[]).reduce((s, x) => s + cents(x.amount), 0))
  for (const { debt } of all) {
    const covered = Math.min(general, cents(debt.remaining))
    general -= covered
    debt.remaining = (cents(debt.remaining) - covered) / 100
  }
  const open = all.filter(x => x.debt.remaining > 0.009)
  return {
    debts: open.filter(x => !x.cheque).map(x => x.debt),
    chequeRemaining: open.filter(x => x.cheque).reduce((s, x) => s + cents(x.debt.remaining), 0) / 100,
  }
}

export interface SupplierGlobalPaymentInput {
  supplierId: string
  amount: number
  method: string
  date: string
  payer: string
  receiver: string
  notes?: string
}

export async function recordSupplierGlobalPayment(input: SupplierGlobalPaymentInput): Promise<GlobalPaymentResult> {
  if (cents(input.amount) <= 0) throw new Error('يرجى إدخال مبلغ صحيح')
  const { debts } = await loadSupplierDebts(input.supplierId)
  const reference = `${GLOBAL_PAYMENT_PREFIX}${Date.now()}-${Math.floor(Math.random() * 1000)}`
  const receiver = input.receiver.trim() || null
  const result: GlobalPaymentResult = { applied: 0, settled: 0, partial: 0, advance: 0, notApplied: 0, error: null }
  let appliedCents = 0

  const general = (amount: number, notes: string) => insertPaymentRow('supplier_payments', {
    supplier_id: input.supplierId,
    amount,
    payment_date: input.date,
    payment_method: input.method,
    reference_number: reference,
    received_by: receiver,
    notes: input.notes?.trim() || notes,
    ...paymentMetaColumns(input.payer),
  })

  for (const line of planDispatch(debts, input.amount)) {
    if (line.applied <= 0) break
    const { debt } = line
    if (debt.kind === 'opening') {
      const { error } = await general(line.applied, 'تسديد دين سابق')
      if (error) { result.error = String(error.message || 'error'); break }
    } else {
      // Le payé d'un achat vient de l'achat lui-même : mis à jour d'abord, et
      // remis comme avant si la ligne d'historique est refusée.
      const paid = (cents(debt.paid) + cents(line.applied)) / 100
      const remaining = Math.max(0, cents(debt.total) - cents(paid)) / 100
      const before = {
        paid_amount: debt.paid,
        remaining_amount: (cents(debt.total) - cents(debt.paid)) / 100,
        payment_status: debt.status,
      }
      const upd = await supabase.from('purchases').update({
        paid_amount: paid,
        remaining_amount: remaining,
        payment_status: remaining <= 0.009 ? 'paid' : 'partial',
      }).eq('id', debt.id)
      if (upd.error) { result.error = String(upd.error.message || 'error'); break }
      const { error } = await insertPaymentRow('purchase_payments', {
        purchase_id: debt.id,
        amount: line.applied,
        payment_date: input.date,
        payment_method: input.method,
        reference_number: reference,
        received_by: receiver,
        created_by: currentActorName(),
        paid_by_name: input.payer.trim() || null,
        notes: input.notes?.trim() || 'دفعة إجمالية موزعة على المشتريات',
      })
      if (error) {
        await supabase.from('purchases').update(before).eq('id', debt.id)
        result.error = String(error.message || 'error')
        break
      }
    }
    appliedCents += cents(line.applied)
    if (line.after <= 0.009) result.settled += 1
    else result.partial += 1
  }

  const extra = cents(input.amount) - cents(debtsTotal(debts))
  if (!result.error && extra > 0) {
    const { error } = await general(extra / 100, 'تسبيق للمورد')
    if (error) result.error = String(error.message || 'error')
    else { appliedCents += extra; result.advance = extra / 100 }
  }
  result.applied = appliedCents / 100
  result.notApplied = (cents(input.amount) - appliedCents) / 100
  return result
}
