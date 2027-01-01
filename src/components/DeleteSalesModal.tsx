import { useEffect, useState } from 'react'
import { Trash2, X } from 'lucide-react'
import { deleteOrder, deletePurchase, deleteSale, previewOrderDeletion, previewPurchaseDeletion, previewSaleDeletion, purchaseShortages, type SaleDeletionInfo } from '../lib/deleteSale'
import { useBackHandler } from '../lib/navigation'

/** Au-delà, la sélection est sûrement une erreur (« tout cocher ») */
export const MAX_DELETE = 50

// Confirmation avant de supprimer les ventes, commandes ou achats cochés : montre chaque bon, ce
// qui sera défait et l'argent à rendre.
export default function DeleteSalesModal(props: {
  kind: 'sale' | 'order' | 'purchase'
  ids: string[]
  onClose: () => void
  /** Réellement supprimées */
  onDone: (deletedIds: string[]) => void
}) {
  const [infos, setInfos] = useState<SaleDeletionInfo[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [reason, setReason] = useState('')
  const [cancelOrder, setCancelOrder] = useState(false)
  const [progress, setProgress] = useState<number | null>(null)
  const [deleted, setDeleted] = useState<string[]>([])
  const busy = progress !== null
  const isOrder = props.kind === 'order'
  const isPurchase = props.kind === 'purchase'
  const what = isPurchase ? 'مشتريات' : isOrder ? 'طلبات' : 'مبيعات'
  const [shortages, setShortages] = useState(0)

  useEffect(() => {
    let stop = false
    ;(async () => {
      try {
        const out: SaleDeletionInfo[] = []
        for (let i = 0; i < props.ids.length; i += 8) {
          out.push(...await Promise.all(props.ids.slice(i, i + 8).map(isPurchase ? previewPurchaseDeletion : isOrder ? previewOrderDeletion : previewSaleDeletion)))
          if (stop) return
        }
        if (isPurchase) setShortages(await purchaseShortages(out))
        if (!stop) setInfos(out)
      } catch (e: any) {
        if (!stop) setError(e?.message || 'تعذر تحميل التفاصيل')
      }
    })()
    return () => { stop = true }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const close = () => {
    if (busy) return
    if (deleted.length) props.onDone(deleted)
    else props.onClose()
  }
  useBackHandler(true, close, 50)

  const left = (infos || []).filter(i => !deleted.includes(i.id))
  const sum = (f: (i: SaleDeletionInfo) => number) => left.reduce((s, i) => s + f(i), 0)
  const received = sum(i => i.received)
  const returns = sum(i => i.returns)
  const orders = left.filter(i => i.orderNumber !== null)

  const run = async () => {
    setError(null)
    const done = [...deleted]
    const failed: string[] = []
    for (let i = 0; i < left.length; i++) {
      setProgress(i + 1)
      try {
        if (isPurchase) await deletePurchase(left[i].id, { reason })
        else if (isOrder) await deleteOrder(left[i].id, { reason })
        else await deleteSale(left[i].id, { reason, cancelOrder })
        done.push(left[i].id)
      } catch (e: any) {
        console.error('delete', e)
        failed.push(`${left[i].number} : ${e?.message || 'خطأ غير معروف'}`)
      }
    }
    setProgress(null)
    if (failed.length === 0) { props.onDone(done); return }
    setDeleted(done)
    setError(`لم يتم حذف :\n${failed.join('\n')}`)
  }

  return (
    <div className="fixed inset-0 bg-black/50 z-[95] flex items-center justify-center p-2" dir="rtl" onClick={close}>
      <div className="bg-white rounded-2xl shadow-2xl w-full max-w-lg max-h-[94vh] flex flex-col" onClick={e => e.stopPropagation()}>
        <div className="flex items-center justify-between px-4 py-3 border-b bg-red-50 rounded-t-2xl">
          <h2 className="text-lg font-bold text-red-800 flex items-center gap-2">
            <Trash2 size={20} /> حذف {infos ? left.length : props.ids.length} {what}
          </h2>
          <button onClick={close} disabled={busy} className="p-1.5 rounded-lg hover:bg-red-100 disabled:opacity-40"><X size={20} /></button>
        </div>

        <div className="flex-1 overflow-y-auto p-4 space-y-3 text-sm">
          {!infos && !error && <p className="text-center text-gray-500 py-6">جاري التحميل...</p>}
          {infos && left.length > 0 && (
            <>
              <ul className="border rounded-lg divide-y max-h-56 overflow-y-auto">
                {left.map(i => (
                  <li key={i.id} className="flex items-center justify-between gap-2 px-3 py-2">
                    <span className="min-w-0">
                      <b className="block truncate">{i.client || 'عميل عام'}</b>
                      <span className="text-xs text-gray-500" dir="ltr">{i.number}</span>
                    </span>
                    <b className="whitespace-nowrap">{i.total.toFixed(2)} MAD</b>
                  </li>
                ))}
              </ul>
              <ul className="list-disc pr-5 space-y-1 text-gray-700">
                {left.some(i => i.stockBack) && <li>{isPurchase ? 'تخصم السلعة المشتراة من المخزون.' : 'ترجع السلعة المباعة إلى المخزون.'}</li>}
                {isOrder && left.some(i => i.stockBack) && <li>تلغى فاتورة البيع المرتبطة بالطلب.</li>}
                <li>{isPurchase ? 'يلغى الدين للمورد والدفعات المسجلة على الفاتورة.' : 'يلغى الدين والدفعات المسجلة.'}</li>
                {returns > 0 && <li>يلغى {returns} إرجاع مسجل.</li>}
                <li>{isOrder ? 'يبقى الطلب في السجل : الحالة « ملغي ».' : 'تبقى الفاتورة في السجل : الحالة « ملغاة ».'}</li>
              </ul>
              {left.some(i => i.stockUnknown) && (
                <p className="bg-orange-50 border border-orange-300 text-orange-900 rounded-lg p-3">
                  <b>{left.filter(i => i.stockUnknown).length} طلب قديم بدون فاتورة بيع :</b> المخزون لا يتغير. إذا رجعت السلعة، صحح المخزون يدويا.
                </p>
              )}
              {isPurchase && shortages > 0 && (
                <p className="bg-orange-50 border border-orange-300 text-orange-900 rounded-lg p-3">
                  <b>{shortages} منتج سيصبح مخزونه أقل من صفر</b> (تم بيع السلعة أو جردها من بعد). راجع المخزون بعد الحذف.
                </p>
              )}
              {received > 0.009 && (
                <p className="bg-amber-50 border border-amber-300 text-amber-900 rounded-lg p-3 font-bold">
                  {isPurchase
                    ? `تم دفع ${received.toFixed(2)} MAD للمورد : استرجع هذا المبلغ منه.`
                    : `تم تحصيل ${received.toFixed(2)} MAD : أرجع هذا المبلغ للزبون.`}
                </p>
              )}
              {orders.length > 0 && (
                <label className="flex items-start gap-2 border rounded-lg p-3 cursor-pointer">
                  <input type="checkbox" className="w-5 h-5 mt-0.5" checked={cancelOrder} disabled={busy} onChange={e => setCancelOrder(e.target.checked)} />
                  <span>
                    <b>إلغاء الطلب أيضا</b> ({orders.length})
                    <span className="block text-xs text-gray-500">بدون هذا الاختيار يرجع الطلب إلى « مؤكد » ويمكن بيعه من جديد.</span>
                  </span>
                </label>
              )}
              <input
                value={reason}
                disabled={busy}
                onChange={e => setReason(e.target.value)}
                placeholder="سبب الحذف (اختياري)"
                className="w-full border rounded-lg px-3 py-2"
              />
            </>
          )}
          {error && <p className="bg-red-50 border border-red-200 text-red-700 rounded-lg p-3 whitespace-pre-line">{error}</p>}
        </div>

        <div className="flex gap-2 p-4 border-t">
          <button
            onClick={run}
            disabled={busy || left.length === 0}
            className="flex-1 bg-red-600 hover:bg-red-700 disabled:opacity-50 text-white font-bold py-3 rounded-lg flex items-center justify-center gap-2"
          >
            <Trash2 size={18} /> {busy ? `جاري الحذف ${progress}/${left.length}...` : `حذف (${left.length})`}
          </button>
          <button onClick={close} disabled={busy} className="px-5 bg-gray-200 hover:bg-gray-300 disabled:opacity-50 font-bold rounded-lg">رجوع</button>
        </div>
      </div>
    </div>
  )
}
