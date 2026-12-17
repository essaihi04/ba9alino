import { useEffect, useState } from 'react'
import { supabase } from '../lib/supabase'
import { invoicePaid, invoiceRemaining, isBillableInvoice } from '../lib/invoiceBalance'
import { Camera, Phone, MapPin, Plus, Wallet, X, FileText, Receipt } from 'lucide-react'
import { getTierShortLabel } from '../utils/categoryLabels'

// Fiche résumé d'un client pour le commercial : commandes, montants facturés,
// payés, reste à payer, factures non soldées et derniers paiements.

export interface SummaryClient {
  id: string
  company_name_ar: string
  contact_person_phone?: string | null
  city?: string | null
  address?: string | null
  subscription_tier?: string | null
}

export interface SummaryOrder {
  id: string
  total_amount: number | null
  order_date: string
  created_at?: string
  status: string
}

interface Props {
  client: SummaryClient
  orders: SummaryOrder[]
  onClear: () => void
  onNewOrder?: () => void
  onPayment?: () => void
  paymentLabel?: string
  /** Position et photo de l'épicerie. */
  onPlace?: () => void
}

const money = (n: number) => `${(Number(n) || 0).toFixed(2)} MAD`
const shortDate = (d?: string | null) => (d ? new Date(d).toLocaleDateString('fr-FR') : '—')

const paymentMethodLabel = (m?: string | null) => {
  switch (String(m || '')) {
    case 'cash': return 'نقدا'
    case 'check': return 'شيك'
    case 'card': return 'بطاقة'
    case 'transfer':
    case 'bank_transfer': return 'تحويل'
    case 'credit': return 'كريدي'
    default: return m || '—'
  }
}

// Payé / reste : règle commune à tout le système (src/lib/invoiceBalance)

