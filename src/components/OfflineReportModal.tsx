import { useEffect, useState } from 'react'
import { X, RefreshCw, Cloud, CloudOff, CheckCircle2, AlertTriangle } from 'lucide-react'
import { getMirrorReport, refreshMirror, getMirrorProgress, MIRROR_EVENT, type MirrorReport } from '../lib/offline/mirror'
import { getPendingWrites, getFailedWrites } from '../lib/offline/writeQueue'
import { getOfflineSales } from '../lib/offline/salesQueue'
import { isOfflineModeOn } from '../lib/offline/mode'
import { disableOfflineMode, enableOfflineMode } from '../lib/offline/modeActions'

// Relevé de tout ce qui est gardé sur CET appareil pour le travail hors ligne
const LABELS: Record<string, string> = {
  products: 'المنتجات', product_variants: 'وحدات وأسعار المنتجات (علبة، كرتون، كيلو…)', product_categories: 'الأصناف',
  promotions: 'العروض', coupons: 'القسائم', clients: 'العملاء', orders: 'الطلبيات', order_items: 'أسطر الطلبيات',
  invoices: 'الفواتير / المبيعات', invoice_items: 'أسطر الفواتير', payments: 'الدفعات', returns: 'المرتجعات',
  return_events: 'أحداث المرتجعات', purchases: 'المشتريات', purchase_items: 'أسطر المشتريات',
  purchase_payments: 'دفعات المشتريات', suppliers: 'الموردون', supplier_payments: 'دفعات الموردين',
  warehouses: 'المخازن', warehouse_stock: 'مخزون المخازن', stock: 'المخزون', stock_movements: 'حركات المخزون',
  stock_transfers: 'تحويلات المخزون', stock_transfer_items: 'أسطر التحويلات', cash_sessions: 'جلسات الصندوق',
  expenses: 'المصاريف', employees: 'الموظفون', employee_transactions: 'معاملات الموظفين',
  seller_commission_rates: 'عمولات البائعين', company_info: 'معلومات الشركة', visits: 'الزيارات',
}

