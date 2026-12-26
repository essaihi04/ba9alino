import { CalendarClock, Wallet } from 'lucide-react'
import { orderPayAmount, type OrderPay } from '../lib/orderPayment'
import { todayLocal } from '../lib/paymentMeta'

const METHODS = [
  ['cash', 'نقدي'],
  ['check', 'شيك'],
  ['bank_transfer', 'تحويل بنكي'],
  ['card', 'بطاقة'],
  ['mobile_payment', 'دفع محمول'],
] as const

// Paiement d'une commande : plus tard (date prévue) ou encaissé maintenant
// (montant, mode, date d'encaissement).
export default function OrderPaymentFields({ value, onChange, remaining }: {
  value: OrderPay
  onChange: (value: OrderPay) => void
  /** Reste à payer de la commande */
  remaining: number
}) {
  const set = (patch: Partial<OrderPay>) => onChange({ ...value, ...patch })
  const input = 'mt-1 w-full px-3 py-2 border border-gray-300 rounded-lg bg-white font-normal focus:border-green-500 focus:outline-none'
  const label = 'block text-sm font-bold text-gray-700'
  const left = Math.max(0, remaining - orderPayAmount(value, remaining))
  const tab = (on: boolean) => `flex-1 flex items-center justify-center gap-1.5 py-2 rounded-lg text-sm font-bold border ${on ? 'bg-green-600 text-white border-green-600' : 'bg-white text-gray-700 border-gray-300'}`

  return (
    <div className="bg-gray-50 border border-gray-200 rounded-lg p-3 space-y-3 text-right" dir="rtl">
      <div className="flex gap-2">
        <button type="button" aria-pressed={!value.now} onClick={() => set({ now: false })} className={tab(!value.now)}>
          <CalendarClock size={16} /> الدفع لاحقا
        </button>
        <button type="button" aria-pressed={value.now} onClick={() => set({ now: true })} className={tab(value.now)}>
          <Wallet size={16} /> تحصيل الآن
        </button>
      </div>

      {value.now && (
        <>
          <div className="grid grid-cols-2 gap-3">
            <label className={label}>
              المبلغ المحصل
              <input
                type="text"
                inputMode="decimal"
                dir="ltr"
                value={value.amount}
                placeholder={remaining.toFixed(2)}
                onChange={(e) => set({ amount: e.target.value.replace(',', '.').replace(/[^\d.]/g, '') })}
                className={`${input} text-left`}
              />
            </label>
            <label className={label}>
              تاريخ التحصيل
              <input type="date" required max={todayLocal()} value={value.date} onChange={(e) => set({ date: e.target.value })} className={input} />
            </label>
            <label className={label}>
              طريقة الدفع
              <select value={value.method} onChange={(e) => set({ method: e.target.value })} className={input}>
                {METHODS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
              </select>
            </label>
            <label className={label}>
              من دفع؟ <span className="font-normal text-gray-400">(اختياري)</span>
              <input type="text" maxLength={100} value={value.payer} onChange={(e) => set({ payer: e.target.value })} placeholder="الاسم" className={input} />
            </label>
            {value.method === 'check' && (
              <>
                <label className={label}>
                  رقم الشيك
                  <input type="text" maxLength={50} value={value.checkNumber} onChange={(e) => set({ checkNumber: e.target.value })} className={input} />
                </label>
                <label className={label}>
                  البنك
                  <input type="text" maxLength={100} value={value.bankName} onChange={(e) => set({ bankName: e.target.value })} className={input} />
                </label>
                <label className={label}>
                  تاريخ استحقاق الشيك
                  <input type="date" value={value.checkDate} onChange={(e) => set({ checkDate: e.target.value })} className={input} />
                </label>
              </>
            )}
          </div>
          <p className="text-sm text-gray-700">
            الباقي بعد التحصيل: <b className={left > 0.009 ? 'text-red-600' : 'text-green-700'}>{left.toFixed(2)} MAD</b>
          </p>
        </>
      )}

      {(!value.now || left > 0.009) && (
        <label className={label}>
          {value.now ? 'تاريخ دفع الباقي' : 'تاريخ الدفع المتوقع'} <span className="font-normal text-gray-400">(اختياري)</span>
          <input type="date" value={value.due} onChange={(e) => set({ due: e.target.value })} className={input} />
        </label>
      )}
    </div>
  )
}
