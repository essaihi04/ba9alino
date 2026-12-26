// Frais de transport d'un employé (carburant, taxi, location…).
//
// Enregistrés dans les dépenses (table `expenses`, catégorie « transport », avec
// l'employé) : ils comptent donc une seule fois dans la page المصروفات et le
// tableau de bord, et sont repris dans les statistiques du vendeur.
import { useState } from 'react'
import { Trash2, Truck, X } from 'lucide-react'
import { supabase } from '../lib/supabase'
import { todayLocal } from '../lib/paymentMeta'
import { useInputPad } from './useInputPad'

export interface TransportExpense {
  id: string
  employee_id: string | null
  date: string
  amount: number
  description?: string | null
  payment_method?: string | null
}

type PaymentMethod = 'cash' | 'transfer' | 'check' | 'card' | 'other'

const PAYMENT_LABELS: Record<PaymentMethod, string> = {
  cash: 'نقدي', transfer: 'تحويل بنكي', check: 'شيك', card: 'بطاقة', other: 'أخرى',
}

interface Props {
  employee: { id: string; name: string }
  /** Mois affiché dans la page (AAAA-MM). */
  month: string
  /** Tous les frais de transport de cet employé. */
  expenses: TransportExpense[]
  onClose: () => void
  /** Recharge la liste après un ajout ou une suppression. */
  onChanged: () => Promise<void>
}

export default function EmployeeTransportModal({ employee, month, expenses, onClose, onChanged }: Props) {
  const inputPad = useInputPad()
  const [busy, setBusy] = useState(false)
  const [form, setForm] = useState({
    date: todayLocal(),
    amount: '',
    payment_method: 'cash' as PaymentMethod,
    notes: '',
  })

  const monthRows = expenses.filter(e => String(e.date || '').startsWith(`${month}-`))
  const monthTotal = monthRows.reduce((s, e) => s + (Number(e.amount) || 0), 0)

  const save = async () => {
    const amount = parseFloat(form.amount)
    if (!Number.isFinite(amount) || amount <= 0) { alert('يرجى إدخال مبلغ صحيح'); return }
    if (!form.date) { alert('يرجى إدخال التاريخ'); return }
    if (busy) return
    setBusy(true)
    try {
      const now = new Date().toISOString()
      const { error } = await supabase.from('expenses').insert({
        date: form.date,
        category: 'transport',
        description: form.notes.trim() || `نقل: ${employee.name}`,
        amount,
        payment_method: form.payment_method,
        employee_id: employee.id,
        created_at: now,
        updated_at: now,
      })
      if (error) throw error
      setForm(f => ({ ...f, amount: '', notes: '' }))
      await onChanged()
    } catch (error) {
      console.error('Error saving transport expense:', error)
      alert('❌ حدث خطأ أثناء حفظ مصاريف النقل')
    } finally {
      setBusy(false)
    }
  }

  const remove = async (row: TransportExpense) => {
    if (busy || !confirm(`هل تريد حذف مصاريف النقل: ${Number(row.amount).toFixed(2)} MAD (${row.date})؟`)) return
    setBusy(true)
    try {
      const { error } = await supabase.from('expenses').delete().eq('id', row.id)
      if (error) throw error
      await onChanged()
    } catch (error) {
      console.error('Error deleting transport expense:', error)
      alert('❌ حدث خطأ أثناء الحذف')
    } finally {
      setBusy(false)
    }
  }

  const field = 'w-full px-2 py-2 text-sm border rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-500'

  return (
    <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50 p-4" dir="rtl">
      <div className="bg-white rounded-lg p-4 w-full max-w-sm max-h-[90vh] overflow-y-auto">
        <div className="flex items-center justify-between mb-3">
          <h2 className="text-lg font-bold flex items-center gap-2"><Truck size={20} className="text-teal-600" /> مصاريف النقل</h2>
          <button type="button" onClick={onClose} className="p-1 text-gray-500 hover:text-gray-700" aria-label="إغلاق"><X size={20} /></button>
        </div>
        <p className="text-xs text-gray-600 mb-3">الموظف: <span className="font-bold">{employee.name}</span></p>

        <div className="space-y-3">
          <div>
            <label className="block text-xs font-medium mb-1">التاريخ *</label>
            <input type="date" value={form.date} onChange={e => setForm({ ...form, date: e.target.value })} className={field} />
          </div>
          <div>
            <label className="block text-xs font-medium mb-1">المبلغ *</label>
            <button
              type="button"
              onClick={() => inputPad.open({
                title: 'المبلغ *',
                mode: 'decimal',
                dir: 'ltr',
                initialValue: form.amount || '0',
                min: 0.01,
                onConfirm: (v) => setForm(f => ({ ...f, amount: v })),
              })}
              className={`${field} text-left`}
            >
              {form.amount || '0.00'}
            </button>
          </div>
          <div>
            <label className="block text-xs font-medium mb-1">طريقة الدفع</label>
            <select value={form.payment_method} onChange={e => setForm({ ...form, payment_method: e.target.value as PaymentMethod })} className={field}>
              {Object.entries(PAYMENT_LABELS).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
            </select>
          </div>
          <div>
            <label className="block text-xs font-medium mb-1">ملاحظات</label>
            <input type="text" value={form.notes} onChange={e => setForm({ ...form, notes: e.target.value })} className={field} placeholder="وقود، طاكسي، كراء..." />
          </div>
          <button type="button" onClick={save} disabled={busy} className="w-full bg-teal-600 text-white py-2 text-sm font-bold rounded-lg hover:bg-teal-700 disabled:opacity-50">
            إضافة
          </button>
        </div>

        <div className="mt-4 border-t pt-3">
          <div className="flex items-center justify-between text-sm font-bold mb-2">
            <span>مجموع {month}</span>
            <span className="text-teal-700">{monthTotal.toFixed(2)} MAD</span>
          </div>
          {monthRows.length === 0 ? (
            <p className="text-center text-xs text-gray-500 py-2">لا توجد مصاريف نقل في هذا الشهر</p>
          ) : (
            <ul className="divide-y">
              {monthRows.map(row => (
                <li key={row.id} className="flex items-center gap-2 py-2 text-sm">
                  <span className="flex-1 min-w-0">
                    <span className="block text-xs text-gray-500">{row.date}</span>
                    <span className="block truncate">{row.description}</span>
                  </span>
                  <span className="font-bold whitespace-nowrap">{Number(row.amount).toFixed(2)}</span>
                  <button type="button" onClick={() => remove(row)} disabled={busy} className="p-1 text-red-600 hover:text-red-800" title="حذف">
                    <Trash2 className="w-4 h-4" />
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </div>
  )
}
