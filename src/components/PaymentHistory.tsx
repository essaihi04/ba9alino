import { useEffect, useMemo, useState } from 'react'
import { ChevronDown, History, Trash2 } from 'lucide-react'
import { supabase } from '../lib/supabase'
import { paymentsNet } from '../lib/invoiceBalance'
import { PAYMENT_SAVED_EVENT } from '../lib/paymentMeta'
import { GLOBAL_PAYMENT_PREFIX } from '../lib/globalPayment'
import { getActiveProfile } from '../lib/activeProfile'
import { announcePaymentDeleted, onePaymentSpec } from '../lib/deletePayments'
import { useBulkDelete } from './BulkDelete'

// Historique des paiements d'un client, d'une facture, d'une commande ou d'un
// fournisseur : quand, combien, comment, qui a payé, qui a enregistré.
export type PaymentHistoryKind = 'client' | 'invoice' | 'order' | 'supplier'

interface Row {
  id: string
  date: string | null
  createdAt: string | null
  amount: number
  method: string
  status: string
  payer: string
  receiver: string
  recorder: string
  ref: string
  notes: string
  group: string
  parts?: Row[]
}

const METHODS: Record<string, string> = {
  cash: 'نقدي', check: 'شيك', cheque: 'شيك', card: 'بطاقة', bank_transfer: 'تحويل بنكي', transfer: 'تحويل بنكي',
  mobile_payment: 'دفع محمول', credit: 'دين', return: 'مرتجع', avoir: 'رصيد مرتجع', other: 'أخرى',
}

