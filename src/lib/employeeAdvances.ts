// Avances et crédits d'un employé : ce qui reste dû ligne par ligne.
// Table employee_transactions :
//   'advance'           argent pris par l'employé (crédit = note « كريدي »)
//   'repayment'         remboursé en main propre
//   'salary_deduction'  retenu sur son salaire
// Un règlement désigne son avance (settles_transaction_id). Sans lien (page
// Employés, anciennes lignes), il règle les avances les plus anciennes.

export const CREDIT_NOTE = 'كريدي'
export type AdvanceKind = 'advance' | 'credit'
export type EmployeeTx = {
  id: string
  date: string
  created_at: string
  type: 'advance' | 'repayment' | 'salary_deduction'
  amount: number
  notes: string
  settles: string | null
}
export type AdvanceLine = EmployeeTx & { paid: number; remaining: number }

const cents = (n: number) => Math.round((Number(n) || 0) * 100)

export const isCredit = (t: EmployeeTx) => t.type === 'advance' && t.notes.startsWith(CREDIT_NOTE)
export const txLabel = (t: EmployeeTx) =>
  t.type === 'repayment' ? 'تسديد' : t.type === 'salary_deduction' ? 'اقتطاع من الراتب' : isCredit(t) ? 'كريدي' : 'تسبيق'
export const txNote = (t: EmployeeTx) =>
  isCredit(t) ? t.notes.slice(CREDIT_NOTE.length).replace(/^ — /, '').trim() : t.notes

export function toEmployeeTx(rows: any[]): EmployeeTx[] {
  return (rows || [])
    .filter(t => ['advance', 'repayment', 'salary_deduction'].includes(String(t.transaction_type)))
    .map(t => ({
      id: String(t.id),
      date: String(t.transaction_date || '').slice(0, 10),
      created_at: String(t.created_at || ''),
      type: t.transaction_type,
      amount: Number(t.amount) || 0,
      notes: String(t.notes || ''),
      settles: t.settles_transaction_id || null,
    }))
}

/** Reste dû de chaque avance (plus anciennes d'abord), total dû et trop-perçu. */
export function computeAdvances(txs: EmployeeTx[]): { lines: AdvanceLine[]; owed: number; overpaid: number } {
  const lines = txs
    .filter(t => t.type === 'advance')
    .sort((a, b) => a.date.localeCompare(b.date) || a.created_at.localeCompare(b.created_at))
    .map(t => ({ t, left: cents(t.amount) }))
  const byId = new Map(lines.map(l => [l.t.id, l]))
  let free = 0
  for (const t of txs) {
    if (t.type === 'advance') continue
    let amt = cents(t.amount)
    const target = t.settles ? byId.get(t.settles) : undefined
    if (target) {
      const used = Math.min(target.left, amt)
      target.left -= used
      amt -= used
    }
    free += amt
  }
  for (const l of lines) {
    const used = Math.min(l.left, free)
    l.left -= used
    free -= used
  }
  return {
    lines: lines.map(({ t, left }) => ({ ...t, remaining: left / 100, paid: (cents(t.amount) - left) / 100 })),
    owed: lines.reduce((s, l) => s + l.left, 0) / 100,
    overpaid: free / 100,
  }
}

/** Montant saisi (« 150,5 » accepté) ; NaN si ce n'est pas un nombre positif. */
export function parseAmount(raw: string): number {
  const s = String(raw).trim().replace(/\s/g, '').replace(',', '.')
  if (!/^\d+(\.\d+)?$/.test(s)) return NaN
  const n = cents(Number(s)) / 100
  return n > 0 ? n : NaN
}

/** Lignes cochées avec leur montant ; error = première saisie à corriger. */
export function resolveSelection(lines: AdvanceLine[], draft: Record<string, string>) {
  const picked: { line: AdvanceLine; amount: number }[] = []
  let error = ''
  for (const line of lines) {
    if (!(line.id in draft) || line.remaining <= 0) continue
    const amount = parseAmount(draft[line.id])
    if (Number.isNaN(amount)) error = error || `أدخل مبلغا صحيحا (${txLabel(line)} ${line.date})`
    else if (cents(amount) > cents(line.remaining)) error = error || `المبلغ أكبر من الباقي ${line.remaining.toFixed(2)} (${txLabel(line)} ${line.date})`
    else picked.push({ line, amount })
  }
  return { picked, error, total: picked.reduce((s, p) => s + cents(p.amount), 0) / 100 }
}
