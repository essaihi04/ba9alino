import { useEffect, useState } from 'react'
import { WifiOff, RefreshCw, AlertTriangle, UploadCloud } from 'lucide-react'
import { OFFLINE_SERVED_EVENT } from '../lib/offline/offlineFetch'
import {
  WRITE_QUEUE_EVENT,
  getPendingWrites,
  getFailedWrites,
  isWriteSyncRunning,
  syncWriteQueue,
  retryFailedWrites,
  dismissFailedWrites,
  type QueuedWrite,
} from '../lib/offline/writeQueue'
import { getMirrorMeta, MIRROR_EVENT } from '../lib/offline/mirror'

// Bandeau global du mode hors ligne : connexion, modifications gardées sur
// l'appareil en attente d'envoi, modifications refusées par le serveur.
export default function OfflineBanner() {
  const [offline, setOffline] = useState(typeof navigator !== 'undefined' && navigator.onLine === false)
  const [servedFromCopy, setServedFromCopy] = useState<string | null>(null)
  const [pending, setPending] = useState<QueuedWrite[]>([])
  const [failed, setFailed] = useState<QueuedWrite[]>([])
  const [syncing, setSyncing] = useState(false)
  const [open, setOpen] = useState(false)
  const [copyAt, setCopyAt] = useState<string | null>(null)

  const refresh = async () => {
    setPending(await getPendingWrites())
    setFailed(await getFailedWrites())
    setSyncing(isWriteSyncRunning())
    try {
      const meta = await getMirrorMeta()
      const times = Object.values(meta.tables || {}).map(t => Date.parse(t)).filter(Boolean)
      setCopyAt(times.length ? new Date(Math.min(...times)).toISOString() : null)
    } catch {}
  }

  useEffect(() => {
    refresh()
    const up = () => { setOffline(false); setServedFromCopy(null) }
    const down = () => setOffline(true)
    const served = (e: any) => setServedFromCopy(e?.detail?.cachedAt || new Date().toISOString())
    window.addEventListener('online', up)
    window.addEventListener('offline', down)
    window.addEventListener(OFFLINE_SERVED_EVENT, served)
    window.addEventListener(WRITE_QUEUE_EVENT, refresh)
    window.addEventListener(MIRROR_EVENT, refresh)
    return () => {
      window.removeEventListener(MIRROR_EVENT, refresh)
      window.removeEventListener('online', up)
      window.removeEventListener('offline', down)
      window.removeEventListener(OFFLINE_SERVED_EVENT, served)
      window.removeEventListener(WRITE_QUEUE_EVENT, refresh)
    }
  }, [])

  if (!offline && !servedFromCopy && pending.length === 0 && failed.length === 0) return null

  const tone = failed.length > 0 || offline || servedFromCopy ? 'bg-red-600' : 'bg-amber-600'
  const label = offline ? 'بدون اتصال' : servedFromCopy && pending.length === 0 ? 'الخادم غير متاح' : syncing ? 'جاري الإرسال' : 'متصل'

  return (
    <div dir="rtl" className={`fixed top-0 inset-x-0 z-[200] text-white text-xs sm:text-sm shadow-lg print:hidden ${tone}`}>
      <div className="flex flex-wrap items-center justify-center gap-x-3 gap-y-1 px-3 py-1.5 font-bold">
        {offline ? <WifiOff size={16} /> : syncing ? <RefreshCw size={16} className="animate-spin" /> : <UploadCloud size={16} />}
        <span>{label}</span>
        {(offline || servedFromCopy) && (
          <span className="font-normal">
            العمل على هذا الجهاز: التعديلات تُحفظ هنا وتُرسل تلقائيا عند عودة الاتصال.
            {copyAt
              ? ` النسخة المحلية: ${new Date(copyAt).toLocaleString('fr-FR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })}`
              : ' (النسخة المحلية الكاملة غير جاهزة بعد)'}
          </span>
        )}
        {pending.length > 0 && (
          <button type="button" onClick={() => setOpen(o => !o)} className="bg-white/20 rounded px-2 py-0.5 underline">
            {pending.length} تعديل في الانتظار
          </button>
        )}
        {failed.length > 0 && (
          <button type="button" onClick={() => setOpen(o => !o)} className="bg-white text-red-700 rounded px-2 py-0.5 inline-flex items-center gap-1">
            <AlertTriangle size={14} /> {failed.length} تعديل رفضه الخادم
          </button>
        )}
        {!offline && pending.length > 0 && !syncing && (
          <button type="button" onClick={() => syncWriteQueue().then(refresh)} className="bg-white text-amber-700 rounded px-2 py-0.5">إرسال الآن</button>
        )}
        {!offline && servedFromCopy && pending.length === 0 && failed.length === 0 && (
          <button type="button" onClick={() => setServedFromCopy(null)} className="underline font-normal">إخفاء</button>
        )}
      </div>
      {open && (pending.length > 0 || failed.length > 0) && (
        <div className="bg-white text-gray-800 max-h-64 overflow-y-auto px-3 py-2 text-xs">
          {failed.length > 0 && (
            <div className="mb-2">
              <p className="font-bold text-red-700 mb-1">تعديلات رفضها الخادم (لم تُحفظ):</p>
              {failed.map(w => (
                <div key={w.qid} className="border-b py-1 flex flex-wrap gap-2">
                  <span className="font-bold">{describe(w)}</span>
                  <span className="text-gray-500">{new Date(w.created_at).toLocaleString('fr-FR')}</span>
                  <span className="text-red-600 break-all">{w.error}</span>
                </div>
              ))}
              <div className="flex gap-2 mt-1">
                <button type="button" onClick={() => retryFailedWrites().then(refresh)} className="bg-red-600 text-white rounded px-2 py-1">إعادة المحاولة</button>
                <button type="button" onClick={() => { if (confirm('حذف هذه التعديلات المرفوضة نهائيا؟')) dismissFailedWrites().then(refresh) }} className="border rounded px-2 py-1">تجاهل</button>
              </div>
            </div>
          )}
          {pending.length > 0 && (
            <div>
              <p className="font-bold mb-1">في الانتظار (بالترتيب):</p>
              {pending.slice(0, 100).map(w => (
                <div key={w.qid} className="border-b py-0.5 flex gap-2">
                  <span>{describe(w)}</span>
                  <span className="text-gray-500">{new Date(w.created_at).toLocaleTimeString('fr-FR')}</span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  )
}

const TABLE_AR: Record<string, string> = {
  invoices: 'فاتورة', payments: 'دفعة', orders: 'طلبية', clients: 'عميل', products: 'منتج',
  product_variants: 'وحدة منتج', purchases: 'شراء', purchase_payments: 'دفعة شراء', suppliers: 'مورد',
  expenses: 'مصروف', stock: 'مخزون', stock_movements: 'حركة مخزون', cash_sessions: 'جلسة صندوق',
  employees: 'موظف', visits: 'زيارة', supplier_payments: 'دفعة مورد', credit_notes: 'إشعار دائن',
}

function describe(w: QueuedWrite) {
  if (w.rpc) return `مخزون (${w.table})`
  const what = TABLE_AR[w.table] || w.table
  const verb = w.method === 'POST' || w.method === 'PUT' ? 'إضافة' : w.method === 'PATCH' ? 'تعديل' : 'حذف'
  return `${verb} ${what}`
}