const fmtDate = (v: string | null) => {
  if (!v) return '—'
  // « 2026-12-15 » : sans passer par UTC, pour ne pas changer de jour
  const day = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v)
  if (day) return `${day[3]}/${day[2]}/${day[1]}`
  const d = new Date(v)
  return Number.isNaN(d.getTime()) ? '—' : d.toLocaleDateString('fr-FR')
}
const fmtMoment = (v: string | null) => {
  const d = v ? new Date(v) : null
  return d && !Number.isNaN(d.getTime())
    ? d.toLocaleString('fr-FR', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' })
    : ''
}

const toRow = (p: any, ref = ''): Row => ({
  id: String(p.id),
  date: p.payment_date || p.created_at || null,
  createdAt: p.created_at || null,
  amount: Number(p.amount) || 0,
  method: String(p.payment_method || ''),
  status: String(p.status || 'completed'),
  payer: p.paid_by_name || '',
  receiver: p.received_by || '',
  recorder: p.recorded_by_name || '',
  ref,
  notes: p.notes || p.notes_ar || '',
  group: String(p.reference_number || '').startsWith(GLOBAL_PAYMENT_PREFIX) ? String(p.reference_number) : '',
})

const ok = <T,>(r: { data: T | null; error: any }): T => {
  if (r.error) throw r.error
  return (r.data || []) as T
}

async function loadClientSide(kind: 'client' | 'invoice' | 'order', id: string): Promise<Row[]> {
  const invoiceColumn = kind === 'invoice' ? 'id' : kind === 'order' ? 'order_id' : 'client_id'
  const [invoices, direct] = await Promise.all([
    supabase.from('invoices').select('id, invoice_number, order_id, payments(*)').eq(invoiceColumn, id).then(r => ok<any[]>(r as any)),
    kind === 'invoice'
      ? Promise.resolve([] as any[])
      : supabase.from('payments').select('*').eq(kind === 'order' ? 'order_id' : 'client_id', id).then(r => ok<any[]>(r as any)),
  ])
  const found = new Map<string, { p: any; ref: string }>()
  for (const inv of invoices) {
    for (const p of inv.payments || []) {
      // Même règle que le solde : paiement d'une AUTRE commande rattaché par erreur
      if (p.order_id && inv.order_id && p.order_id !== inv.order_id) continue
      found.set(String(p.id), { p, ref: inv.invoice_number ? `#${inv.invoice_number}` : '' })
    }
  }
  for (const p of direct) if (!found.has(String(p.id))) found.set(String(p.id), { p, ref: '' })

  const list = [...found.values()]
  // Encaissé par (caisse, commercial) quand le compte n'a pas été noté
  const ids = [...new Set(list.filter(x => !x.p.recorded_by_name && x.p.collected_by).map(x => String(x.p.collected_by)))]
  const names = new Map<string, string>()
  if (ids.length) {
    const { data } = await supabase.from('employees').select('id, name').in('id', ids)
    for (const e of (data || []) as any[]) names.set(String(e.id), e.name || '')
  }
  return list.map(({ p, ref }) => {
    const row = toRow(p, ref)
    return { ...row, recorder: row.recorder || names.get(String(p.collected_by)) || '' }
  })
}

async function loadSupplier(id: string): Promise<Row[]> {
  const [general, purchases] = await Promise.all([
    supabase.from('supplier_payments').select('*').eq('supplier_id', id).then(r => ok<any[]>(r as any)),
    supabase.from('purchases').select('id, purchase_number, status, purchase_payments(*)').eq('supplier_id', id).then(r => ok<any[]>(r as any)),
  ])
  return [
    ...general.map(p => toRow(p)),
    ...purchases.flatMap(pu => (pu.purchase_payments || []).map((p: any) => ({
      ...toRow(p, pu.purchase_number ? `#${pu.purchase_number}` : ''), recorder: p.created_by || '',
      ...(pu.status === 'cancelled' ? { status: 'cancelled' } : {}), // achat supprimé
    }))),
  ]
}

const time = (v: string | null) => (v ? new Date(v).getTime() || 0 : 0)

// Un versement global = plusieurs lignes `payments` : montré comme UN paiement,
// avec le détail de sa répartition.
const groupGlobal = (rows: Row[]): Row[] => {
  const out: Row[] = []
  const groups = new Map<string, Row>()
  for (const r of rows) {
    if (!r.group) { out.push(r); continue }
    const key = `${r.group}|${r.status}`
    const g = groups.get(key)
    if (g) {
      g.parts!.push(r)
      g.amount = Math.round((g.amount + r.amount) * 100) / 100
    } else {
      const first = { ...r, parts: [r] }
      groups.set(key, first)
      out.push(first)
    }
  }
  return out
}

// Liste seule (à mettre dans une ligne déroulée)
export function PaymentHistoryList({ kind, id, paid }: {
  kind: PaymentHistoryKind
  id: string
  // Montant payé affiché par la page : la part sans paiement enregistré est signalée
  paid?: number | null
}) {
  const [rows, setRows] = useState<Row[] | null>(null)
  const [error, setError] = useState(false)
  const [version, setVersion] = useState(0)

  useEffect(() => {
    const reload = () => setVersion(v => v + 1)
    window.addEventListener(PAYMENT_SAVED_EVENT, reload)
    return () => window.removeEventListener(PAYMENT_SAVED_EVENT, reload)
  }, [])

  useEffect(() => {
    let cancelled = false
    setError(false)
    ;(kind === 'supplier' ? loadSupplier(id) : loadClientSide(kind, id))
      .then(list => {
        if (cancelled) return
        setRows(list.sort((a, b) => time(b.date) - time(a.date) || time(b.createdAt) - time(a.createdAt)))
      })
      .catch(e => {
        console.error('Payment history load failed:', e)
        if (!cancelled) setError(true)
      })
    return () => { cancelled = true }
  }, [kind, id, version])

  // Une دفعة saisie par erreur : admin seulement
  const canDelete = (getActiveProfile() || 'admin') === 'admin'
  const del = useBulkDelete(onePaymentSpec(kind === 'supplier'), announcePaymentDeleted)

  const shown = useMemo(() => (kind === 'client' || kind === 'supplier' ? groupGlobal(rows || []) : rows || []), [kind, rows])

  if (error) return <p className="text-xs text-red-600 py-2">تعذر تحميل سجل الدفعات</p>
  if (!rows) return <p className="text-xs text-gray-500 py-2">جاري التحميل...</p>

  const missing = paid == null ? 0 : Math.round((paid - paymentsNet(rows)) * 100) / 100
  if (rows.length === 0 && missing <= 0.009) return <p className="text-xs text-gray-500 py-2">لا توجد دفعات مسجلة</p>

  const supplier = kind === 'supplier'
  const showRef = kind === 'client' || supplier
  const th = 'px-2 py-1.5 text-right font-bold whitespace-nowrap'
  const td = 'px-2 py-1.5 align-top'
  return (
    <div className="overflow-x-auto max-h-80 overflow-y-auto border border-gray-200 rounded-lg bg-white">
      <table className="w-full text-xs text-gray-800">
        <thead className="bg-gray-100 sticky top-0">
          <tr>
            <th className={th}>التاريخ</th>
            <th className={th}>المبلغ</th>
            <th className={th}>الطريقة</th>
            <th className={th}>من دفع</th>
            {supplier && <th className={th}>المستلم</th>}
            <th className={th}>سجلها</th>
            {showRef && <th className={th}>{supplier ? 'الشراء' : 'الفاتورة'}</th>}
            {canDelete && <th className={th}></th>}
          </tr>
        </thead>
        <tbody>
          {shown.map(r => {
            const cancelled = r.status === 'cancelled'
            const refunded = r.status === 'refunded'
            return (
              <tr key={r.id} className={`border-t ${cancelled ? 'text-gray-400' : ''}`} title={r.notes || undefined}>
                <td className={`${td} whitespace-nowrap`}>{fmtDate(r.date)}</td>
                <td className={`${td} whitespace-nowrap font-bold ${cancelled ? 'line-through' : refunded ? 'text-red-600' : 'text-green-700'}`}>
                  {refunded ? '-' : ''}{r.amount.toFixed(2)}
                  {(cancelled || refunded) && <span className="inline-block mr-1 font-normal">({cancelled ? 'ملغاة' : 'مسترجعة'})</span>}
                </td>
                <td className={`${td} whitespace-nowrap`}>
                  {METHODS[r.method] || r.method || '—'}
                  {r.group && <div className="text-[10px] font-bold text-indigo-600">دفعة إجمالية</div>}
                </td>
                <td className={td}>{r.payer || '—'}</td>
                {supplier && <td className={td}>{r.receiver || '—'}</td>}
                <td className={td}>
                  {r.recorder || '—'}
                  {r.createdAt && <div className="text-[10px] text-gray-400 whitespace-nowrap">{fmtMoment(r.createdAt)}</div>}
                </td>
                {showRef && <td className={`${td} whitespace-nowrap`}>
                  {r.parts && r.parts.length > 1 ? (
                    <details>
                      <summary className="cursor-pointer font-bold text-indigo-700">{r.parts.length} {supplier ? 'مشتريات' : 'فواتير'}</summary>
                      {r.parts.map(x => <div key={x.id} className="text-[11px]"><bdi>{x.ref || (supplier ? 'دين سابق / تسبيق' : '—')}</bdi> : {x.amount.toFixed(2)}</div>)}
                    </details>
                  ) : <bdi dir="ltr">{r.ref || '—'}</bdi>}
                </td>}
                {canDelete && (
                  <td className={td}>
                    {!cancelled && r.method !== 'return' && (
                      <button
                        type="button"
                        title="حذف الدفعة"
                        aria-label="حذف الدفعة"
                        onClick={() => del.ask((r.parts || [r]).map(x => x.id))}
                        className="p-1.5 text-red-600 hover:bg-red-50 rounded"
                      >
                        <Trash2 size={14} />
                      </button>
                    )}
                  </td>
                )}
              </tr>
            )
          })}
          {missing > 0.009 && (
            <tr className="border-t bg-amber-50 text-amber-800">
              <td className={td}>—</td>
              <td className={`${td} font-bold whitespace-nowrap`}>{missing.toFixed(2)}</td>
              <td className={td} colSpan={6}>مبلغ مدفوع بدون تفاصيل</td>
            </tr>
          )}
        </tbody>
      </table>
      {del.modal}
    </div>
  )
}

// Bouton « سجل الدفعات » d'une ligne de tableau
export function PaymentHistoryButton({ open, onClick, className = '' }: { open: boolean; onClick: () => void; className?: string }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-expanded={open}
      title="سجل الدفعات"
      aria-label="سجل الدفعات"
      className={`inline-flex items-center gap-0.5 p-1.5 rounded-lg transition-colors ${open ? 'bg-indigo-600 text-white' : 'bg-indigo-100 hover:bg-indigo-200 text-indigo-700'} ${className}`}
    >
      <History size={14} />
      <span className="text-xs font-bold whitespace-nowrap">الدفعات</span>
      <ChevronDown size={12} className={`transition-transform ${open ? 'rotate-180' : ''}`} />
    </button>
  )
}

