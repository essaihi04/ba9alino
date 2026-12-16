import { useEffect, useMemo, useState } from 'react'
import { createPortal } from 'react-dom'
import { CheckCircle, Wallet, X } from 'lucide-react'
import { useBackHandler } from '../lib/navigation'
import { emptyPaymentMeta } from '../lib/paymentMeta'
import { debtsTotal, loadClientDebts, loadSupplierDebts, planDispatch, recordGlobalPayment, recordSupplierGlobalPayment, type Debt, type GlobalPaymentResult } from '../lib/globalPayment'
import PaymentMetaFields from './PaymentMetaFields'
import PaymentHistory from './PaymentHistory'
import SubmitButton from './SubmitButton'

const CLIENT_METHODS = [
  ['cash', 'نقدي'],
  ['check', 'شيك'],
  ['bank_transfer', 'تحويل بنكي'],
  ['card', 'بطاقة'],
] as const
const SUPPLIER_METHODS = [
  ['cash', 'نقدي'],
  ['check', 'شيك'],
  ['transfer', 'تحويل بنكي'],
] as const

// Un versement réparti sur toutes les dettes d'un client (ou toutes nos dettes
// chez un fournisseur), la plus ancienne d'abord, avec l'aperçu de la répartition avant de valider.
export default function GlobalPaymentModal({ kind = 'client', id, name, commercialId, onClose, onSaved }: {
  kind?: 'client' | 'supplier'
  id: string
  name: string
  commercialId?: string | null
  onClose: () => void
  onSaved?: (result: GlobalPaymentResult) => void | Promise<void>
}) {
  const supplier = kind === 'supplier'
  const [debts, setDebts] = useState<Debt[] | null>(null)
  const [chequeRemaining, setChequeRemaining] = useState(0)
  const [loadError, setLoadError] = useState(false)
  const [amount, setAmount] = useState('')
  const [method, setMethod] = useState('cash')
  const [checkNumber, setCheckNumber] = useState('')
  const [bankName, setBankName] = useState('')
  const [receiver, setReceiver] = useState('')
  const [meta, setMeta] = useState(emptyPaymentMeta)
  const [saving, setSaving] = useState(false)
  useBackHandler(true, () => { if (!saving) onClose() }, 10)

  useEffect(() => {
    let cancelled = false
    ;(supplier ? loadSupplierDebts(id) : loadClientDebts(id))
      .then(r => { if (!cancelled) { setDebts(r.debts); setChequeRemaining(r.chequeRemaining) } })
      .catch(e => { console.error('Debts load failed:', e); if (!cancelled) setLoadError(true) })
    return () => { cancelled = true }
  }, [supplier, id])

  const value = parseFloat(amount) || 0
  const total = debts ? debtsTotal(debts) : 0
  const above = value > total + 0.004
  // Fournisseur : le surplus est une avance ; client : refusé
  const tooMuch = above && !supplier
  const plan = useMemo(() => planDispatch(debts || [], tooMuch ? 0 : value), [debts, value, tooMuch])
  const settled = plan.filter(l => l.applied > 0 && l.after <= 0.009).length

  const save = async () => {
    if (saving || !debts) return
    if (value <= 0) return alert('يرجى إدخال مبلغ صحيح')
    if (tooMuch) return alert(`المبلغ أكبر من إجمالي الدين (${total.toFixed(2)} MAD)`)
    if (!meta.date) return alert('يرجى تحديد تاريخ الدفع')
    if (method === 'check' && !checkNumber.trim()) return alert('يرجى إدخال رقم الشيك')
    setSaving(true)
    try {
      const r = supplier
        ? await recordSupplierGlobalPayment({
            supplierId: id, amount: value, method, date: meta.date, payer: meta.payer, receiver,
            notes: method === 'check' ? `شيك رقم ${checkNumber.trim()}${bankName.trim() ? ` - ${bankName.trim()}` : ''}` : '',
          })
        : await recordGlobalPayment({
            clientId: id, amount: value, method, date: meta.date, payer: meta.payer,
            checkNumber: checkNumber.trim(), bankName: bankName.trim(), commercialId,
          })
      try { await onSaved?.(r) } catch (e) { console.error('Refresh after payment failed:', e) }
      if (r.error) {
        alert(`⚠️ تم تسجيل ${r.applied.toFixed(2)} MAD فقط، ولم يُسجل ${r.notApplied.toFixed(2)} MAD.\nالسبب: ${r.error}`)
      } else {
        alert(`✅ تم تسجيل ${r.applied.toFixed(2)} MAD\n• فواتير سُددت بالكامل: ${r.settled}\n• فواتير سُددت جزئياً: ${r.partial}${r.advance > 0 ? `\n• تسبيق للمورد: ${r.advance.toFixed(2)} MAD` : ''}`)
      }
      onClose()
    } catch (e: any) {
      console.error('Global payment failed:', e)
      alert(`❌ ${e?.message || 'حدث خطأ أثناء تسجيل الدفعة'}`)
    } finally {
      setSaving(false)
    }
  }

  const input = 'w-full px-3 py-2 border border-gray-300 rounded-lg focus:border-green-500 focus:outline-none'
  return createPortal(
    <div className="fixed inset-0 z-[90] bg-black/50 flex items-center justify-center p-2 sm:p-4" dir="rtl" onClick={() => { if (!saving) onClose() }}>
      <div role="dialog" aria-modal="true" aria-label="دفعة إجمالية" className="bg-white text-gray-800 rounded-xl shadow-2xl w-full max-w-xl max-h-[94vh] flex flex-col" onClick={e => e.stopPropagation()}>
        <div className="flex items-center justify-between px-4 py-3 border-b">
          <h3 className="font-bold flex items-center gap-2"><Wallet className="text-green-600" size={20} /> دفعة إجمالية {supplier ? 'للمورد' : ''} — {name}</h3>
          <button type="button" aria-label="إغلاق" onClick={onClose} disabled={saving} className="text-gray-500 hover:text-gray-700 disabled:opacity-50"><X size={20} /></button>
        </div>

        <div className="overflow-y-auto px-4 py-3 space-y-4">
          {loadError ? (
            <p className="text-center text-red-600 py-6">تعذر تحميل الديون</p>
          ) : !debts ? (
            <p className="text-center text-gray-500 py-6">جاري التحميل...</p>
          ) : debts.length === 0 && !supplier ? (
            <p className="text-center text-green-700 font-bold py-6">لا توجد ديون على هذا العميل ✓</p>
          ) : (
            <>
              <div className="flex items-center justify-between bg-red-50 rounded-lg px-3 py-2 text-sm">
                <span>{supplier ? 'الدين للمورد' : 'إجمالي الدين'} ({debts.length} {supplier ? 'شراء' : 'فاتورة'})</span>
                <b className="text-red-600 text-base">{total.toFixed(2)} MAD</b>
              </div>

              <div>
                <label htmlFor="global-payment-amount" className="block text-sm font-bold text-gray-700 mb-1">المبلغ المدفوع (MAD)</label>
                <div className="flex gap-2">
                  <input
                    id="global-payment-amount" type="number" min="0" step="0.01" inputMode="decimal" autoFocus dir="ltr"
                    value={amount} onChange={e => setAmount(e.target.value)} placeholder="0.00"
                    className={`${input} text-lg font-bold ${tooMuch ? 'border-red-500' : ''}`}
                  />
                  <button type="button" onClick={() => setAmount(total.toFixed(2))} className="px-3 rounded-lg bg-gray-100 hover:bg-gray-200 text-sm font-bold whitespace-nowrap">كل الدين</button>
                </div>
                {tooMuch && <p className="text-xs text-red-600 mt-1">المبلغ أكبر من إجمالي الدين</p>}
                {above && supplier && <p className="text-xs text-amber-700 mt-1">الزائد ({(value - total).toFixed(2)} MAD) يُسجل كتسبيق للمورد ويُخصم من المشتريات القادمة</p>}
              </div>

              <label className="block text-sm font-bold text-gray-700">
                طريقة الدفع
                <select value={method} onChange={e => setMethod(e.target.value)} className={`${input} mt-1 font-normal`}>
                  {(supplier ? SUPPLIER_METHODS : CLIENT_METHODS).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                </select>
              </label>
              {method === 'check' && (
                <div className="grid gap-3 sm:grid-cols-2">
                  <input aria-label="رقم الشيك" value={checkNumber} onChange={e => setCheckNumber(e.target.value)} placeholder="رقم الشيك *" className={input} />
                  <input aria-label="البنك" value={bankName} onChange={e => setBankName(e.target.value)} placeholder="البنك" className={input} />
                </div>
              )}
              <PaymentMetaFields value={meta} onChange={setMeta} />
              {supplier && (
                <label className="block text-sm font-bold text-gray-700">
                  من استلم المبلغ؟ <span className="font-normal text-gray-400">(اختياري)</span>
                  <input value={receiver} onChange={e => setReceiver(e.target.value)} maxLength={100} placeholder="السائق، ممثل المورد..." className={`${input} mt-1 font-normal`} />
                </label>
              )}

              {debts.length > 0 && <div>
                <p className="text-sm font-bold text-gray-700 mb-1">
                  توزيع المبلغ <span className="font-normal text-gray-500">(الأقدم أولاً)</span>
                  {settled > 0 && <span className="text-green-700"> — {settled} تُسدد بالكامل</span>}
                </p>
                <div className="border rounded-lg overflow-auto max-h-56">
                  <table className="w-full text-xs">
                    <thead className="bg-gray-100 sticky top-0">
                      <tr>
                        <th className="px-2 py-1.5 text-right">{supplier ? 'الشراء' : 'الفاتورة'}</th>
                        <th className="px-2 py-1.5 text-right">الدين</th>
                        <th className="px-2 py-1.5 text-right">يُدفع الآن</th>
                        <th className="px-2 py-1.5 text-right">الباقي</th>
                      </tr>
                    </thead>
                    <tbody>
                      {plan.map(({ debt, applied, after }) => (
                        <tr key={debt.id} className={`border-t ${applied <= 0 ? '' : after <= 0.009 ? 'bg-green-50' : 'bg-orange-50'}`}>
                          <td className="px-2 py-1.5">
                            <b>{debt.kind === 'opening' ? '' : '#'}{debt.number}</b>
                            <div className="text-[10px] text-gray-500">{debt.date ? new Date(debt.date).toLocaleDateString('fr-FR') : ''}{debt.by ? ` · سجله ${debt.by}` : ''}</div>
                          </td>
                          <td className="px-2 py-1.5 whitespace-nowrap">{debt.remaining.toFixed(2)}</td>
                          <td className="px-2 py-1.5 whitespace-nowrap font-bold text-green-700">{applied > 0 ? applied.toFixed(2) : '—'}</td>
                          <td className="px-2 py-1.5 whitespace-nowrap font-bold">
                            {after <= 0.009 ? <span className="text-green-700 inline-flex items-center gap-1"><CheckCircle size={12} /> مسددة</span> : <span className="text-red-600">{after.toFixed(2)}</span>}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>}
            </>
          )}
          {!supplier && name.trim() === 'عميل عام' && (
            <p className="text-xs text-amber-800 bg-amber-50 rounded-lg p-2">
              ⚠️ « عميل عام » يجمع أشخاصا مختلفين: قد يسدد المبلغ دين شخص آخر. الأفضل تسديد فاتورة الشخص مباشرة.
            </p>
          )}
          {chequeRemaining > 0.009 && (
            <p className="text-xs text-amber-800 bg-amber-50 rounded-lg p-2">
              {chequeRemaining.toFixed(2)} MAD على {supplier ? 'مشتريات' : 'فواتير'} بالشيك غير محسوبة هنا: تُتابع من {supplier ? '«المشتريات المدفوعة بشيك»' : '«الفواتير المدفوعة بشيك»'}.
            </p>
          )}
          <PaymentHistory kind={kind} id={id} />
        </div>

        <div className="flex gap-3 px-4 py-3 border-t">
          <SubmitButton
            onClick={save}
            loading={saving}
            disabled={!debts || (debts.length === 0 && !supplier) || value <= 0 || tooMuch}
            className="flex-1 bg-green-600 hover:bg-green-700 text-white py-2.5 rounded-lg font-bold disabled:opacity-50"
          >
            تأكيد الدفع
          </SubmitButton>
          <button type="button" onClick={onClose} disabled={saving} className="px-5 bg-gray-200 hover:bg-gray-300 rounded-lg font-bold disabled:opacity-50">إلغاء</button>
        </div>
      </div>
    </div>,
    document.body
  )
}

// Passage du paiement d'UNE facture au paiement de toutes les dettes du client
export function GlobalPaymentLink({ onClick }: { onClick: () => void }) {
  return (
    <button type="button" onClick={onClick} className="w-full flex items-center justify-center gap-2 border border-green-600 text-green-700 hover:bg-green-50 rounded-lg py-2 text-sm font-bold">
      <Wallet size={16} /> دفعة إجمالية على كل ديون العميل
    </button>
  )
}