export default function ClientSummaryCard({ client, orders, onClear, onNewOrder, onPayment, paymentLabel, onPlace }: Props) {
  const [invoices, setInvoices] = useState<any[]>([])
  const [payments, setPayments] = useState<any[]>([])
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    let cancelled = false
    const load = async () => {
      setLoading(true)
      try {
        const [invRes, payRes] = await Promise.all([
          supabase
            .from('invoices')
            .select('*, payments(amount, status, order_id)')
            .eq('client_id', client.id)
            .order('created_at', { ascending: false }),
          supabase
            .from('payments')
            .select('id, amount, payment_method, payment_date, created_at, status')
            .eq('client_id', client.id)
            .order('created_at', { ascending: false })
            .limit(10),
        ])
        if (cancelled) return
        // Brouillons (mise en attente caisse) et factures annulées : pas des dettes
        setInvoices((invRes.data || []).filter(isBillableInvoice))
        setPayments((payRes.data || []).filter((p: any) => !p.status || p.status === 'completed'))
      } catch (error) {
        console.error('Error loading client summary:', error)
      } finally {
        if (!cancelled) setLoading(false)
      }
    }
    load()
    return () => { cancelled = true }
  }, [client.id])

  const activeOrders = orders.filter(o => !['cancelled', 'rejected'].includes(o.status))
  const ordersTotal = activeOrders.reduce((s, o) => s + (Number(o.total_amount) || 0), 0)
  const lastOrder = orders[0]

  const invoicedTotal = invoices.reduce((s, i) => s + (Number(i.total_amount) || 0), 0)
  const paidTotal = invoices.reduce((s, i) => s + invoicePaid(i), 0)
  const remainingTotal = invoices.reduce((s, i) => s + invoiceRemaining(i), 0)
  const unpaidInvoices = invoices.filter(i => invoiceRemaining(i) > 0.009)

  return (
    <div className="bg-white rounded-xl shadow-md overflow-hidden">
      {/* En-tête client */}
      <div className="bg-gradient-to-l from-orange-500 to-orange-600 text-white p-4">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <h2 className="text-lg font-bold truncate">{client.company_name_ar}</h2>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-white/90 mt-1">
              {client.contact_person_phone && (
                <a href={`tel:${client.contact_person_phone}`} className="flex items-center gap-1 underline-offset-2 hover:underline">
                  <Phone size={14} /> {client.contact_person_phone}
                </a>
              )}
              {(client.city || client.address) && (
                <span className="flex items-center gap-1">
                  <MapPin size={14} /> {[client.address, client.city].filter(Boolean).join('، ')}
                </span>
              )}
              {client.subscription_tier && (
                <span className="bg-white/20 px-2 py-0.5 rounded-full text-xs">{getTierShortLabel(client.subscription_tier)}</span>
              )}
              {onPlace && (
                <button type="button" onClick={onPlace} className="flex items-center gap-1 bg-white text-orange-700 font-bold px-2 py-0.5 rounded-full text-xs">
                  <Camera size={13} /> الموقع والصورة
                </button>
              )}
            </div>
          </div>
          <button onClick={onClear} className="p-1.5 bg-white/20 rounded-lg active:bg-white/30" aria-label="إلغاء اختيار العميل">
            <X size={18} />
          </button>
        </div>
      </div>

      {/* Chiffres clés */}
      <div className="grid grid-cols-3 gap-2 p-3 text-center">
        <div className="bg-gray-50 rounded-lg p-2">
          <p className="text-xs text-gray-500">الطلبات</p>
          <p className="font-bold text-gray-800">{orders.length}</p>
        </div>
        <div className="bg-gray-50 rounded-lg p-2">
          <p className="text-xs text-gray-500">مجموع الطلبات</p>
          <p className="font-bold text-gray-800 text-sm">{money(ordersTotal)}</p>
        </div>
        <div className="bg-gray-50 rounded-lg p-2">
          <p className="text-xs text-gray-500">آخر طلب</p>
          <p className="font-bold text-gray-800 text-sm">{shortDate(lastOrder?.order_date || lastOrder?.created_at)}</p>
        </div>
        <div className="bg-blue-50 rounded-lg p-2">
          <p className="text-xs text-gray-500">المفوتر</p>
          <p className="font-bold text-blue-700 text-sm">{loading ? '…' : money(invoicedTotal)}</p>
        </div>
        <div className="bg-green-50 rounded-lg p-2">
          <p className="text-xs text-gray-500">المدفوع</p>
          <p className="font-bold text-green-700 text-sm">{loading ? '…' : money(paidTotal)}</p>
        </div>
        <div className={`rounded-lg p-2 ${remainingTotal > 0.009 ? 'bg-red-50' : 'bg-gray-50'}`}>
          <p className="text-xs text-gray-500">الباقي للأداء</p>
          <p className={`font-bold text-sm ${remainingTotal > 0.009 ? 'text-red-600' : 'text-gray-700'}`}>
            {loading ? '…' : money(remainingTotal)}
          </p>
        </div>
      </div>

      {/* Actions rapides (fournies par la page : commercial ou admin) */}
      {(onNewOrder || onPayment) && (
        <div className="flex gap-2 px-3 pb-3">
          {onNewOrder && (
            <button
              onClick={onNewOrder}
              className="flex-1 bg-orange-600 text-white py-2 rounded-lg font-bold text-sm flex items-center justify-center gap-1 active:bg-orange-700"
            >
              <Plus size={16} /> طلب جديد
            </button>
          )}
          {onPayment && (
            <button
              onClick={onPayment}
              className="flex-1 bg-green-600 text-white py-2 rounded-lg font-bold text-sm flex items-center justify-center gap-1 active:bg-green-700"
            >
              <Wallet size={16} /> {paymentLabel || 'تسجيل دفعة'}
            </button>
          )}
        </div>
      )}

      {/* Factures non soldées */}
      <div className="border-t px-3 py-2">
        <h3 className="text-sm font-bold text-gray-700 flex items-center gap-1 mb-2">
          <FileText size={15} /> فواتير غير مدفوعة ({loading ? '…' : unpaidInvoices.length})
        </h3>
        {!loading && unpaidInvoices.length === 0 && (
          <p className="text-xs text-gray-400 pb-1">لا توجد فواتير غير مدفوعة</p>
        )}
        <div className="space-y-1">
          {unpaidInvoices.slice(0, 5).map((inv) => (
            <div key={inv.id} className="flex items-center justify-between text-xs bg-red-50/60 rounded-lg px-2 py-1.5">
              <span className="font-semibold text-gray-700">{inv.invoice_number || '—'}</span>
              <span className="text-gray-500">{shortDate(inv.invoice_date || inv.created_at)}</span>
              <span className="font-bold text-red-600">{money(invoiceRemaining(inv))}</span>
            </div>
          ))}
          {unpaidInvoices.length > 5 && (
            <p className="text-xs text-gray-400">+ {unpaidInvoices.length - 5} فواتير أخرى</p>
          )}
        </div>
      </div>

      {/* Derniers paiements */}
      <div className="border-t px-3 py-2">
        <h3 className="text-sm font-bold text-gray-700 flex items-center gap-1 mb-2">
          <Receipt size={15} /> آخر الدفعات
        </h3>
        {!loading && payments.length === 0 && (
          <p className="text-xs text-gray-400 pb-1">لا توجد دفعات</p>
        )}
        <div className="space-y-1">
          {payments.slice(0, 5).map((p) => (
            <div key={p.id} className="flex items-center justify-between text-xs bg-green-50/60 rounded-lg px-2 py-1.5">
              <span className="text-gray-500">{shortDate(p.payment_date || p.created_at)}</span>
              <span className="text-gray-600">{paymentMethodLabel(p.payment_method)}</span>
              <span className="font-bold text-green-700">{money(p.amount)}</span>
            </div>
          ))}
        </div>
      </div>
    </div>
  )
}
