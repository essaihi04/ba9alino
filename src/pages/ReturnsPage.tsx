import { useEffect, useMemo, useState } from 'react'
import { Undo2, Plus, X, CheckCircle, XCircle, Ban, Clock, Loader2, History } from 'lucide-react'
import { supabase } from '../lib/supabase'
import { useLiveSync } from '../lib/useLiveSync'
import { usePageState, useUpdateEffect } from '../lib/pageState'
import { useBackHandler } from '../lib/navigation'
import { searchMatches } from '../utils/searchNormalize'
import { unitLabel } from '../utils/units'
import ListSearchInput from '../components/ListSearchInput'
import ReturnFormModal from '../components/ReturnFormModal'
import { SelectBox, SelectionBar, useBulkDelete, useSelection } from '../components/BulkDelete'
import { returnsSpec } from '../lib/deleteRecords'
import {
  RETURN_STATUS_LABELS, RETURN_SOURCE_LABELS, RETURN_EVENT_LABELS, REFUND_MODE_LABELS,
  validateReturn, refuseReturn, cancelReturn, fetchReturnEvents,
  type ReturnStatus, type RefundMode,
} from '../lib/returns'

const STATUS_STYLE: Record<ReturnStatus, string> = {
  pending: 'bg-amber-100 text-amber-800',
  validated: 'bg-green-100 text-green-800',
  refused: 'bg-gray-200 text-gray-700',
  cancelled: 'bg-red-100 text-red-700',
}
const fmtDate = (d?: string | null) => (d ? new Date(d).toLocaleString('fr-FR', { day: '2-digit', month: '2-digit', year: '2-digit', hour: '2-digit', minute: '2-digit' }) : '')
const money = (n: any) => Number(n || 0).toFixed(2)

