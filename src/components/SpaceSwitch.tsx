import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { useNavigate } from 'react-router-dom'
import { ArrowLeftRight, ShieldCheck, X } from 'lucide-react'
import { supabase } from '../lib/supabase'
import { useAuthStore } from '../store/auth'
import { getAdminSwitch, PROFILE_HOME, setActiveProfile, setAdminSwitch } from '../lib/activeProfile'
import { useBackHandler } from '../lib/navigation'
import { clearPageStates } from '../lib/pageState'

// Passage admin ↔ commercial sans déconnexion. Réservé au compte admin : le
// rôle vient de la connexion, pas de l'appareil.
export const useIsAdminAccount = () =>
  useAuthStore(s => String((s.user as any)?.user_metadata?.role || '').toLowerCase() === 'admin')

/** Admin entré lui-même dans l'espace commercial depuis cet appareil. */
export const useAdminInCommercial = () => {
  const isAdmin = useIsAdminAccount()
  const userId = useAuthStore(s => String((s.user as any)?.id || ''))
  return isAdmin && !!userId && getAdminSwitch() === userId
}

/** Côté admin : choisir le commercial dont on ouvre l'espace. `labeled` : avec le mot « التجاري » (caisse). */
export function OpenCommercialSpace({ labeled = false }: { labeled?: boolean }) {
  const isAdmin = useIsAdminAccount()
  const [open, setOpen] = useState(false)
  if (!isAdmin) return null
  return (
    <>
      <button type="button" onClick={() => setOpen(true)} title="الدخول إلى فضاء التجاري" className={labeled
        ? 'flex items-center gap-1 whitespace-nowrap rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold px-2.5 py-1.5 transition-colors'
        : 'p-1.5 hover:bg-gray-100 rounded-lg transition-colors text-emerald-600'}>
        <ArrowLeftRight size={labeled ? 14 : 18} />
        {labeled && <span>التجاري</span>}
      </button>
      {open && <CommercialPicker onClose={() => setOpen(false)} />}
    </>
  )
}

function CommercialPicker({ onClose }: { onClose: () => void }) {
  const navigate = useNavigate()
  const [list, setList] = useState<{ id: string; name: string }[] | null>(null)
  const [error, setError] = useState('')
  useBackHandler(true, onClose, 10)

  useEffect(() => {
    let cancelled = false
    supabase.from('employees').select('id, name').eq('role', 'commercial').eq('status', 'active').order('name')
      .then(({ data, error }) => {
        if (cancelled) return
        if (error) setError(error.message)
        else setList(data || [])
      })
    return () => { cancelled = true }
  }, [])

  const enter = (c: { id: string; name: string }) => {
    clearPageStates()
    localStorage.setItem('commercial_id', c.id)
    localStorage.setItem('commercial_name', c.name)
    localStorage.setItem('commercial_role', 'commercial')
    setAdminSwitch(String((useAuthStore.getState().user as any)?.id || '') || null)
    setActiveProfile('commercial')
    navigate(PROFILE_HOME.commercial)
  }

  return createPortal(
    <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-[90] p-4" dir="rtl">
      <div className="bg-white rounded-xl p-5 w-full max-w-sm max-h-[90vh] overflow-y-auto">
        <div className="flex items-start justify-between gap-2 mb-3">
          <div>
            <h2 className="text-lg font-bold">فضاء التجاري</h2>
            <p className="text-sm text-gray-600">اختر التجاري. ما تسجله هناك يحسب باسمه.</p>
          </div>
          <button type="button" onClick={onClose} aria-label="إغلاق" className="p-2 text-gray-500 hover:bg-gray-100 rounded-lg"><X size={20} /></button>
        </div>
        {error ? <p className="text-red-600 text-sm py-4 text-center">{error}</p>
          : !list ? <p className="text-gray-500 text-sm py-4 text-center">جاري التحميل...</p>
          : list.length === 0 ? <p className="text-gray-500 text-sm py-4 text-center">لا يوجد تجاري نشط</p>
          : (
            <div className="space-y-2">
              {list.map(c => (
                <button key={c.id} type="button" onClick={() => enter(c)} className="w-full text-right border border-gray-200 hover:border-emerald-600 hover:bg-emerald-50 rounded-lg px-4 py-3 font-bold text-gray-800">
                  {c.name}
                </button>
              ))}
            </div>
          )}
      </div>
    </div>,
    document.body,
  )
}

/** Côté commercial : retour à l'admin. Invisible pour un vrai commercial. */
export function BackToAdmin() {
  const isAdmin = useAdminInCommercial()
  const navigate = useNavigate()
  if (!isAdmin) return null
  return (
    <button
      type="button"
      onClick={() => {
        clearPageStates()
        setAdminSwitch(null)
        setActiveProfile('admin')
        navigate('/')
      }}
      className="flex items-center gap-1.5 px-3 py-2 rounded-xl bg-white text-emerald-700 text-sm font-bold active:bg-emerald-50"
    >
      <ShieldCheck size={16} /> الإدارة
    </button>
  )
}