const fmt = (iso: string | null) =>
  iso ? new Date(iso).toLocaleString('fr-FR', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '—'

const mb = (n?: number) => (n ? `${(n / 1024 / 1024).toFixed(1)} Mo` : '—')

export default function OfflineReportModal({ onClose }: { onClose: () => void }) {
  const [report, setReport] = useState<MirrorReport | null>(null)
  const [pending, setPending] = useState(0)
  const [failed, setFailed] = useState(0)
  const [sales, setSales] = useState(0)
  const [storage, setStorage] = useState<{ usage?: number; quota?: number; persisted?: boolean }>({})
  const [shell, setShell] = useState<{ sw: boolean; files: number }>({ sw: false, files: 0 })
  const [running, setRunning] = useState(getMirrorProgress().running)
  const modeOn = isOfflineModeOn()

  const load = async () => {
    setReport(await getMirrorReport())
    setPending((await getPendingWrites()).length)
    setFailed((await getFailedWrites()).length)
    setSales((await getOfflineSales()).length)
    try {
      const est = await (navigator as any).storage?.estimate?.()
      const persisted = await (navigator as any).storage?.persisted?.()
      setStorage({ usage: est?.usage, quota: est?.quota, persisted })
    } catch {}
    try {
      let files = 0
      for (const k of await caches.keys()) if (k.startsWith('ba9alino-assets') || k.startsWith('ba9alino-shell')) files += (await (await caches.open(k)).keys()).length
      setShell({ sw: !!navigator.serviceWorker?.controller, files })
    } catch {}
  }

  useEffect(() => {
    load()
    const onProg = () => {
      const p = getMirrorProgress()
      setRunning(p.running)
      if (!p.running) load()
    }
    window.addEventListener(MIRROR_EVENT, onProg)
    return () => window.removeEventListener(MIRROR_EVENT, onProg)
  }, [])

  const copied = report?.tables.filter(t => t.rows !== null).length || 0
  const total = report?.tables.length || 0
  const imagesOk = report ? report.imagesReferenced === 0 || report.imagesCached >= report.imagesReferenced : false

  return (
    <div className="fixed inset-0 z-[300] bg-black/50 flex items-center justify-center p-3 print:hidden" dir="rtl" onClick={onClose}>
      <div className="bg-white rounded-2xl shadow-2xl w-full max-w-2xl max-h-[92vh] flex flex-col" onClick={e => e.stopPropagation()}>
        <div className="flex items-center justify-between px-4 py-3 border-b">
          <h2 className="font-bold text-gray-900 flex items-center gap-2">
            {modeOn ? <Cloud className="text-emerald-600" size={20} /> : <CloudOff className="text-gray-400" size={20} />}
            النسخة المحلية على هذا الجهاز
          </h2>
          <button type="button" onClick={onClose} className="p-1 rounded hover:bg-gray-100"><X size={20} /></button>
        </div>

        <div className="overflow-y-auto px-4 py-3 text-sm space-y-3">
          {!modeOn ? (
            <p className="bg-gray-50 border rounded-lg p-3">العمل بدون اتصال <b>غير مفعل</b> على هذا الجهاز: لا تُحفظ عليه أي بيانات.</p>
          ) : !report ? (
            <p className="text-gray-500">جاري القراءة…</p>
          ) : (
            <>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                <Stat ok={copied === total} label="الجداول المنسوخة" value={`${copied}/${total}`} />
                <Stat ok={imagesOk} label="صور المنتجات" value={`${report.imagesCached}/${report.imagesReferenced}`} />
                <Stat ok={pending + sales === 0} label="في انتظار الإرسال" value={`${pending + sales}`} />
                <Stat ok={failed === 0} label="رفضها الخادم" value={`${failed}`} />
              </div>
              <div className="text-xs text-gray-600 grid sm:grid-cols-2 gap-1">
                <span>آخر نسخة كاملة: <b>{fmt(report.lastFull)}</b></span>
                <span>المساحة المستعملة: <b>{mb(storage.usage)}</b> {storage.persisted ? '· تخزين محمي ✓' : '· تخزين غير محمي'}</span>
                <span>التطبيق محفوظ للعمل بدون اتصال: <b>{shell.sw ? `نعم (${shell.files} ملف)` : 'لا'}</b></span>
                {sales > 0 && <span>مبيعات الصندوق في الانتظار: <b>{sales}</b></span>}
              </div>
              <table className="w-full text-xs border rounded-lg overflow-hidden">
                <thead className="bg-gray-50 text-gray-600">
                  <tr><th className="text-right p-2">البيانات</th><th className="p-2">العدد</th><th className="p-2">آخر نسخ</th></tr>
                </thead>
                <tbody>
                  {report.tables.map(t => (
                    <tr key={t.table} className="border-t">
                      <td className="p-2">{LABELS[t.table] || t.table}</td>
                      <td className={`p-2 text-center font-bold ${t.rows === null ? 'text-red-600' : ''}`}>{t.rows === null ? 'غير منسوخ' : t.rows}</td>
                      <td className="p-2 text-center text-gray-500">{fmt(t.at)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </>
          )}
        </div>

        <div className="flex flex-wrap gap-2 px-4 py-3 border-t">
          {modeOn ? (
            <>
              <button
                type="button"
                disabled={running || navigator.onLine === false}
                onClick={() => { setRunning(true); refreshMirror(true).finally(load) }}
                className="flex-1 bg-emerald-600 text-white font-bold rounded-xl py-2 inline-flex items-center justify-center gap-2 disabled:opacity-50"
              >
                <RefreshCw size={16} className={running ? 'animate-spin' : ''} />
                {running ? 'جاري التحديث…' : 'تحديث النسخة الآن'}
              </button>
              <button
                type="button"
                onClick={async () => {
                  if (!confirm('إيقاف العمل بدون اتصال على هذا الجهاز؟\nسيتم حذف نسخة البيانات المحفوظة عليه.')) return
                  const r = await disableOfflineMode()
                  if (!r.ok) { alert(`⚠️ ${r.pending} تعديل/بيع لم يُرسل بعد إلى الخادم. اتصل بالإنترنت وانتظر الإرسال.`); return }
                  window.location.reload()
                }}
                className="bg-gray-100 text-gray-800 font-bold rounded-xl px-4 py-2"
              >
                إيقاف على هذا الجهاز
              </button>
            </>
          ) : (
            <button
              type="button"
              onClick={async () => { await enableOfflineMode(); onClose() }}
              className="flex-1 bg-emerald-600 text-white font-bold rounded-xl py-2"
            >
              تفعيل العمل بدون اتصال على هذا الجهاز
            </button>
          )}
        </div>
      </div>
    </div>
  )
}

function Stat({ ok, label, value }: { ok: boolean; label: string; value: string }) {
  return (
    <div className={`rounded-xl border p-2 text-center ${ok ? 'bg-emerald-50 border-emerald-200' : 'bg-amber-50 border-amber-200'}`}>
      <div className="flex items-center justify-center gap-1 font-bold text-base">
        {ok ? <CheckCircle2 size={16} className="text-emerald-600" /> : <AlertTriangle size={16} className="text-amber-600" />}
        {value}
      </div>
      <div className="text-[11px] text-gray-600">{label}</div>
    </div>
  )
}
