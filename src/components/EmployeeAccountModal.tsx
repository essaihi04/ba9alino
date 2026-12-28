import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { Copy, KeyRound, MessageCircle, RefreshCw, X } from 'lucide-react'
import { useBackHandler } from '../lib/navigation'
import { whatsappPhone } from '../lib/clientLink'
import {
  accountErrorText, accountMessage, accountRoleFor, accountWhatsAppUrl, createEmployeeAccount,
  findEmployeeAccount, loginFromPhone, newPassword, passwordFromName, resetEmployeePassword, type AccountInfo, type EmployeeAccount,
} from '../lib/employeeAccount'
import SubmitButton from './SubmitButton'

// Compte de connexion d'un employé : le créer, refaire son mot de passe, l'envoyer
// par WhatsApp. `created` : compte qui vient d'être créé avec la fiche.
export default function EmployeeAccountModal({ employee, created, existing, onClose }: {
  employee: { id: string; name: string; phone: string; role: string }
  created?: AccountInfo | null
  /** Compte choisi dans la page des comptes ; sinon celui de l'employé est cherché. */
  existing?: EmployeeAccount
  onClose: () => void
}) {
  const [info, setInfo] = useState<AccountInfo | null>(created || null)
  const [account, setAccount] = useState<EmployeeAccount | null | undefined>(existing)
  const [loadError, setLoadError] = useState('')
  const [login, setLogin] = useState(() => loginFromPhone(employee.phone))
  const [password, setPassword] = useState(() => passwordFromName(employee.name))
  const [busy, setBusy] = useState(false)
  const role = accountRoleFor(employee.role)
  const hasPhone = !!whatsappPhone(employee.phone)
  useBackHandler(true, () => { if (!busy) onClose() }, 10)

  useEffect(() => {
    if (created || existing) return
    let cancelled = false
    findEmployeeAccount(employee.id)
      .then(a => { if (!cancelled) setAccount(a) })
      .catch(e => { if (!cancelled) setLoadError(accountErrorText(e)) })
    return () => { cancelled = true }
  }, [created, existing, employee.id])

  const run = async (fn: () => Promise<AccountInfo>) => {
    if (busy) return
    setBusy(true)
    try { setInfo(await fn()) } catch (e) {
      console.error('Employee account failed:', e)
      alert(`❌ ${accountErrorText(e)}`)
      findEmployeeAccount(employee.id).then(setAccount).catch(() => {})
    } finally { setBusy(false) }
  }

  const create = () => {
    if (!role) return
    if (!login.trim() || password.trim().length < 6) { alert('أدخل اسم الدخول وكلمة مرور من 6 أحرف على الأقل'); return }
    run(() => createEmployeeAccount(employee.id, role, login, password.trim()))
  }

  const reset = () => {
    if (!account) return
    if (password.trim().length < 6) { alert('أدخل كلمة مرور من 6 أحرف على الأقل'); return }
    if (!confirm(`تغيير كلمة مرور ${employee.name}؟\nكلمة المرور القديمة لن تعمل بعد الآن.`)) return
    // Si la recréation échoue, le formulaire propose le même identifiant
    setLogin(account.name)
    run(() => resetEmployeePassword(employee.id, account, password.trim()))
  }

  const copy = async () => {
    if (!info) return
    const text = accountMessage(employee.name, info)
    try { await navigator.clipboard.writeText(text); alert('✅ تم النسخ') } catch { prompt('انسخ:', text) }
  }

  const input = 'mt-1 w-full px-3 py-2 border border-gray-300 rounded-lg font-normal text-left focus:border-green-500 focus:outline-none'
  const passwordField = (label: string) => (
    <label className="block text-sm font-bold text-gray-700">
      {label}
      <span className="flex gap-2">
        <input type="text" dir="ltr" autoComplete="off" value={password} onChange={(e) => setPassword(e.target.value)} className={input} />
        <button type="button" onClick={() => setPassword(newPassword())} title="كلمة أخرى" className="mt-1 px-3 border rounded-lg text-gray-600 hover:bg-gray-50"><RefreshCw size={16} /></button>
      </span>
    </label>
  )
  const phoneWarning = !hasPhone && <p className="text-xs text-amber-700 bg-amber-50 rounded-lg p-2">رقم الهاتف غير صالح لواتساب: ستختار المستلم بنفسك.</p>

  return createPortal(
    <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50 p-4" dir="rtl">
      <div className="bg-white rounded-xl p-5 w-full max-w-sm max-h-[90vh] overflow-y-auto space-y-3">
        <div className="flex items-start justify-between gap-2">
          <div>
            <h2 className="text-lg font-bold flex items-center gap-2"><KeyRound size={18} /> حساب الدخول</h2>
            <p className="text-sm text-gray-600">{employee.name} · <span dir="ltr">{employee.phone}</span></p>
          </div>
          <button type="button" onClick={onClose} disabled={busy} aria-label="إغلاق" className="p-2 text-gray-500 hover:bg-gray-100 rounded-lg"><X size={20} /></button>
        </div>

        {info ? (
          <>
            <div className="bg-gray-50 border rounded-lg p-3 space-y-2 text-sm">
              <p className="flex justify-between gap-2"><span className="text-gray-600">الاسم</span><b dir="ltr" className="select-all">{info.login}</b></p>
              <p className="flex justify-between gap-2"><span className="text-gray-600">كلمة المرور</span><b dir="ltr" className="select-all">{info.password}</b></p>
            </div>
            <p className="text-xs text-gray-600">أرسلها الآن: لن تظهر كلمة المرور مرة أخرى بعد إغلاق هذه النافذة.</p>
            {phoneWarning}
            <a
              href={accountWhatsAppUrl(employee.phone, employee.name, info)}
              target="_blank"
              rel="noopener noreferrer"
              className="w-full flex items-center justify-center gap-2 bg-green-600 hover:bg-green-700 text-white rounded-lg py-3 font-bold"
            >
              <MessageCircle size={18} /> إرسال عبر واتساب
            </a>
            <button type="button" onClick={copy} className="w-full flex items-center justify-center gap-2 bg-gray-100 hover:bg-gray-200 text-gray-800 rounded-lg py-2 font-bold">
              <Copy size={16} /> نسخ
            </button>
          </>
        ) : loadError ? (
          <p className="text-red-600 text-sm py-4 text-center">{loadError}</p>
        ) : account === undefined ? (
          <p className="text-gray-500 text-sm py-4 text-center">جاري التحميل...</p>
        ) : account ? (
          <>
            <div className="bg-gray-50 border rounded-lg p-3 text-sm flex justify-between gap-2"><span className="text-gray-600">الاسم</span><b dir="ltr">{account.name}</b></div>
            {phoneWarning}
            <a
              href={accountWhatsAppUrl(employee.phone, employee.name, { login: account.name, password: null })}
              target="_blank"
              rel="noopener noreferrer"
              className="w-full flex items-center justify-center gap-2 border border-green-600 text-green-700 hover:bg-green-50 rounded-lg py-2.5 font-bold"
            >
              <MessageCircle size={18} /> إعادة إرسال الاسم والرابط
            </a>
            <div className="border-t pt-3 space-y-3">
              <p className="text-xs text-gray-600">كلمة المرور الحالية مشفرة ولا يمكن عرضها. إذا نسيها الموظف، غيرها ثم أرسلها له.</p>
              {passwordField('كلمة المرور الجديدة')}
              <SubmitButton type="button" loading={busy} onClick={reset} className="w-full bg-purple-600 hover:bg-purple-700 text-white rounded-lg py-3 font-bold">
                تغيير كلمة المرور
              </SubmitButton>
            </div>
          </>
        ) : !role ? (
          <p className="text-sm text-gray-700 py-2">حساب المسؤول له كل الصلاحيات، لذلك لا ينشأ من هنا. استعمل صفحة الحسابات.</p>
        ) : (
          <>
            <label className="block text-sm font-bold text-gray-700">
              اسم الدخول
              <input type="text" dir="ltr" autoComplete="off" value={login} onChange={(e) => setLogin(e.target.value)} className={input} />
            </label>
            {passwordField('كلمة المرور')}
            <SubmitButton type="button" loading={busy} onClick={create} className="w-full bg-purple-600 hover:bg-purple-700 text-white rounded-lg py-3 font-bold">
              إنشاء الحساب
            </SubmitButton>
          </>
        )}
      </div>
    </div>,
    document.body,
  )
}
