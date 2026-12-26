import { useMemo, useState } from 'react'
import { Trash2 } from 'lucide-react'
import { supabase } from '../lib/supabase'
import {
  CREDIT_NOTE, computeAdvances, isCredit, parseAmount, resolveSelection, txLabel, txNote,
  type AdvanceKind, type EmployeeTx,
} from '../lib/employeeAdvances'

type SettleType = 'repayment' | 'salary_deduction'
type Props = {
  employeeId: string
  employeeName: string
  limit: number
  txs: EmployeeTx[]
  // Lignes cochées → montant à retirer (rien n'est coché au départ)
  draft: Record<string, string>
  setDraft: (d: Record<string, string>) => void
  // Net avant les lignes cochées : pour prévenir si on retient plus que le net
  netBeforeSelection: number
  range: { from: string; to: string }
  today: string
  reload: () => Promise<EmployeeTx[]>
}

const money = (n: number) => n.toLocaleString('fr-MA', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
const METHODS: [string, string][] = [['cash', 'نقدي'], ['transfer', 'تحويل بنكي'], ['check', 'شيك'], ['card', 'بطاقة'], ['other', 'أخرى']]

export default function SellerAdvancesPanel(p: Props) {
  const { employeeId, txs, draft, setDraft } = p
  const [addForm, setAddForm] = useState<{ kind: AdvanceKind; amount: string; date: string; method: string; notes: string } | null>(null)
  const [settleForm, setSettleForm] = useState<{ type: SettleType; date: string; method: string; notes: string } | null>(null)
  const [busy, setBusy] = useState(false)

  const { lines, owed, overpaid } = useMemo(() => computeAdvances(txs), [txs])
  const open = lines.filter(l => l.remaining > 0)
  const sel = resolveSelection(lines, draft)
  const paidById = new Map(lines.map(l => [l.id, l.paid]))

  const toggle = (id: string, remaining: number) => {
    const n = { ...draft }
    if (id in n) delete n[id]
    else n[id] = String(remaining)
    setDraft(n)
  }

  const run = async (job: () => Promise<void>) => {
    if (busy) return
    setBusy(true)
    try { await job() } catch (e: any) { alert(`❌ ${e?.message || e}`) } finally { setBusy(false) }
  }

  const saveAdd = () => run(async () => {
    if (!addForm) return
    const amount = parseAmount(addForm.amount)
    if (Number.isNaN(amount)) { alert('يرجى إدخال مبلغ صحيح'); return }
    if (!addForm.date) { alert('يرجى اختيار التاريخ'); return }
    if (p.limit > 0 && owed + amount > p.limit && !confirm(`⚠️ سيتجاوز الرصيد سقف السلفة (${money(p.limit)} د.م). هل تريد المتابعة؟`)) return
    const note = addForm.notes.trim()
    const { error } = await supabase.from('employee_transactions').insert({
      employee_id: employeeId,
      transaction_date: addForm.date,
      transaction_type: 'advance',
      amount,
      payment_method: addForm.method,
      notes: addForm.kind === 'credit' ? (note ? `${CREDIT_NOTE} — ${note}` : CREDIT_NOTE) : (note || null),
    })
    if (error) throw error
    setAddForm(null)
    await p.reload()
  })

  const openSettle = (type: SettleType) => {
    if (sel.error) { alert(sel.error); return }
    if (!sel.picked.length) { alert('حدد تسبيقا أو كريديا واحدا على الأقل'); return }
    // Retenue sur le salaire d'une période passée : datée dans cette période
    const date = type === 'salary_deduction' && p.today > p.range.to ? p.range.to : p.today
    setSettleForm({ type, date, method: 'cash', notes: '' })
  }

  const saveSettle = () => run(async () => {
    if (!settleForm) return
    if (!settleForm.date) { alert('يرجى اختيار التاريخ'); return }
    const tooEarly = sel.picked.find(x => settleForm.date < x.line.date)
    if (tooEarly) { alert(`تاريخ الأداء قبل تاريخ ${txLabel(tooEarly.line)} (${tooEarly.line.date})`); return }
    if (settleForm.type === 'salary_deduction') {
      if ((settleForm.date < p.range.from || settleForm.date > p.range.to)
        && !confirm('⚠️ التاريخ خارج الفترة المعروضة: لن يظهر هذا الاقتطاع في صافي هذه الفترة. هل تريد المتابعة؟')) return
      if (sel.total > p.netBeforeSelection + 0.005
        && !confirm(`⚠️ الاقتطاع (${money(sel.total)}) أكبر من الصافي (${money(p.netBeforeSelection)}). هل تريد المتابعة؟`)) return
    }
    // Un autre poste a pu enregistrer un paiement entre-temps
    const fresh = resolveSelection(computeAdvances(await p.reload()).lines, draft)
    if (fresh.error || fresh.picked.length !== sel.picked.length) {
      setSettleForm(null)
      alert(fresh.error || 'تغير الرصيد، راجع المبالغ من فضلك')
      return
    }
    const { error } = await supabase.from('employee_transactions').insert(fresh.picked.map(x => ({
      employee_id: employeeId,
      transaction_date: settleForm.date,
      transaction_type: settleForm.type,
      amount: x.amount,
      payment_method: settleForm.type === 'repayment' ? settleForm.method : 'other',
      notes: settleForm.notes.trim() || null,
      settles_transaction_id: x.line.id,
    })))
    if (error) throw error
    setSettleForm(null)
    setDraft({})
    await p.reload()
  })

  const remove = (t: EmployeeTx) => run(async () => {
    if (t.type === 'advance' && (paidById.get(t.id) || 0) > 0) { alert('احذف أولا الأداءات المرتبطة بهذا المبلغ'); return }
    if (!confirm(`حذف ${txLabel(t)} بمبلغ ${money(t.amount)} د.م (${t.date}) نهائيا؟`)) return
    const { error } = await supabase.from('employee_transactions').delete().eq('id', t.id)
    if (error) throw error
    const n = { ...draft }; delete n[t.id]; setDraft(n)
    await p.reload()
  })

  const field = 'mt-1 w-full border rounded-lg px-3 py-2'
  const history = [...txs].sort((a, b) => b.date.localeCompare(a.date) || b.created_at.localeCompare(a.created_at))

  return (
    <div className="border rounded-lg p-3 space-y-2">
      <div className="flex items-center justify-between gap-2">
        <span className="font-bold text-gray-800">التسبيقات والكريدي</span>
        <span>الباقي: <b className="text-red-600">{money(owed)} د.م</b></span>
      </div>
      {overpaid > 0 && <div className="text-xs text-green-700">أدى أكثر مما عليه: {money(overpaid)} د.م لصالحه</div>}
      <div className="flex flex-wrap gap-2">
        {(['advance', 'credit'] as AdvanceKind[]).map(kind => (
          <button key={kind} type="button" disabled={!employeeId || busy}
            onClick={() => setAddForm({ kind, amount: '', date: p.today, method: 'cash', notes: '' })}
            className={`flex-1 text-white font-bold px-3 py-2 rounded-lg disabled:opacity-50 ${kind === 'credit' ? 'bg-red-600 hover:bg-red-700' : 'bg-amber-500 hover:bg-amber-600'}`}>
            {kind === 'credit' ? '+ إضافة كريدي' : '+ إضافة تسبيق'}
          </button>
        ))}
      </div>

      {open.length > 0 && (
        <>
          <div className="flex items-center justify-between gap-2 text-xs text-gray-600">
            <span>حدد ما تريد خصمه أو تسديده، وغيّر المبلغ لأداء جزئي</span>
            <span className="flex gap-2 whitespace-nowrap">
              <button type="button" className="underline" onClick={() => setDraft(Object.fromEntries(open.map(l => [l.id, String(l.remaining)])))}>الكل</button>
              <button type="button" className="underline" onClick={() => setDraft({})}>لا شيء</button>
            </span>
          </div>
          {open.map(l => {
            const on = l.id in draft
            const amount = on ? parseAmount(draft[l.id]) : NaN
            const bad = on && (Number.isNaN(amount) || amount > l.remaining)
            return (
              <div key={l.id} className={`flex flex-wrap items-center gap-2 border-t pt-2 ${on ? '' : 'text-gray-600'}`}>
                <label className="flex items-center gap-2 flex-1 min-w-[160px]">
                  <input type="checkbox" checked={on} onChange={() => toggle(l.id, l.remaining)} />
                  <span>
                    <b className={isCredit(l) ? 'text-red-600' : 'text-amber-600'}>{txLabel(l)}</b> {l.date}{txNote(l) && ` — ${txNote(l)}`}
                    <span className="block text-xs text-gray-500">
                      الباقي {money(l.remaining)}{l.paid > 0 && ` من ${money(l.amount)} (مؤدى ${money(l.paid)})`}
                    </span>
                  </span>
                </label>
                {on && (
                  <span className="flex items-center gap-1">
                    <input value={draft[l.id]} inputMode="decimal" aria-label="المبلغ"
                      onChange={e => setDraft({ ...draft, [l.id]: e.target.value })}
                      className={`w-24 border rounded px-2 py-1 text-center font-bold ${bad ? 'border-red-500 bg-red-50' : ''}`} />
                    <span className={`text-xs w-10 ${bad ? 'text-red-600' : 'text-gray-500'}`}>{bad ? 'خطأ' : amount < l.remaining ? 'جزئي' : 'كلي'}</span>
                  </span>
                )}
              </div>
            )
          })}
          {Object.keys(draft).length > 0 && (
            <div className="border-t pt-2 space-y-2">
              {sel.error
                ? <div className="text-red-600 text-xs">{sel.error}</div>
                : <div className="flex justify-between font-bold"><span>المحدد ({sel.picked.length})</span><span className="text-red-600">{money(sel.total)} د.م</span></div>}
              <div className="flex flex-wrap gap-2">
                <button type="button" disabled={busy || !!sel.error} onClick={() => openSettle('salary_deduction')} className="flex-1 bg-indigo-600 text-white font-bold px-3 py-2 rounded-lg disabled:opacity-50">تأكيد الاقتطاع من الأجرة</button>
                <button type="button" disabled={busy || !!sel.error} onClick={() => openSettle('repayment')} className="flex-1 bg-emerald-600 text-white font-bold px-3 py-2 rounded-lg disabled:opacity-50">أداها البائع بيده</button>
              </div>
            </div>
          )}
        </>
      )}

      {history.length > 0 && (
        <details className="text-xs text-gray-600">
          <summary className="cursor-pointer">سجل العمليات ({history.length})</summary>
          {history.map(t => (
            <div key={t.id} className="flex items-center justify-between gap-2 border-t py-1">
              <span className="flex-1">{t.date} — {txLabel(t)}{txNote(t) && ` (${txNote(t)})`}</span>
              <span className={`font-bold ${t.type === 'advance' ? 'text-red-600' : 'text-green-700'}`}>{t.type === 'advance' ? '+' : '-'}{money(t.amount)}</span>
              <button type="button" title="حذف" disabled={busy} onClick={() => remove(t)} className="p-1 text-gray-400 hover:text-red-600"><Trash2 size={14} /></button>
            </div>
          ))}
        </details>
      )}

      {(addForm || settleForm) && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4">
          <div className="bg-white rounded-xl shadow-2xl w-full max-w-sm p-5 space-y-3">
            <h2 className="text-lg font-bold text-gray-900">
              {addForm ? (addForm.kind === 'credit' ? 'إضافة كريدي' : 'إضافة تسبيق') : settleForm!.type === 'repayment' ? 'أداء من البائع' : 'اقتطاع من الأجرة'} — {p.employeeName}
            </h2>
            {addForm ? (
              <>
                <p className="text-sm text-gray-600">الرصيد الحالي: <b className="text-red-600">{money(owed)} د.م</b></p>
                <label className="block text-sm">المبلغ (د.م)
                  <input value={addForm.amount} onChange={e => setAddForm({ ...addForm, amount: e.target.value })} inputMode="decimal" placeholder="0.00" className={`${field} text-lg font-bold`} />
                </label>
              </>
            ) : (
              <div className="text-sm bg-gray-50 rounded-lg p-2">
                {sel.picked.map(x => (
                  <div key={x.line.id} className="flex justify-between"><span>{txLabel(x.line)} {x.line.date} ({x.amount < x.line.remaining ? 'جزئي' : 'كلي'})</span><b>{money(x.amount)}</b></div>
                ))}
                <div className="flex justify-between border-t mt-1 pt-1 font-bold"><span>المجموع</span><span>{money(sel.total)} د.م</span></div>
                <div className="flex justify-between text-gray-600"><span>الباقي بعد الأداء</span><span>{money(owed - sel.total)} د.م</span></div>
              </div>
            )}
            <label className="block text-sm">التاريخ
              <input type="date" value={addForm ? addForm.date : settleForm!.date}
                onChange={e => addForm ? setAddForm({ ...addForm, date: e.target.value }) : setSettleForm({ ...settleForm!, date: e.target.value })} className={field} />
            </label>
            {(addForm || settleForm!.type === 'repayment') && (
              <label className="block text-sm">طريقة الأداء
                <select value={addForm ? addForm.method : settleForm!.method}
                  onChange={e => addForm ? setAddForm({ ...addForm, method: e.target.value }) : setSettleForm({ ...settleForm!, method: e.target.value })} className={field}>
                  {METHODS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                </select>
              </label>
            )}
            <label className="block text-sm">ملاحظة
              <input value={addForm ? addForm.notes : settleForm!.notes}
                onChange={e => addForm ? setAddForm({ ...addForm, notes: e.target.value }) : setSettleForm({ ...settleForm!, notes: e.target.value })} className={field} />
            </label>
            <div className="flex gap-2 pt-1">
              <button type="button" onClick={addForm ? saveAdd : saveSettle} disabled={busy} className="flex-1 bg-emerald-600 text-white font-bold rounded-lg py-2 disabled:opacity-50">{busy ? 'جاري الحفظ...' : 'حفظ'}</button>
              <button type="button" onClick={() => { setAddForm(null); setSettleForm(null) }} disabled={busy} className="flex-1 border rounded-lg py-2">إلغاء</button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
