import type { PaymentMeta } from '../lib/paymentMeta'

// Date du paiement et personne qui a payé (facultatif)
export default function PaymentMetaFields({ value, onChange, showDate = true, showPayer = true, payerLabel = 'من دفع؟' }: {
  value: PaymentMeta
  onChange: (value: PaymentMeta) => void
  showDate?: boolean
  showPayer?: boolean
  payerLabel?: string
}) {
  const input = 'w-full px-3 py-2 border border-gray-300 rounded-lg focus:border-green-500 focus:outline-none'
  return (
    <div className={`grid gap-3 ${showDate && showPayer ? 'sm:grid-cols-2' : ''}`}>
      {showDate && (
        <label className="block text-sm font-bold text-gray-700">
          تاريخ الدفع
          <input
            type="date"
            required
            value={value.date}
            onChange={(e) => onChange({ ...value, date: e.target.value })}
            className={`${input} mt-1 font-normal`}
          />
        </label>
      )}
      {showPayer && (
        <label className="block text-sm font-bold text-gray-700">
          {payerLabel} <span className="font-normal text-gray-400">(اختياري)</span>
          <input
            type="text"
            maxLength={100}
            value={value.payer}
            onChange={(e) => onChange({ ...value, payer: e.target.value })}
            placeholder="الاسم"
            className={`${input} mt-1 font-normal`}
          />
        </label>
      )}
    </div>
  )
}
