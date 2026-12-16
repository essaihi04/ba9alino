import { useState } from 'react'
import { createPortal } from 'react-dom'
import { Download, MonitorDown, X } from 'lucide-react'

// Installateur Windows SANS clé du coffre : il peut être donné à tous les clients
const INSTALLER_URL = '/telecharger/Ba9alino-Setup.exe'

// Seulement dans un navigateur sur Windows (pas dans l'application déjà installée,
// ni sur téléphone)
const canInstall = () =>
  typeof navigator !== 'undefined' && /Windows NT/i.test(navigator.userAgent) && !/Electron/i.test(navigator.userAgent)

export default function DesktopInstallButton() {
  const [open, setOpen] = useState(false)
  if (!canInstall()) return null

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        title="تثبيت Ba9alino على هذا الحاسوب"
        className="p-1.5 sm:px-3 rounded-lg transition-colors bg-blue-50 hover:bg-blue-100 text-blue-700 font-bold text-sm inline-flex items-center gap-1.5"
      >
        <MonitorDown size={18} />
        <span className="hidden sm:inline">تثبيت على الحاسوب</span>
      </button>

      {open && createPortal(
        <div className="fixed inset-0 z-[300] bg-black/50 flex items-center justify-center p-3" dir="rtl" onClick={() => setOpen(false)}>
          <div role="dialog" aria-modal="true" aria-label="تثبيت Ba9alino على الحاسوب" className="bg-white rounded-2xl shadow-2xl w-full max-w-md p-5" onClick={e => e.stopPropagation()}>
            <div className="flex items-center justify-between mb-3">
              <h2 className="font-bold text-gray-900 text-lg">تثبيت Ba9alino على الحاسوب</h2>
              <button type="button" aria-label="إغلاق" onClick={() => setOpen(false)} className="p-1 rounded hover:bg-gray-100"><X size={20} /></button>
            </div>
            <ol className="list-decimal pr-5 space-y-2 text-sm text-gray-700 mb-4">
              <li>اضغط على «تحميل البرنامج» وانتظر نهاية التحميل (حوالي 70 ميغا).</li>
              <li>افتح الملف <b dir="ltr">Ba9alino-Setup.exe</b> واتبع الخطوات.</li>
              <li>إذا ظهرت رسالة من Windows، تأكد أن الملف محمل من هذا الموقع، ثم اضغط «معلومات إضافية» و«تشغيل على أي حال».</li>
              <li>افتح البرنامج وادخل بنفس الاسم وكلمة المرور.</li>
            </ol>
            <a
              href={INSTALLER_URL}
              download="Ba9alino-Setup.exe"
              className="w-full bg-blue-600 hover:bg-blue-700 text-white font-bold rounded-xl py-2.5 inline-flex items-center justify-center gap-2"
            >
              <Download size={18} /> تحميل البرنامج
            </a>
            <p className="text-xs text-gray-500 mt-3 text-center">لأجهزة Windows ‏10 أو أحدث (64 بت)</p>
          </div>
        </div>,
        document.body
      )}
    </>
  )
}
