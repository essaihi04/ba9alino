import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { X } from 'lucide-react'
import { useBackHandler } from '../lib/navigation'
import { fetchOrderBalance } from '../lib/invoiceBalance'
import { emptyOrderPay, orderPayDue, orderPayError, recordOrderPayment, saveOrderDueDate } from '../lib/orderPayment'
import { GlobalPaymentLink } from './GlobalPaymentModal'
import OrderPaymentFields from './OrderPaymentFields'
import SubmitButton from './SubmitButton'

export interface PayableOrder {
  id: string
  order_number: string
  client_id?: string | null
  total_amount?: number | null
  final_amount?: number | null
  debt_due_date?: string | null
}

// Encaisser une commande déjà saisie, ou changer sa date de paiement prévue.
export default function OrderPaymentModal({ order, clientName, source, collectedBy, onGlobal, onClose, onSaved }: {
  order: PayableOrder
  clientName?: string
  source?: string
  collectedBy?: string | null
  /** Payer toutes les dettes du client */
  onGlobal?: () => void
  onClose: () => void
  onSaved: () => void | Promise<void>
}) {
  const [balance, setBalance] = useState<{ total: number; paid: number; remaining: number } | null>(null)
  const [loadError, setLoadError] = useState(false)
  const [saving, setSaving] = useState(false)
  const [pay, setPay] = useState(() => emptyOrderPay(true, String(order.debt_due_date || '').slice(0, 10)))
  useBackHandler(true, () => { if (!saving) onClose() }, 10)

  useEffect(() => {
    let cancelled = false
    fetchOrderBalance(order)
      .then(b => {
        if (cancelled) return
        setBalance(b)
        if (b.dueDate) setPay(p => ({ ...p, due: String(b.dueDate).slice(0, 10) }))
      })
      .catch(e => { console.error('Order balance failed:', e); if (!cancelled) setLoadError(true) })
    return () => { cancelled = true }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [order.id])

  const save = async () => {
    if (!balance || saving) return
    const problem = orderPayError(pay, balance.remaining)
    if (problem) { alert(problem); return }
    setSaving(true)
    let collected = false
    try {
      const due = orderPayDue(pay, balance.remaining)
      if (pay.now) {
        await recordOrderPayment(order, pay, { source, collectedBy })
        collected = true
        window.dispatchEvent(new CustomEvent('order-payment-updated', { detail: { orderId: order.id } }))
      }
      // Soldée : la date prévue n'a plus d'objet, on n'y touche pas
      if (!pay.now || due) await saveOrderDueDate(order.id, due)
      await onSaved()
      onClose()
      alert(pay.now ? '✅ تم تسجيل التحصيل' : '✅ تم حفظ تاريخ الدفع')
    } catch (error: any) {
      console.error('Order payment failed:', error)
      if (collected) {
        // L'argent est enregistré : fermer, pour ne pas l'encaisser deux fois
        await onSaved()
        onClose()
        alert(`تم تسجيل التحصيل، لكن لم يتم حفظ تاريخ الدفع: ${error?.message || ''}`)
      } else {
        alert(`حدث خطأ: ${error?.message || 'خطأ غير معروف'}`)
      }
    } finally {
      setSaving(false)
    }
  }

  return createPortal(
    <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50 p-4" dir="rtl">
      <div className="bg-white rounded-xl p-4 sm:p-5 w-full max-w-lg max-h-[90vh] overflow-y-auto">
        <div className="flex items-start justify-between gap-2 mb-3">
          <div className="min-w-0">
            <h2 className="text-lg font-bold">أداء الطلب</h2>
            <p className="text-xs text-gray-500 break-all">#{order.order_number}{clientName ? ` · ${clientName}` : ''}</p>
          </div>
          <button type="button" onClick={onClose} disabled={saving} aria-label="إغلاق" className="p-2 text-gray-500 hover:bg-gray-100 rounded-lg"><X size={20} /></button>
        </div>
        {loadError ? (
          <p className="text-red-600 text-sm py-6 text-center">تعذر تحميل رصيد الطلب. حاول من جديد.</p>
        ) : !balance ? (
          <p className="text-gray-500 text-sm py-6 text-center">جاري التحميل...</p>
        ) : balance.remaining <= 0.009 ? (
          <p className="text-green-700 font-bold py-6 text-center">هذا الطلب مدفوع بالكامل</p>
        ) : (
          <div className="space-y-3">
            {onGlobal && <GlobalPaymentLink onClick={onGlobal} />}
            <div className="grid grid-cols-3 gap-2 text-center text-xs">
              {([['المجموع', balance.total, 'text-gray-800'], ['المدفوع', balance.paid, 'text-green-700'], ['الباقي', balance.remaining, 'text-red-600']] as const).map(([l, v, c]) => (
                <div key={l} className="border rounded-lg p-2"><p className="text-gray-500">{l}</p><p className={`font-bold ${c}`}>{v.toFixed(2)}</p></div>
              ))}
            </div>
            <OrderPaymentFields value={pay} onChange={setPay} remaining={balance.remaining} />
            <SubmitButton type="button" loading={saving} onClick={save} className="w-full bg-green-600 text-white py-3 rounded-lg font-bold hover:bg-green-700">
              {pay.now ? 'تسجيل التحصيل' : 'حفظ تاريخ الدفع'}
            </SubmitButton>
          </div>
        )}
      </div>
    </div>,
    document.body,
  )
}
