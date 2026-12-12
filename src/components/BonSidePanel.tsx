import { useEffect, useState, type ReactNode } from 'react'
import { useBackHandler } from '../lib/navigation'
import { X, ChevronRight, ChevronLeft, Calendar, User, Phone, Gift, Loader2 } from 'lucide-react'
import { supabase } from '../lib/supabase'
import { invoicePaid, isBillableInvoice, fetchOrderBalance } from '../lib/invoiceBalance'
import { unitLabel } from '../utils/units'
import { CLIENT_LINK_LABEL, CLIENT_LINK_SOURCE } from '../lib/clientLink'

// Panneau latéral de consultation d'un bon (vente ou commande) par-dessus la
// liste : on regarde un bon, on passe au suivant (flèches ← →) et on ferme
// (Échap / clic à côté) sans quitter la page ni perdre recherche et filtres.

export type BonKind = 'invoice' | 'order'

interface BonLine {
  name: string
  quantity: number
  unitType: string
  unitPrice: number
  total: number
  isGift: boolean
  discountPercent: number
}

interface BonPayment {
  id: string
  date: string
  amount: number
  method: string
  status: string
}

interface BonData {
  number: string
  date: string | null
  clientName: string
  clientPhone: string
  seller: string
  status: string
  paymentMethod: string
  lines: BonLine[]
  subtotal: number
  discount: number
  total: number
  paid: number
  remaining: number
  payments: BonPayment[]
  notes: string
  linkedLabel: string
}

interface BonSidePanelProps {
  kind: BonKind
  id: string | null
  onClose: () => void
  /** Bon précédent / suivant dans la liste affichée (null = pas de bouton) */
  onPrev?: (() => void) | null
  onNext?: (() => void) | null
  /** Position « 3 / 25 » dans la liste affichée */
  positionLabel?: string
  /** Boutons d'action propres à la page (modifier en caisse, imprimer…) */
  actions?: ReactNode
  /** Au-dessus d'une autre fenêtre (ex. fiche client des crédits) */
  elevated?: boolean
}

const num = (v: any) => {
  const n = Number(v)
  return Number.isFinite(n) ? n : 0
}

const money = (v: number) => `${v.toFixed(2)} MAD`

const PAYMENT_METHODS: Record<string, string> = {
  cash: 'نقدي', check: 'شيك', cheque: 'شيك', card: 'بطاقة', bank_transfer: 'تحويل بنكي',
  transfer: 'تحويل بنكي', credit: 'دين', debt: 'دين', mobile_payment: 'دفع محمول', mixed: 'مختلط',
}
const methodLabel = (m?: string | null) => (m ? PAYMENT_METHODS[m] || m : '—')

const ORDER_STATUS: Record<string, string> = {
  pending: 'في الانتظار', confirmed: 'مؤكد', processing: 'قيد المعالجة', shipped: 'تم الشحن',
  delivered: 'تم التسليم', cancelled: 'ملغي',
}

const formatDate = (d?: string | null) => {
  if (!d) return '—'
  const date = new Date(d)
  return isNaN(date.getTime()) ? String(d) : date.toLocaleDateString('ar-MA')
}