// Ligne déroulée sous la ligne du tableau
export function PaymentHistoryRow({ colSpan, ...list }: { colSpan: number; kind: PaymentHistoryKind; id: string; paid?: number | null }) {
  return (
    <tr className="bg-indigo-50">
      <td colSpan={colSpan} className="px-3 py-2">
        <p className="text-xs font-bold text-indigo-800 mb-1">سجل الدفعات</p>
        <PaymentHistoryList {...list} />
      </td>
    </tr>
  )
}

// Section à dérouler (fiches et fenêtres)
export default function PaymentHistory({ defaultOpen = false, className = '', ...list }: {
  kind: PaymentHistoryKind
  id: string
  paid?: number | null
  defaultOpen?: boolean
  className?: string
}) {
  const [open, setOpen] = useState(defaultOpen)
  return (
    <div className={className}>
      <button
        type="button"
        onClick={(e) => { e.stopPropagation(); setOpen(o => !o) }}
        aria-expanded={open}
        className="w-full flex items-center justify-between gap-2 px-3 py-2 rounded-lg bg-indigo-50 hover:bg-indigo-100 text-indigo-800 text-sm font-bold"
      >
        <span className="flex items-center gap-2"><History size={16} /> سجل الدفعات</span>
        <ChevronDown size={16} className={`transition-transform ${open ? 'rotate-180' : ''}`} />
      </button>
      {open && <div className="mt-2" onClick={(e) => e.stopPropagation()}><PaymentHistoryList {...list} /></div>}
    </div>
  )
}
