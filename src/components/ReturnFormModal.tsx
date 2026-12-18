import { useEffect, useMemo, useState } from 'react'
import { X, Search, Undo2, Loader2 } from 'lucide-react'
import { supabase } from '../lib/supabase'
import { unitLabel, allowsDecimalQuantity } from '../utils/units'
import { useBackHandler } from '../lib/navigation'
import {
  createReturn, loadReturnableInvoice, REFUND_MODE_LABELS,
  type RefundMode, type ReturnableLine, type ReturnSource,
} from '../lib/returns'

// Fenêtre « إرجاع » : choisir la vente, les produits rendus et le règlement.
// Utilisée par la page Retours, la page Ventes, la caisse et le commercial.
export default function ReturnFormModal(props: {
  invoiceId?: string | null
  source: ReturnSource
  /** Caisse ouverte : permet le remboursement en espèces */
  cashSessionId?: string | null
  warehouseId?: string | null
  /** Échange : la caisse s'ouvre ensuite avec l'avoir */
  allowExchange?: boolean
  /** Commercial : ne fait qu'une demande, validée par l'admin */
  requestOnly?: boolean
  /** Limite la recherche aux ventes de ces clients (commercial) */
  clientIds?: string[]
  /** Caisse, vente reprise : n'afficher que ce produit (clé returnLineKey) */
  onlyKey?: string | null
  onClose: () => void
  onDone: (result: { returnId: string; returnNumber: string; refundMode: RefundMode; creditAmount: number; clientId: string | null; status: string }) => void
}) {
  const [invoiceId, setInvoiceId] = useState<string | null>(props.invoiceId || null)
  const [search, setSearch] = useState('')
  const [results, setResults] = useState<any[]>([])
  const [searching, setSearching] = useState(false)
  const [loading, setLoading] = useState(false)
  const [data, setData] = useState<{ invoice: any; lines: ReturnableLine[]; remaining: number } | null>(null)
  const [qty, setQty] = useState<Record<string, string>>({})
  const [reason, setReason] = useState('')
  const [refundMode, setRefundMode] = useState<RefundMode>(props.cashSessionId ? 'cash' : 'credit')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useBackHandler(true, props.onClose, 20)

  // Recherche de la vente (numéro ou nom du client)
  useEffect(() => {
    if (invoiceId) return
    const term = search.trim()
    let cancelled = false
    const t = setTimeout(async () => {
      setSearching(true)
      try {
        let q = supabase
          .from('invoices')
          .select('id, invoice_number, client_id, client_name, total_amount, created_at, invoice_date, status, clients(company_name_ar)')
          .not('status', 'in', '(draft,cancelled)')
          .order('created_at', { ascending: false })
          .limit(30)
        if (props.clientIds) q = q.in('client_id', props.clientIds.length ? props.clientIds : ['00000000-0000-0000-0000-000000000000'])
        if (term) {
          // Numéro de facture, ou clients dont le nom correspond
          const { data: cls } = await supabase.from('clients').select('id').ilike('company_name_ar', `%${term}%`).limit(50)
          const ids = (cls || []).map((c: any) => c.id)
          q = ids.length
            ? q.or(`invoice_number.ilike.%${term}%,client_id.in.(${ids.join(',')})`)
            : q.ilike('invoice_number', `%${term}%`)
        }
        const { data: rows } = await q
        if (!cancelled) setResults(rows || [])
      } finally {
        if (!cancelled) setSearching(false)
      }
    }, 300)
    return () => { cancelled = true; clearTimeout(t) }
  }, [search, invoiceId])

  // Lignes de la vente choisie
  useEffect(() => {
    if (!invoiceId) { setData(null); return }
    let cancelled = false
    setLoading(true)
    setError(null)
    loadReturnableInvoice(invoiceId)
      .then(d => { if (!cancelled) { setData(d); setQty({}) } })
      .catch(e => { if (!cancelled) setError(e?.message || String(e)) })
      .finally(() => { if (!cancelled) setLoading(false) })
    return () => { cancelled = true }
  }, [invoiceId])

  // Produit choisi depuis une ligne de la caisse ; « كل المنتجات » montre tout
  const [showAll, setShowAll] = useState(false)
  const keyFound = !!props.onlyKey && (data?.lines || []).some(l => l.key === props.onlyKey)
  const shownLines = (data?.lines || []).filter(l => showAll || !keyFound || l.key === props.onlyKey)

  const chosen = useMemo(() => shownLines
    .map(l => ({ ...l, quantity: Math.min(l.max, Math.max(0, Number(qty[l.key]) || 0)) }))
    .filter(l => l.quantity > 0), [shownLines, qty])
  const total = Math.round(chosen.reduce((s, l) => s + l.quantity * l.unit_price, 0) * 100) / 100
  const debtPart = Math.min(total, data?.remaining || 0)
  const rest = Math.round((total - debtPart) * 100) / 100

  const submit = async () => {
    if (!data || chosen.length === 0) return
    setSaving(true)
    setError(null)
    try {
      const ret = await createReturn({
        invoiceId: data.invoice.id,
        lines: chosen,
        source: props.source,
        validateNow: !props.requestOnly,
        refundMode,
        reason: reason.trim() || undefined,
        cashSessionId: props.cashSessionId || null,
        warehouseId: props.warehouseId || null,
      })
      props.onDone({
        returnId: ret.id,
        returnNumber: ret.return_number,
        refundMode,
        creditAmount: props.requestOnly ? 0 : rest,
        clientId: data.invoice.client_id || null,
        status: props.requestOnly ? 'pending' : 'validated',
      })
    } catch (e: any) {
      setError(e?.message || String(e))
    } finally {
      setSaving(false)
    }
  }

  const modes: RefundMode[] = [
    ...(props.cashSessionId ? ['cash' as RefundMode] : []),
    'credit',
    ...(props.allowExchange ? ['exchange' as RefundMode] : []),
  ]
  const clientName = data?.invoice?.clients?.company_name_ar || data?.invoice?.client_name || 'زبون نقدي'

  return (
    <div className="fixed inset-0 bg-black/50 z-[95] flex items-center justify-center p-2" dir="rtl" onClick={props.onClose}>
      <div className="bg-white rounded-2xl shadow-2xl w-full max-w-2xl max-h-[94vh] flex flex-col" onClick={e => e.stopPropagation()}>
        <div className="flex items-center justify-between px-4 py-3 border-b bg-orange-50 rounded-t-2xl">
          <h2 className="text-lg font-bold text-orange-800 flex items-center gap-2">
            <Undo2 size={20} /> {props.requestOnly ? 'طلب إرجاع' : 'إرجاع سلعة'}
          </h2>
          <button onClick={props.onClose} className="p-1.5 rounded-lg hover:bg-orange-100"><X size={20} /></button>
        </div>

        <div className="flex-1 overflow-y-auto p-4 space-y-3">
          {!invoiceId && (
            <>
              <div className="relative">
                <Search size={18} className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-400" />
                <input
                  autoFocus
                  value={search}
                  onChange={e => setSearch(e.target.value)}
                  placeholder="رقم الفاتورة أو اسم الزبون"
                  className="w-full pr-10 pl-3 py-2.5 border-2 border-gray-200 rounded-xl focus:border-orange-400 outline-none"
                />
              </div>
              {searching && <div className="text-center text-gray-500 py-2"><Loader2 className="inline animate-spin" size={18} /></div>}
              <div className="space-y-1.5">
                {results.map(inv => (
                  <button
                    key={inv.id}
                    onClick={() => setInvoiceId(inv.id)}
                    className="w-full text-right flex items-center justify-between gap-2 px-3 py-2 rounded-xl border border-gray-200 hover:border-orange-400 hover:bg-orange-50"
                  >
                    <div className="min-w-0">
                      <div className="font-bold text-gray-800 truncate">{inv.clients?.company_name_ar || inv.client_name || 'زبون نقدي'}</div>
                      <div className="text-xs text-gray-500">{inv.invoice_number} · {new Date(inv.invoice_date || inv.created_at).toLocaleDateString('fr-FR')}</div>
                    </div>
                    <div className="font-bold text-gray-700 whitespace-nowrap">{Number(inv.total_amount || 0).toFixed(2)} DH</div>
                  </button>
                ))}
                {!searching && results.length === 0 && <div className="text-center text-gray-400 py-4">لا توجد مبيعات</div>}
              </div>
            </>
          )}

          {invoiceId && loading && <div className="text-center py-8"><Loader2 className="inline animate-spin text-orange-500" size={28} /></div>}

          {invoiceId && data && (
            <>
              <div className="flex items-center justify-between bg-gray-50 rounded-xl px-3 py-2">
                <div className="min-w-0">
                  <div className="font-bold text-gray-800 truncate">{clientName}</div>
                  <div className="text-xs text-gray-500">{data.invoice.invoice_number} · {new Date(data.invoice.invoice_date || data.invoice.created_at).toLocaleDateString('fr-FR')}</div>
                </div>
                {!props.invoiceId && (
                  <button onClick={() => { setInvoiceId(null); setData(null) }} className="text-sm text-orange-700 font-bold hover:underline">تغيير</button>
                )}
              </div>

              <div className="border rounded-xl overflow-hidden">
                <table className="w-full text-sm">
                  <thead className="bg-gray-100 text-gray-700">
                    <tr>
                      <th className="px-2 py-2 text-right">المنتوج</th>
                      <th className="px-2 py-2 text-center">مباع</th>
                      <th className="px-2 py-2 text-center">الثمن</th>
                      <th className="px-2 py-2 text-center w-28">كمية الإرجاع</th>
                    </tr>
                  </thead>
                  <tbody>
                    {shownLines.map(l => (
                      <tr key={l.key} className="border-t">
                        <td className="px-2 py-2">
                          <div className="font-semibold text-gray-800">{l.product_name}</div>
                          <div className="text-xs text-gray-500">{unitLabel(l.unit_type)}{l.already_returned > 0 ? ` · سبق إرجاع ${l.already_returned}` : ''}</div>
                        </td>
                        <td className="px-2 py-2 text-center">{l.sold}</td>
                        <td className="px-2 py-2 text-center">{l.unit_price.toFixed(2)}</td>
                        <td className="px-2 py-2">
                          {l.max > 0 ? (
                            <div className="flex items-center gap-1">
                              <input
                                type="number"
                                inputMode="decimal"
                                min={0}
                                max={l.max}
                                step={allowsDecimalQuantity(l.unit_type) ? 0.001 : 1}
                                value={qty[l.key] ?? ''}
                                placeholder="0"
                                onChange={e => setQty(prev => ({ ...prev, [l.key]: e.target.value }))}
                                className="w-16 text-center border rounded-lg py-1"
                              />
                              <button
                                type="button"
                                onClick={() => setQty(prev => ({ ...prev, [l.key]: String(l.max) }))}
                                className="text-xs text-orange-700 font-bold whitespace-nowrap"
                              >
                                الكل
                              </button>
                            </div>
                          ) : (
                            <div className="text-xs text-gray-400 text-center">تم إرجاعه</div>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              {props.onlyKey && !keyFound && (
                <div className="text-xs font-bold text-amber-700">هذا المنتوج غير موجود في الفاتورة المسجلة، هذه كل منتجاتها.</div>
              )}
              {keyFound && !showAll && data.lines.length > 1 && (
                <button type="button" onClick={() => setShowAll(true)} className="text-sm font-bold text-orange-700 hover:underline">
                  عرض كل منتجات الفاتورة ({data.lines.length})
                </button>
              )}

              <input
                value={reason}
                onChange={e => setReason(e.target.value)}
                placeholder="سبب الإرجاع (اختياري) : منتوج تالف، خطأ في الطلب…"
                className="w-full px-3 py-2 border rounded-xl"
              />

              {total > 0 && (
                <div className="bg-orange-50 border border-orange-200 rounded-xl p-3 space-y-1 text-sm">
                  <div className="flex justify-between font-bold text-base"><span>مبلغ الإرجاع</span><span>{total.toFixed(2)} DH</span></div>
                  {props.requestOnly ? (
                    <div className="text-gray-600">طلب فقط : لا يتغير المخزون ولا الدين حتى تقبله الإدارة عند استلام السلعة.</div>
                  ) : (
                    <>
                      {debtPart > 0 && <div className="flex justify-between"><span>يخصم من دين هذه الفاتورة</span><span className="font-bold">{debtPart.toFixed(2)}</span></div>}
                      {rest > 0 && (
                        <>
                          <div className="flex justify-between"><span>الباقي للزبون</span><span className="font-bold">{rest.toFixed(2)}</span></div>
                          <div className="flex flex-wrap gap-2 pt-1">
                            {modes.map(m => (
                              <button
                                key={m}
                                type="button"
                                onClick={() => setRefundMode(m)}
                                className={`px-3 py-1.5 rounded-lg border-2 font-bold ${refundMode === m ? 'border-orange-500 bg-orange-500 text-white' : 'border-orange-200 bg-white text-orange-800'}`}
                              >
                                {REFUND_MODE_LABELS[m]}
                              </button>
                            ))}
                          </div>
                        </>
                      )}
                      <div className="text-gray-600">السلعة ترجع إلى المخزون.</div>
                    </>
                  )}
                </div>
              )}
            </>
          )}

          {error && <div className="bg-red-50 text-red-700 border border-red-200 rounded-xl px-3 py-2 text-sm font-semibold">{error}</div>}
        </div>

        <div className="border-t p-3 flex gap-2">
          <button onClick={props.onClose} className="flex-1 py-2.5 rounded-xl bg-gray-100 hover:bg-gray-200 font-bold">إلغاء</button>
          <button
            onClick={submit}
            disabled={saving || chosen.length === 0}
            className="flex-[2] py-2.5 rounded-xl bg-orange-500 hover:bg-orange-600 disabled:bg-gray-300 text-white font-bold flex items-center justify-center gap-2"
          >
            {saving && <Loader2 size={18} className="animate-spin" />}
            {props.requestOnly ? 'إرسال الطلب' : `تأكيد الإرجاع${total > 0 ? ` (${total.toFixed(2)} DH)` : ''}`}
          </button>
        </div>
      </div>
    </div>
  )
}