async function loadInvoice(id: string): Promise<BonData> {
  const { data: inv, error } = await supabase
    .from('invoices')
    .select('id, invoice_number, invoice_date, created_at, client_name, client_phone, status, payment_method, items, subtotal, discount_amount, total_amount, paid_amount, amount_paid, order_number, notes, client:clients(company_name_ar, contact_person_phone), employee:employees(name), payments(id, amount, payment_date, payment_method, status, order_id)')
    .eq('id', id)
    .maybeSingle()
  if (error) throw error
  if (!inv) throw new Error('الفاتورة غير موجودة')
  const i: any = inv
  const lines: BonLine[] = (Array.isArray(i.items) ? i.items : []).map((it: any) => ({
    name: String(it.product_name || it.product_name_ar || it.name_ar || it.description || 'منتج'),
    quantity: num(it.quantity),
    unitType: String(it.unit_type || 'unit'),
    unitPrice: num(it.unit_price ?? it.unitPrice),
    total: num(it.total ?? it.line_total),
    isGift: !!it.is_gift,
    discountPercent: num(it.discount_percent),
  }))
  const total = num(i.total_amount)
  const paid = isBillableInvoice(i) ? invoicePaid(i) : num(i.paid_amount)
  const payments: BonPayment[] = ((i.payments || []) as any[])
    .map((p) => ({ id: p.id, date: p.payment_date, amount: num(p.amount), method: p.payment_method, status: p.status }))
    .sort((a, b) => new Date(a.date).getTime() - new Date(b.date).getTime())
  const statusLabel = i.status === 'draft' ? 'مسودة' : paid >= total - 0.009 ? 'مدفوعة' : paid > 0.009 ? 'مدفوعة جزئيا' : 'غير مدفوعة'
  return {
    number: i.invoice_number || String(i.id).slice(0, 8),
    date: i.invoice_date || i.created_at,
    clientName: i.client?.company_name_ar || i.client_name || 'عميل عام',
    clientPhone: i.client?.contact_person_phone || i.client_phone || '',
    seller: i.employee?.name || '',
    status: statusLabel,
    paymentMethod: methodLabel(i.payment_method),
    lines,
    subtotal: num(i.subtotal) || lines.reduce((s, l) => s + l.total, 0),
    discount: num(i.discount_amount),
    total,
    paid,
    remaining: Math.max(0, total - paid),
    payments,
    notes: i.notes || '',
    linkedLabel: i.order_number ? `الطلب ${i.order_number}` : '',
  }
}

async function loadOrder(id: string): Promise<BonData> {
  const { data: ord, error } = await supabase
    .from('orders')
    .select('id, order_number, order_date, created_at, status, payment_status, payment_method, total_amount, subtotal, discount_amount, notes, phone, employee_id, created_by, source, client:clients(company_name_ar, contact_person_phone)')
    .eq('id', id)
    .maybeSingle()
  if (error) throw error
  if (!ord) throw new Error('الطلب غير موجود')
  const o: any = ord
  // orders n'a pas de clé étrangère vers employees : nom du vendeur lu à part
  const sellerId = o.employee_id || o.created_by || null
  const [{ data: items }, { data: pays }, balance, sellerRes] = await Promise.all([
    supabase.from('order_items').select('product_name_ar, quantity, unit_price, line_total, total_price, unit_type, products(name_ar)').eq('order_id', id),
    supabase.from('payments').select('id, amount, payment_date, payment_method, status').eq('order_id', id),
    fetchOrderBalance(o).catch(() => null),
    sellerId
      ? supabase.from('employees').select('name').eq('id', sellerId).maybeSingle()
      : Promise.resolve({ data: null } as any),
  ])
  const lines: BonLine[] = ((items || []) as any[]).map((it) => ({
    name: String(it.product_name_ar || it.products?.name_ar || 'منتج'),
    quantity: num(it.quantity),
    unitType: String(it.unit_type || 'unit'),
    unitPrice: num(it.unit_price),
    total: num(it.line_total ?? it.total_price),
    isGift: num(it.unit_price) === 0,
    discountPercent: 0,
  }))
  const total = num(o.total_amount)
  const paid = balance ? num((balance as any).paid) : 0
  return {
    number: o.order_number || String(o.id).slice(0, 8),
    date: o.order_date || o.created_at,
    clientName: o.client?.company_name_ar || 'عميل',
    clientPhone: o.client?.contact_person_phone || o.phone || '',
    seller: (sellerRes as any)?.data?.name || (o.source === CLIENT_LINK_SOURCE ? CLIENT_LINK_LABEL : ''),
    status: ORDER_STATUS[o.status] || o.status || '',
    paymentMethod: methodLabel(o.payment_method),
    lines,
    subtotal: num(o.subtotal) || lines.reduce((s, l) => s + l.total, 0),
    discount: num(o.discount_amount),
    total,
    paid,
    remaining: balance ? num((balance as any).remaining) : Math.max(0, total - paid),
    payments: ((pays || []) as any[])
      .map((p) => ({ id: p.id, date: p.payment_date, amount: num(p.amount), method: p.payment_method, status: p.status }))
      .sort((a, b) => new Date(a.date).getTime() - new Date(b.date).getTime()),
    notes: o.notes || '',
    linkedLabel: '',
  }
}

