import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { clearPageStates } from '../lib/pageState'
import { LogIn } from 'lucide-react'
import { useAuthStore } from '../store/auth'
import { useSuperAdminStore } from '../store/superAdmin'
import { setCurrentOrg, clearCurrentOrg } from '../lib/withOrg'
import { setActiveProfile, setAdminSwitch, getActiveProfile, routeProfile, profileForRole, PROFILE_HOME } from '../lib/activeProfile'
import { isOfflineModeOn } from '../lib/offline/mode'
import { supabase } from '../lib/supabase'

// Résultat normalisé d'un login, quel que soit le chemin (auth service ou RPC).
interface LoginRow {
  id: string
  role: string
  name: string
  orgId?: string
}

export default function LoginPage() {
  const [name, setName] = useState('')
  const [password, setPassword] = useState('')
  const [error, setError] = useState('')
  const navigate = useNavigate()

  // Sans connexion, sur l'appareil où le mode hors ligne est activé, la
  // connexion au serveur est impossible : on reprend le compte déjà ouvert
  // (l'application de bureau s'ouvre toujours sur cette page).
  useEffect(() => {
    try {
      if (!isOfflineModeOn() || navigator.onLine !== false) return
      const profile = getActiveProfile()
      if (!profile || profile === 'superadmin' || !localStorage.getItem('organization_id')) return
      const saved = localStorage.getItem('last_route') || ''
      const savedPath = saved.split('?')[0]
      navigate(saved && routeProfile(savedPath) === profile ? saved : PROFILE_HOME[profile], { replace: true })
    } catch {}
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Routage commun après authentification réussie (tous chemins confondus) :
  // état auth + contexte organisation + profil actif + redirection par rôle.
  const finalizeLogin = async (row: LoginRow, normalizedName: string) => {
    // Nouvelle connexion : pas de filtres / positions hérités d'un autre compte
    clearPageStates()
    setAdminSwitch(null)
    const role = profileForRole(row.role)
    const displayName = String(row.name || normalizedName)
    const id = String(row.id || '')

    console.log('Login result:', { role, displayName, id, orgId: row.orgId })

    const loggedUser = { id, email: `${displayName}@local`, user_metadata: { role, name: displayName } }
    useAuthStore.setState({ user: loggedUser, loading: false })
    // Dernier utilisateur : repris sans connexion sur l'appareil en mode hors ligne
    try { localStorage.setItem('ba9alino_last_user', JSON.stringify(loggedUser)) } catch {}

    // Contexte organisation (multi-tenant) : JWT si dispo, sinon RPC de résolution.
    try {
      const { data: orgRow } = await supabase
        .rpc('resolve_organization_for_user', { p_username: normalizedName })
      const r0 = Array.isArray(orgRow) ? orgRow[0] : orgRow
      if (r0?.organization_id) {
        setCurrentOrg({
          id: String(r0.organization_id),
          name: String(r0.organization_name || ''),
          role: String(r0.role || role),
        })
      } else if (row.orgId) {
        setCurrentOrg({ id: row.orgId, name: '', role })
      }
    } catch (_) {
      if (row.orgId) setCurrentOrg({ id: row.orgId, name: '', role })
    }

    if (role === 'commercial') {
      // Identifiant = numéro de téléphone : afficher quand même le nom de la fiche
      let commercialName = displayName
      if (/^[\d+ ]+$/.test(displayName)) {
        try {
          const { data } = await supabase.from('employees').select('name').eq('id', id).maybeSingle()
          if (data?.name) commercialName = data.name
        } catch (_) {}
      }
      localStorage.setItem('commercial_id', id)
      localStorage.setItem('commercial_name', commercialName)
      localStorage.setItem('commercial_role', 'commercial')
      setActiveProfile('commercial')
      navigate('/commercial/dashboard', { replace: true })
      return
    }

    if (role === 'employee') {
      // Récupérer le vrai employee_id depuis la table employees (téléphone puis nom)
      try {
        let empData: any = null
        if (displayName.match(/^\d+$/)) {
          const r = await supabase.from('employees').select('id, name, phone').eq('phone', displayName).eq('status', 'active').maybeSingle()
          empData = r.data
        }
        if (!empData) {
          const r = await supabase.from('employees').select('id, name, phone').eq('name', displayName).eq('status', 'active').maybeSingle()
          empData = r.data
        }
        if (!empData && id) {
          // Identifiant différent du nom et du téléphone de la fiche
          const r = await supabase.from('employees').select('id, name, phone').eq('id', id).maybeSingle()
          empData = r.data
        }
        localStorage.setItem('employee_id', empData?.id || id)
        localStorage.setItem('employee_name', empData?.name || displayName)
        localStorage.setItem('employee_role', 'employee')
        localStorage.setItem('employee_phone', empData?.phone || displayName)
      } catch (_) {
        localStorage.setItem('employee_id', id)
        localStorage.setItem('employee_name', displayName)
        localStorage.setItem('employee_role', 'employee')
        localStorage.setItem('employee_phone', displayName)
      }
      setActiveProfile('employee')
      navigate('/employee/dashboard', { replace: true })
      return
    }

    setActiveProfile('admin')
    navigate('/pos', { replace: true })
  }

  const handleVirtualLogin = async (e: React.FormEvent) => {
    e.preventDefault()
    setError('')

    const normalizedName = String(name || '').trim().toLowerCase()
    const normalizedPassword = String(password || '')

    if (!normalizedName || !normalizedPassword) {
      setError('يرجى إدخال الاسم وكلمة المرور')
      return
    }

    // 0) SuperAdmin via RPC superadmin_login
    try {
      const ok = await useSuperAdminStore.getState().login(normalizedName, normalizedPassword)
      if (ok) {
        clearCurrentOrg()
        setActiveProfile('superadmin')
        navigate('/superadmin', { replace: true })
        return
      }
    } catch (_) {}

    try {
      // 1) Service d'auth (JWT avec organization_id → RLS). Ne couvre que les
      //    comptes migrés côté auth ; les comptes créés dans la page des comptes
      //    (user_accounts) passent par les fallbacks RPC ci-dessous.
      try {
        const { data: signInData, error: signInErr } = await supabase.auth.signInWithPassword({
          email: `${normalizedName}@local`,
          password: normalizedPassword,
        })
        if (!signInErr && signInData?.user) {
          const user = signInData.user
          const meta = user.user_metadata || {}
          const role = String(meta.role || '').toLowerCase()
          const employeeId = String(meta.employee_id || user.id || '')
          await finalizeLogin(
            {
              id: role === 'admin' ? String(user.id || '') : employeeId,
              role,
              name: String(meta.name || normalizedName),
              orgId: String(meta.organization_id || '') || undefined,
            },
            normalizedName
          )
          return
        }
        if (signInErr) console.warn('auth service signIn failed, trying RPC fallbacks:', signInErr.message)
      } catch (authErr) {
        console.warn('auth service unavailable, trying RPC fallbacks:', authErr)
      }

      let row: LoginRow | null = null

      // 2) Compte virtuel (virtual_accounts) via RPC virtual_login
      try {
        const { data, error: rpcError } = await supabase.rpc('virtual_login', {
          p_name: normalizedName,
          p_password: normalizedPassword,
        })
        if (!rpcError) {
          const r = Array.isArray(data) ? data[0] : null
          if (r) row = { id: String(r.id || ''), role: String(r.role || ''), name: String(r.name || normalizedName) }
        }
      } catch (_) {
        // virtual_login indisponible : passer au fallback suivant
      }

      // 3) Comptes créés dans la page des comptes : user_accounts (username → email réel)
      if (!row) {
        const { data: ua } = await supabase
          .from('user_accounts')
          .select('id, email, role, employee_id, full_name, username, is_active')
          .ilike('username', normalizedName)
          .limit(1)
          .maybeSingle()

        if (ua && ua.email && ua.is_active !== false) {
          const { data: signInData, error: signInErr } = await supabase.auth.signInWithPassword({
            email: ua.email,
            password: normalizedPassword,
          })
          if (!signInErr && signInData?.user) {
            const linkedId = ua.role === 'commercial' && ua.employee_id ? String(ua.employee_id) : String(ua.id || signInData.user.id)
            row = { id: linkedId, role: String(ua.role || ''), name: String(ua.full_name || ua.username || normalizedName) }
          } else if (signInErr) {
            console.warn('signInWithPassword(email) failed, trying user_accounts_login RPC:', signInErr.message)
          }
        }
      }

      // 4) Fallback ultime : RPC user_accounts_login (vérifie le hash bcrypt
      //    directement, contourne GoTrue qui refuse parfois les comptes SQL).
      if (!row) {
        try {
          const { data: rpcRows, error: rpcErr } = await supabase.rpc('user_accounts_login', {
            p_name: normalizedName,
            p_password: normalizedPassword,
          })
          if (!rpcErr) {
            const ua = Array.isArray(rpcRows) ? rpcRows[0] : null
            if (ua) {
              const linkedId = ua.role === 'commercial' && ua.employee_id ? String(ua.employee_id) : String(ua.id)
              row = { id: linkedId, role: String(ua.role || ''), name: String(ua.name || normalizedName) }
            }
          } else {
            console.warn('user_accounts_login RPC error:', rpcErr.message)
          }
        } catch (e) {
          console.warn('user_accounts_login RPC unavailable:', e)
        }
      }

      if (!row) {
        setError('الاسم أو كلمة المرور غير صحيحة')
        return
      }

      await finalizeLogin(row, normalizedName)
    } catch (err: any) {
      setError(err?.message || 'فشل تسجيل الدخول')
    }
  }

  return (
    <div className="min-h-screen bg-gradient-to-br from-indigo-600 via-purple-600 to-pink-500 flex items-center justify-center p-4" dir="rtl">
      <div className="w-full max-w-2xl">
        {/* Role Selection Card */}
        <div className="bg-white rounded-2xl shadow-2xl p-8 mb-6">
          {/* Logo */}
          <div className="text-center mb-8">
            <div className="inline-flex items-center justify-center w-20 h-20 bg-gradient-to-br from-indigo-600 to-purple-600 rounded-full mb-4">
              <LogIn className="text-white" size={40} />
            </div>
            <h1 className="text-4xl font-bold text-gray-800 mb-2">Ba9alino</h1>
            <p className="text-gray-500">تسجيل الدخول (اسم + كلمة المرور)</p>
          </div>

          <form onSubmit={handleVirtualLogin} className="space-y-4">
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-2">الاسم</label>
              <input
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                className="w-full px-4 py-3 border border-gray-300 rounded-lg focus:ring-2 focus:ring-indigo-600 focus:border-transparent outline-none transition"
                placeholder="أدخل الاسم"
              />
            </div>

            <div>
              <label className="block text-sm font-medium text-gray-700 mb-2">كلمة المرور</label>
              <input
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className="w-full px-4 py-3 border border-gray-300 rounded-lg focus:ring-2 focus:ring-indigo-600 focus:border-transparent outline-none transition"
                placeholder="••••••••"
                style={{ direction: 'ltr', textAlign: 'right' }}
              />
            </div>

            {error && (
              <div className="p-4 bg-red-50 border border-red-200 rounded-lg text-red-700 text-sm">
                {error}
              </div>
            )}

            <button
              type="submit"
              className="w-full bg-gradient-to-r from-indigo-600 to-purple-600 text-white font-semibold py-3 rounded-lg hover:shadow-lg transition"
            >
              تسجيل الدخول
            </button>
          </form>
        </div>
      </div>
    </div>
  )
}
