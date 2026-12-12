import { useEffect, useState } from 'react'
import { useLocation } from 'react-router-dom'
import { CloudOff, Cloud } from 'lucide-react'
import { getOfflineMode, OFFLINE_MODE_EVENT, type OfflineMode } from '../lib/offline/mode'
import { disableOfflineMode, enableOfflineMode } from '../lib/offline/modeActions'

function useOfflineMode(): OfflineMode {
  const [mode, setMode] = useState<OfflineMode>(getOfflineMode())
  useEffect(() => {
    const on = () => setMode(getOfflineMode())
    window.addEventListener(OFFLINE_MODE_EVENT, on)
    window.addEventListener('storage', on)
    return () => {
      window.removeEventListener(OFFLINE_MODE_EVENT, on)
      window.removeEventListener('storage', on)
    }
  }, [])
  return mode
}

async function askDisable() {
  if (!confirm('إيقاف العمل بدون اتصال على هذا الجهاز؟\nسيتم حذف نسخة البيانات المحفوظة على هذا الجهاز.')) return
  const r = await disableOfflineMode()
  if (!r.ok) {
    alert(`⚠️ لا يمكن الإيقاف الآن: ${r.pending} تعديل/بيع لم يُرسل بعد إلى الخادم.\nاتصل بالإنترنت وانتظر الإرسال ثم أعد المحاولة.`)
    return
  }
  alert('✅ تم إيقاف العمل بدون اتصال وحذف البيانات من هذا الجهاز.')
  window.location.reload()
}

// Question posée une fois par appareil (navigateur), après la connexion
export function OfflineModePrompt() {
  const mode = useOfflineMode()
  const location = useLocation()
  const [busy, setBusy] = useState(false)
  const loggedIn = (() => {
    try { return !!localStorage.getItem('organization_id') } catch { return false }
  })()
  const onLogin = /login/i.test(location.pathname) || location.pathname === '/'
  if (mode !== null || !loggedIn || onLogin) return null

  return (
    <div className="fixed inset-0 z-[300] bg-black/50 flex items-center justify-center p-4 print:hidden" dir="rtl">
      <div className="bg-white rounded-2xl shadow-2xl w-full max-w-md p-5">
        <div className="flex items-center gap-2 mb-3">
          <CloudOff className="text-emerald-600" size={26} />
          <h2 className="text-lg font-bold text-gray-900">العمل بدون اتصال على هذا الجهاز؟</h2>
        </div>
        <p className="text-sm text-gray-700 leading-6 mb-2">
          عند التفعيل، تُحفظ نسخة من بيانات المتجر (المنتجات والوحدات والأسعار، العملاء، الطلبات، الفواتير، الصور…)
          على هذا الجهاز، فيمكن البيع والعمل عند انقطاع الإنترنت، وتُرسل التعديلات تلقائيا عند عودة الاتصال.
        </p>
        <p className="text-sm font-bold text-amber-700 mb-4">
          فعّله فقط على الجهاز الرئيسي (حاسوب الصندوق أو هاتف المندوب). على الأجهزة الأخرى اختر «لا».
        </p>
        <div className="flex gap-2">
          <button
            type="button"
            disabled={busy}
            onClick={async () => { setBusy(true); await enableOfflineMode(); setBusy(false) }}
            className="flex-1 bg-emerald-600 hover:bg-emerald-700 text-white font-bold rounded-xl py-2.5 disabled:opacity-50"
          >
            نعم، فعّل على هذا الجهاز
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={async () => {
              setBusy(true)
              const r = await disableOfflineMode()
              setBusy(false)
              if (!r.ok) alert(`⚠️ ${r.pending} تعديل/بيع لم يُرسل بعد. اتصل بالإنترنت أولا.`)
            }}
            className="flex-1 bg-gray-100 hover:bg-gray-200 text-gray-800 font-bold rounded-xl py-2.5 disabled:opacity-50"
          >
            لا، ليس على هذا الجهاز
          </button>
        </div>
        <p className="text-xs text-gray-500 mt-3">يمكن تغيير هذا الاختيار لاحقا من زر السحابة بجانب زر الخروج.</p>
      </div>
    </div>
  )
}

// Interrupteur (à côté du bouton de sortie)
export function OfflineModeToggle({ className = '', light = false }: { className?: string; light?: boolean }) {
  const mode = useOfflineMode()
  const on = mode === 'on'
  return (
    <button
      type="button"
      title={on ? 'العمل بدون اتصال مفعل على هذا الجهاز (اضغط للإيقاف)' : 'العمل بدون اتصال غير مفعل على هذا الجهاز (اضغط للتفعيل)'}
      onClick={async () => {
        if (on) await askDisable()
        else if (confirm('تفعيل العمل بدون اتصال على هذا الجهاز؟\nستُحفظ نسخة من بيانات المتجر عليه.')) await enableOfflineMode()
      }}
      className={className || (light
        ? 'p-2 rounded-xl bg-white/20 active:bg-white/30 transition-colors'
        : 'p-1.5 hover:bg-gray-100 rounded-lg transition-colors')}
    >
      {on
        ? <Cloud size={18} className={light ? 'text-white' : 'text-emerald-600'} />
        : <CloudOff size={18} className={light ? 'text-white/70' : 'text-gray-400'} />}
    </button>
  )
}