export default function ReturnsPage() {
  const [returns, setReturns] = useState<any[]>([])
  const [loading, setLoading] = useState(true)
  const [search, setSearch] = usePageState('search', '')
  const [status, setStatus] = usePageState<string>('status', 'all')
  const [dateFrom, setDateFrom] = usePageState('dateFrom', '')
  const [dateTo, setDateTo] = usePageState('dateTo', '')
  const [page, setPage] = usePageState('page', 1)
  const [showNew, setShowNew] = useState(false)
  const [openId, setOpenId] = usePageState<string | null>('openId', null)

  // Changement fait ailleurs (autre PC, téléphone) : la liste suit toute seule
  useLiveSync(['returns'], () => { load(true) })

  const load = async (silent = false) => {
    if (!silent) setLoading(true)
    const { data, error } = await supabase.from('returns').select('*').order('created_at', { ascending: false })
    if (error) {
      console.error('Retours non chargés:', error)
      setReturns([])
    } else setReturns(data || [])
    setLoading(false)
  }
  useEffect(() => { load() }, [])

  const filtered = useMemo(() => returns.filter(r => {
    // Supprimés (annulés) : visibles seulement avec leur filtre
    if (status === 'all' ? r.status === 'cancelled' : r.status !== status) return false
    if (search && !searchMatches(search, r.return_number, r.client_name, r.invoice_number, r.requested_by_name)) return false
    const d = String(r.created_at || '').slice(0, 10)
    if (dateFrom && d < dateFrom) return false
    if (dateTo && d > dateTo) return false
    return true
  }), [returns, status, search, dateFrom, dateTo])
  useUpdateEffect(() => { setPage(1) }, [status, search, dateFrom, dateTo])

  const PAGE_SIZE = 50
  const pageCount = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE))
  const current = Math.min(page, pageCount)
  const paged = filtered.slice((current - 1) * PAGE_SIZE, current * PAGE_SIZE)

  const sel = useSelection(paged.map(x => x.id))
  const del = useBulkDelete(returnsSpec, () => { sel.clear(); load(true) })

  const pendingCount = returns.filter(r => r.status === 'pending').length
  const validated = filtered.filter(r => r.status === 'validated')
  const sum = (k: string) => validated.reduce((s, r) => s + Number(r[k] || 0), 0)
  const opened = returns.find(r => r.id === openId) || null

  return (
    <div className="p-3 md:p-5 space-y-4" dir="rtl">
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <h1 className="text-2xl font-bold text-gray-800 flex items-center gap-2">
          <Undo2 className="text-orange-600" /> المرتجعات
          {pendingCount > 0 && (
            <button onClick={() => setStatus('pending')} className="text-sm bg-amber-500 text-white rounded-full px-3 py-0.5">
              {pendingCount} في الانتظار
            </button>
          )}
        </h1>
        <button onClick={() => setShowNew(true)} className="flex items-center gap-2 bg-orange-500 hover:bg-orange-600 text-white font-bold px-4 py-2 rounded-xl">
          <Plus size={18} /> إرجاع جديد
        </button>
      </div>

      <div className="grid grid-cols-2 md:grid-cols-4 gap-2">
        <Stat label="مجموع المرتجعات" value={sum('total_amount')} color="text-orange-700" />
        <Stat label="خصم من الديون" value={sum('debt_amount')} color="text-blue-700" />
        <Stat label="استرجاع نقدي" value={sum('cash_amount')} color="text-red-700" />
        <Stat label="رصيد للزبناء (avoir)" value={sum('credit_amount')} color="text-purple-700" />
      </div>

      <div className="bg-white rounded-xl shadow-sm p-3 flex flex-wrap gap-2 items-center">
        <div className="flex-1 min-w-[200px]">
          <ListSearchInput value={search} onChange={setSearch} placeholder="رقم الإرجاع، الزبون، الفاتورة…" />
        </div>
        <select value={status} onChange={e => setStatus(e.target.value)} className="border rounded-lg px-3 py-2">
          <option value="all">كل الحالات</option>
          {(Object.keys(RETURN_STATUS_LABELS) as ReturnStatus[]).map(s => <option key={s} value={s}>{RETURN_STATUS_LABELS[s]}</option>)}
        </select>
        <input type="date" value={dateFrom} onChange={e => setDateFrom(e.target.value)} className="border rounded-lg px-2 py-2" />
        <input type="date" value={dateTo} onChange={e => setDateTo(e.target.value)} className="border rounded-lg px-2 py-2" />
      </div>

      <SelectionBar sel={sel} onDelete={del.ask} />

      <div className="bg-white rounded-xl shadow-sm overflow-x-auto">
        {loading ? (
          <div className="py-12 text-center"><Loader2 className="inline animate-spin text-orange-500" size={28} /></div>
        ) : filtered.length === 0 ? (
          <div className="py-12 text-center text-gray-400">لا توجد مرتجعات</div>
        ) : (
          <table className="phone-cards w-full text-sm">
            <thead className="bg-gray-50 text-gray-700">
              <tr>
                <th className="px-3 py-2 text-center"><SelectBox checked={sel.all} onChange={sel.toggleAll} title="تحديد الكل" /></th>
                <th className="px-3 py-2 text-right">رقم الإرجاع</th>
                <th className="px-3 py-2 text-right">التاريخ</th>
                <th className="px-3 py-2 text-right">الزبون</th>
                <th className="px-3 py-2 text-right">الفاتورة</th>
                <th className="px-3 py-2 text-right">المبلغ</th>
                <th className="px-3 py-2 text-right">التسوية</th>
                <th className="px-3 py-2 text-right">المصدر</th>
                <th className="px-3 py-2 text-right">الحالة</th>
              </tr>
            </thead>
            <tbody>
              {paged.map(r => (
                <tr key={r.id} onClick={() => setOpenId(r.id)} className={`border-t cursor-pointer hover:bg-orange-50 ${openId === r.id ? 'bg-orange-100' : ''}`}>
                  <td className="px-3 py-2 text-center" onClick={e => e.stopPropagation()}><SelectBox checked={sel.has(r.id)} onChange={() => sel.toggle(r.id)} /></td>
                  <td className="px-3 py-2 font-bold">{r.return_number}</td>
                  <td className="px-3 py-2 whitespace-nowrap">{fmtDate(r.created_at)}</td>
                  <td className="px-3 py-2">{r.client_name || 'زبون نقدي'}</td>
                  <td className="px-3 py-2">{r.invoice_number}</td>
                  <td className="px-3 py-2 font-bold text-orange-700">{money(r.total_amount)}</td>
                  <td className="px-3 py-2 text-xs">{settlementText(r)}</td>
                  <td className="px-3 py-2 text-xs">{RETURN_SOURCE_LABELS[r.source as keyof typeof RETURN_SOURCE_LABELS] || r.source}<div className="text-gray-500">{r.requested_by_name}</div></td>
                  <td className="px-3 py-2"><span className={`px-2 py-0.5 rounded-full text-xs font-bold ${STATUS_STYLE[r.status as ReturnStatus]}`}>{RETURN_STATUS_LABELS[r.status as ReturnStatus]}</span></td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {pageCount > 1 && (
          <div className="flex items-center justify-center gap-2 py-3 text-sm">
            <button disabled={current <= 1} onClick={() => setPage(current - 1)} className="px-3 py-1.5 rounded-lg border disabled:opacity-40">السابق</button>
            <span>صفحة <b>{current}</b> / {pageCount}</span>
            <button disabled={current >= pageCount} onClick={() => setPage(current + 1)} className="px-3 py-1.5 rounded-lg border disabled:opacity-40">التالي</button>
          </div>
        )}
      </div>

      {showNew && (
        <ReturnFormModal
          source="admin"
          onClose={() => setShowNew(false)}
          onDone={(res) => { setShowNew(false); load().then(() => setOpenId(res.returnId)) }}
        />
      )}

      {opened && <ReturnDetail ret={opened} onClose={() => setOpenId(null)} onChanged={load} />}
      {del.modal}
    </div>
  )
}

function Stat({ label, value, color }: { label: string; value: number; color: string }) {
  return (
    <div className="bg-white rounded-xl shadow-sm p-3">
      <div className="text-xs text-gray-500">{label}</div>
      <div className={`text-lg font-bold ${color}`}>{money(value)} DH</div>
    </div>
  )
}

export function settlementText(r: any) {
  if (r.status === 'pending') return 'في انتظار القبول'
  if (r.settlement === 'ticket') return `خصم داخل الفاتورة ${money(r.total_amount)}`
  const parts: string[] = []
  if (Number(r.debt_amount) > 0) parts.push(`دين −${money(r.debt_amount)}`)
  if (Number(r.cash_amount) > 0) parts.push(`نقدا ${money(r.cash_amount)}`)
  if (Number(r.credit_amount) > 0) parts.push(`${r.settlement === 'exchange' ? 'استبدال' : 'رصيد'} ${money(r.credit_amount)}`)
  return parts.join(' · ') || '—'
}

function ReturnDetail({ ret, onClose, onChanged }: { ret: any; onClose: () => void; onChanged: () => Promise<void> | void }) {
  const [events, setEvents] = useState<any[]>([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [mode, setMode] = useState<RefundMode>('credit')
  useBackHandler(true, onClose, 10)

  const loadEvents = () => fetchReturnEvents(ret.id).then(setEvents).catch(() => setEvents([]))
  useEffect(() => { loadEvents() }, [ret.id, ret.status])

  const run = async (fn: () => Promise<any>) => {
    setBusy(true)
    setError(null)
    try {
      await fn()
      await onChanged()
      await loadEvents()
    } catch (e: any) {
      setError(e?.message || String(e))
    } finally {
      setBusy(false)
    }
  }
  const askReason = (title: string) => {
    const r = window.prompt(title)
    return r === null ? null : r.trim()
  }

  const items: any[] = Array.isArray(ret.items) ? ret.items : []

  return (
    <div className="fixed inset-0 z-[90] flex" dir="rtl">
      <div className="flex-1 bg-black/30" onClick={onClose} />
      <div className="w-full max-w-xl bg-white h-full shadow-2xl flex flex-col">
        <div className="flex items-center justify-between px-4 py-3 border-b bg-orange-50">
          <div>
            <div className="text-lg font-bold text-orange-800">{ret.return_number}</div>
            <div className="text-xs text-gray-600">{fmtDate(ret.created_at)} · {RETURN_SOURCE_LABELS[ret.source as keyof typeof RETURN_SOURCE_LABELS]}</div>
          </div>
          <div className="flex items-center gap-2">
            <span className={`px-2 py-0.5 rounded-full text-xs font-bold ${STATUS_STYLE[ret.status as ReturnStatus]}`}>{RETURN_STATUS_LABELS[ret.status as ReturnStatus]}</span>
            <button onClick={onClose} className="p-1.5 rounded-lg hover:bg-orange-100"><X size={20} /></button>
          </div>
        </div>

        <div className="flex-1 overflow-y-auto p-4 space-y-4">
          <div className="grid grid-cols-2 gap-2 text-sm">
            <Info label="الزبون" value={ret.client_name || 'زبون نقدي'} />
            <Info label="الفاتورة" value={ret.invoice_number || '—'} />
            <Info label="طلب بواسطة" value={ret.requested_by_name || '—'} />
            <Info label="قبل بواسطة" value={ret.validated_by_name ? `${ret.validated_by_name} · ${fmtDate(ret.validated_at)}` : '—'} />
            {ret.reason && <div className="col-span-2"><Info label="السبب" value={ret.reason} /></div>}
          </div>

          <table className="w-full text-sm border rounded-xl overflow-hidden">
            <thead className="bg-gray-100">
              <tr>
                <th className="px-2 py-1.5 text-right">المنتوج</th>
                <th className="px-2 py-1.5 text-center">الكمية</th>
                <th className="px-2 py-1.5 text-center">الثمن</th>
                <th className="px-2 py-1.5 text-center">المجموع</th>
              </tr>
            </thead>
            <tbody>
              {items.map((it, i) => (
                <tr key={i} className="border-t">
                  <td className="px-2 py-1.5">{it.product_name}</td>
                  <td className="px-2 py-1.5 text-center whitespace-nowrap">{it.quantity} {unitLabel(it.unit_type)}</td>
                  <td className="px-2 py-1.5 text-center">{money(it.unit_price)}</td>
                  <td className="px-2 py-1.5 text-center font-bold">{money(it.total)}</td>
                </tr>
              ))}
              <tr className="border-t bg-orange-50 font-bold">
                <td className="px-2 py-1.5" colSpan={3}>المجموع</td>
                <td className="px-2 py-1.5 text-center text-orange-700">{money(ret.total_amount)}</td>
              </tr>
            </tbody>
          </table>

          {ret.status === 'validated' && (
            <div className="text-sm bg-green-50 border border-green-200 rounded-xl p-3">
              <div className="font-bold text-green-800 mb-1">التسوية</div>
              <div>{settlementText(ret)}</div>
              <div className="text-gray-600 mt-1">السلعة رجعت إلى المخزون.</div>
              {ret.settlement === 'ticket' && <div className="text-gray-600">للإلغاء : عدّل الفاتورة في الكايس واحذف سطر المرتجع.</div>}
            </div>
          )}

          {ret.status === 'pending' && (
            <div className="bg-amber-50 border border-amber-200 rounded-xl p-3 space-y-2">
              <div className="font-bold text-amber-800 flex items-center gap-1"><Clock size={16} /> قبول الطلب عند استلام السلعة</div>
              <div className="text-sm text-gray-700">يخصم من دين الفاتورة أولا، والباقي :</div>
              <div className="flex gap-2">
                {(['credit'] as RefundMode[]).map(m => (
                  <button key={m} onClick={() => setMode(m)} className={`px-3 py-1.5 rounded-lg border-2 font-bold text-sm ${mode === m ? 'border-orange-500 bg-orange-500 text-white' : 'border-orange-200'}`}>{REFUND_MODE_LABELS[m]}</button>
                ))}
              </div>
            </div>
          )}

          {error && <div className="bg-red-50 text-red-700 border border-red-200 rounded-xl px-3 py-2 text-sm font-semibold">{error}</div>}

          <div>
            <div className="font-bold text-gray-700 flex items-center gap-1 mb-2"><History size={16} /> سجل العمليات</div>
            <ol className="relative border-r-2 border-orange-200 pr-4 space-y-3">
              {events.map(ev => (
                <li key={ev.id} className="relative">
                  <span className="absolute -right-[23px] top-1 w-3 h-3 rounded-full bg-orange-400" />
                  <div className="text-sm font-bold text-gray-800">{RETURN_EVENT_LABELS[ev.action] || ev.action}</div>
                  <div className="text-xs text-gray-500">{fmtDate(ev.created_at)} · {ev.actor_name || '—'}</div>
                  {ev.details && <EventDetails action={ev.action} details={ev.details} />}
                </li>
              ))}
              {events.length === 0 && <li className="text-sm text-gray-400">—</li>}
            </ol>
          </div>
        </div>

        <div className="border-t p-3 flex gap-2">
          {ret.status === 'pending' && (
            <>
              <button disabled={busy} onClick={() => run(() => validateReturn(ret.id, mode))} className="flex-[2] py-2.5 rounded-xl bg-green-600 hover:bg-green-700 text-white font-bold flex items-center justify-center gap-2 disabled:opacity-50">
                {busy ? <Loader2 size={18} className="animate-spin" /> : <CheckCircle size={18} />} قبول (السلعة وصلت)
              </button>
              <button disabled={busy} onClick={() => { const r = askReason('سبب الرفض ؟'); if (r !== null) run(() => refuseReturn(ret.id, r)) }} className="flex-1 py-2.5 rounded-xl bg-gray-100 hover:bg-gray-200 font-bold flex items-center justify-center gap-2 disabled:opacity-50">
                <XCircle size={18} /> رفض
              </button>
            </>
          )}
          {ret.status === 'validated' && ret.settlement !== 'ticket' && (
            <button disabled={busy} onClick={() => {
              const r = askReason(`إلغاء الإرجاع ${ret.return_number} ؟\nسيتم إرجاع المخزون والدين والرصيد كما كانت.\nسبب الإلغاء :`)
              if (r !== null) run(() => cancelReturn(ret.id, r))
            }} className="flex-1 py-2.5 rounded-xl bg-red-50 hover:bg-red-100 text-red-700 font-bold flex items-center justify-center gap-2 disabled:opacity-50">
              {busy ? <Loader2 size={18} className="animate-spin" /> : <Ban size={18} />} إلغاء الإرجاع
            </button>
          )}
          <button onClick={onClose} className="flex-1 py-2.5 rounded-xl bg-gray-100 hover:bg-gray-200 font-bold">إغلاق</button>
        </div>
      </div>
    </div>
  )
}

function Info({ label, value }: { label: string; value: string }) {
  return (
    <div className="bg-gray-50 rounded-lg px-3 py-2">
      <div className="text-xs text-gray-500">{label}</div>
      <div className="font-semibold text-gray-800">{value}</div>
    </div>
  )
}

function EventDetails({ action, details }: { action: string; details: any }) {
  const d = details || {}
  const parts: string[] = []
  if (d.amount != null) parts.push(`${money(d.amount)} DH`)
  if (d.total != null && action !== 'validated') parts.push(`المجموع ${money(d.total)}`)
  if (action === 'validated') parts.push(`دين ${money(d.debt)} · نقدا ${money(d.cash)} · رصيد ${money(d.credit)}`)
  if (Array.isArray(d.lines) && d.lines[0]?.name) parts.push(d.lines.map((l: any) => `${l.name} × ${l.qty}`).join('، '))
  if (Array.isArray(d.lines) && d.lines[0]?.base_qty != null) parts.push(`${d.lines.length} منتوج`)
  if (d.reason) parts.push(`السبب : ${d.reason}`)
  if (parts.length === 0) return null
  return <div className="text-xs text-gray-600 mt-0.5">{parts.join(' — ')}</div>
}
