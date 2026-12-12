import { useEffect, useState } from 'react'
import { Wifi, WifiOff, RefreshCw, AlertTriangle } from 'lucide-react'
import { getOfflineSales, syncOfflineSales, OFFLINE_QUEUE_EVENT, type OfflineSale } from '../lib/offline/salesQueue'

// Indicateur de la caisse : connexion, ventes en attente d'envoi, envoi manuel.
export default function OfflineStatusBadge() {
  const [online, setOnline] = useState(typeof navigator === 'undefined' ? true : navigator.onLine !== false)
  const [pending, setPending] = useState<OfflineSale[]>([])
  const [syncing, setSyncing] = useState(false)
  const [open, setOpen] = useState(false)

  const refresh = async () => setPending(await getOfflineSales())

  useEffect(() => {
    refresh()
    const up = () => setOnline(true)
    const down = () => setOnline(false)
    const changed = (e: any) => {
      if (typeof e?.detail?.syncing === 'boolean') setSyncing(e.detail.syncing)
      refresh()
    }
    window.addEventListener('online', up)
    window.addEventListener('offline', down)
    window.addEventListener(OFFLINE_QUEUE_EVENT, changed)
    return () => {
      window.removeEventListener('online', up)
      window.removeEventListener('offline', down)
      window.removeEventListener(OFFLINE_QUEUE_EVENT, changed)
    }
  }, [])

  const syncNow = async () => {
    const r = await syncOfflineSales()
    await refresh()
    if (r.offline) alert('⚠️ لا يوجد اتصال بالخادم. ستُرسل المبيعات تلقائيا عند عودة الاتصال.')
    else if (r.failed > 0) alert(`⚠️ تم إرسال ${r.sent} بيع، وتعذر إرسال ${r.failed}. انظر التفاصيل.`)
    else if (r.sent > 0) alert(`✅ تم إرسال ${r.sent} بيع إلى الخادم`)
  }

  const withErrors = pending.filter(s => s.last_error)
  const total = pending.reduce((s, x) => s + (Number(x.total) || 0), 0)

  if (online && pending.length === 0) {
    return (
      <span className="inline-flex items-center gap-1 text-xs font-bold text-green-700 bg-green-50 border border-green-200 rounded-full px-2 py-1" title="متصل">
        <Wifi size={14} /> متصل
      </span>
    )
  }

  return (
    <span className="relative inline-flex">
      <button
        type="button"
        onClick={() => setOpen(o => !o)}
        className={`inline-flex items-center gap-1 text-xs font-bold rounded-full px-2 py-1 border ${
          online ? 'text-amber-800 bg-amber-50 border-amber-300' : 'text-red-700 bg-red-50 border-red-300'
        }`}
      >
        {online ? <Wifi size={14} /> : <WifiOff size={14} />}
        {online ? 'متصل' : 'بدون اتصال'}
        {pending.length > 0 && <span>· {pending.length} في الانتظار</span>}
        {withErrors.length > 0 && <AlertTriangle size={14} className="text-red-600" />}
        {syncing && <RefreshCw size={14} className="animate-spin" />}
      </button>
      {open && (
        <div className="absolute top-full mt-1 left-0 z-50 w-80 bg-white rounded-xl shadow-2xl border p-3 text-sm" dir="rtl">
          <p className="font-bold mb-1">{online ? 'الاتصال متوفر' : 'العمل بدون اتصال'}</p>
          <p className="text-gray-600 text-xs mb-2">
            {pending.length > 0
              ? `${pending.length} بيع (${total.toFixed(2)} MAD) محفوظ على هذا الجهاز، سيُرسل تلقائيا عند عودة الاتصال.`
              : 'لا توجد مبيعات في الانتظار.'}
          </p>
          {pending.length > 0 && (
            <div className="max-h-40 overflow-y-auto border rounded-lg mb-2">
              {pending.map(s => (
                <div key={s.id} className="flex justify-between gap-2 px-2 py-1 border-b last:border-b-0 text-xs">
                  <span className="truncate">{s.invoice.invoice_number}</span>
                  <span className="font-bold whitespace-nowrap">{Number(s.total).toFixed(2)}</span>
                  {s.last_error && <span className="text-red-600 truncate" title={s.last_error}>⚠ {s.last_error}</span>}
                </div>
              ))}
            </div>
          )}
          {pending.length > 0 && (
            <button
              type="button"
              onClick={syncNow}
              disabled={syncing}
              className="w-full bg-green-600 text-white rounded-lg py-1.5 font-bold hover:bg-green-700 disabled:opacity-50"
            >
              {syncing ? 'جاري الإرسال...' : 'إرسال الآن'}
            </button>
          )}
        </div>
      )}
    </span>
  )
}