export default function BonSidePanel({ kind, id, onClose, onPrev, onNext, positionLabel, actions, elevated }: BonSidePanelProps) {
  const [data, setData] = useState<BonData | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    if (!id) return
    let cancelled = false
    setLoading(true)
    setError('')
    ;(kind === 'invoice' ? loadInvoice(id) : loadOrder(id))
      .then((d) => { if (!cancelled) setData(d) })
      .catch((e) => { if (!cancelled) { setData(null); setError(e?.message || 'تعذر تحميل البون') } })
      .finally(() => { if (!cancelled) setLoading(false) })
    return () => { cancelled = true }
  }, [kind, id])

  // Clavier : Échap ferme, flèches = bon précédent / suivant (sauf en saisie)
  useEffect(() => {
    if (!id) return
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)) return
      if (e.key === 'Escape') { e.stopPropagation(); onClose() }
      // Interface en arabe (RTL) : → = précédent, ← = suivant
      else if (e.key === 'ArrowRight' && onPrev) { e.preventDefault(); onPrev() }
      else if (e.key === 'ArrowLeft' && onNext) { e.preventDefault(); onNext() }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [id, onClose, onPrev, onNext])

  // « العودة » ferme le panneau avant de quitter la page (au-dessus des fiches)
  useBackHandler(!!id, onClose, 10)

  if (!id) return null

  const title = kind === 'invoice' ? 'فاتورة' : 'طلب'

  return (
    <div className={`fixed inset-0 ${elevated ? 'z-[70]' : 'z-50'} flex`} dir="rtl">
      {/* Zone à côté du panneau : la liste reste visible, un clic ferme */}
      <div className="flex-1 bg-black/30" onClick={onClose} />
      <aside className="w-full max-w-xl h-full bg-white shadow-2xl flex flex-col">
        {/* En-tête */}
        <div className="flex items-center gap-2 px-4 py-3 border-b bg-gray-50">
          <div className="flex-1 min-w-0">
            <p className="text-xs text-gray-500">{title}{positionLabel ? ` · ${positionLabel}` : ''}</p>
            <h2 className="text-lg font-bold text-gray-800 truncate">#{data?.number || '…'}</h2>
          </div>
          <button
            onClick={() => onPrev?.()}
            disabled={!onPrev}
            className="p-2 rounded-lg hover:bg-gray-200 disabled:opacity-30"
            title="السابق (→)"
          >
            <ChevronRight size={20} />
          </button>
          <button
            onClick={() => onNext?.()}
            disabled={!onNext}
            className="p-2 rounded-lg hover:bg-gray-200 disabled:opacity-30"
            title="التالي (←)"
          >
            <ChevronLeft size={20} />
          </button>
          <button onClick={onClose} className="p-2 rounded-lg hover:bg-red-100 text-red-600" title="إغلاق (Esc)">
            <X size={20} />
          </button>
        </div>

        {/* Contenu */}
        <div className="flex-1 overflow-y-auto p-4 space-y-4">
          {loading && !data && (
            <div className="flex items-center justify-center py-16 text-gray-500 gap-2">
              <Loader2 className="animate-spin" size={20} /> جاري التحميل...
            </div>
          )}
          {error && <div className="p-3 rounded-lg bg-red-50 text-red-700 text-sm">{error}</div>}

          {data && (
            <div className={loading ? 'opacity-60 transition-opacity' : ''}>
              {/* Client / date / statut */}
              <div className="grid grid-cols-2 gap-2 text-sm mb-4">
                <div className="col-span-2 flex items-center gap-2 font-semibold text-gray-800">
                  <User size={15} className="text-gray-400" /> {data.clientName}
                  {data.clientPhone && (
                    <a href={`tel:${data.clientPhone}`} className="mr-auto flex items-center gap-1 text-blue-600 text-xs font-normal">
                      <Phone size={13} /> {data.clientPhone}
                    </a>
                  )}
                </div>
                <div className="flex items-center gap-1 text-gray-600">
                  <Calendar size={14} className="text-gray-400" /> {formatDate(data.date)}
                </div>
                <div className="text-left">
                  <span className="px-2 py-0.5 rounded-full bg-blue-50 text-blue-700 text-xs font-bold">{data.status}</span>
                </div>
                {data.seller && <div className="text-gray-500 text-xs">البائع: {data.seller}</div>}
                <div className="text-gray-500 text-xs text-left">الدفع: {data.paymentMethod}</div>
                {data.linkedLabel && <div className="col-span-2 text-xs text-gray-500">{data.linkedLabel}</div>}
              </div>

              {/* Lignes */}
              <div className="border rounded-lg overflow-hidden">
                <table className="w-full text-sm">
                  <thead className="bg-gray-100 text-gray-600 text-xs">
                    <tr>
                      <th className="px-2 py-2 text-right">المنتج</th>
                      <th className="px-2 py-2 text-center">الكمية</th>
                      <th className="px-2 py-2 text-center">الثمن</th>
                      <th className="px-2 py-2 text-left">المجموع</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.lines.length === 0 && (
                      <tr><td colSpan={4} className="px-2 py-4 text-center text-gray-400">لا توجد منتجات</td></tr>
                    )}
                    {data.lines.map((l, idx) => (
                      <tr key={idx} className="border-t">
                        <td className="px-2 py-1.5">
                          <span className="text-gray-800">{l.name}</span>
                          {l.isGift && <Gift size={12} className="inline mr-1 text-pink-500" />}
                          {l.discountPercent > 0 && <span className="text-[10px] text-orange-600 mr-1">-{l.discountPercent}%</span>}
                        </td>
                        <td className="px-2 py-1.5 text-center whitespace-nowrap">
                          {l.quantity} <span className="text-[11px] text-gray-500">{unitLabel(l.unitType)}</span>
                        </td>
                        <td className="px-2 py-1.5 text-center whitespace-nowrap">{l.unitPrice.toFixed(2)}</td>
                        <td className="px-2 py-1.5 text-left font-semibold whitespace-nowrap">{l.total.toFixed(2)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              {/* Totaux */}
              <div className="mt-3 space-y-1 text-sm">
                {data.discount > 0.009 && (
                  <>
                    <div className="flex justify-between text-gray-600"><span>المجموع قبل التخفيض</span><span>{money(data.subtotal)}</span></div>
                    <div className="flex justify-between text-orange-600"><span>التخفيض</span><span>-{money(data.discount)}</span></div>
                  </>
                )}
                <div className="flex justify-between font-bold text-gray-800 text-base"><span>المجموع</span><span>{money(data.total)}</span></div>
                <div className="flex justify-between text-green-700"><span>المدفوع</span><span>{money(data.paid)}</span></div>
                <div className={`flex justify-between font-bold ${data.remaining > 0.009 ? 'text-red-600' : 'text-green-700'}`}>
                  <span>الباقي</span><span>{money(data.remaining)}</span>
                </div>
              </div>

              {/* Paiements */}
              {data.payments.length > 0 && (
                <div className="mt-4">
                  <h3 className="text-xs font-bold text-gray-600 mb-1">الدفعات</h3>
                  <div className="space-y-1">
                    {data.payments.map((p) => (
                      <div key={p.id} className={`flex justify-between text-xs px-2 py-1 rounded ${p.status === 'cancelled' ? 'bg-gray-50 text-gray-400 line-through' : 'bg-green-50 text-green-800'}`}>
                        <span>{formatDate(p.date)} · {methodLabel(p.method)}</span>
                        <span className="font-semibold">{money(p.amount)}</span>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {data.notes && <p className="mt-4 text-xs text-gray-600 bg-yellow-50 p-2 rounded">{data.notes}</p>}
            </div>
          )}
        </div>

        {/* Actions de la page */}
        {actions && <div className="border-t p-3 flex flex-wrap gap-2 bg-gray-50">{actions}</div>}
      </aside>
    </div>
  )
}

/**
 * Navigation précédent / suivant dans une liste d'identifiants affichée.
 * Renvoie les callbacks (null en bout de liste) et le libellé « 3 / 25 ».
 */
export function bonNavigation(ids: string[], currentId: string | null, setId: (id: string) => void) {
  const idx = currentId ? ids.indexOf(currentId) : -1
  return {
    onPrev: idx > 0 ? () => setId(ids[idx - 1]) : null,
    onNext: idx >= 0 && idx < ids.length - 1 ? () => setId(ids[idx + 1]) : null,
    positionLabel: idx >= 0 ? `${idx + 1} / ${ids.length}` : undefined,
  }
}
