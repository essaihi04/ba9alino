import { create } from 'zustand'
import { clearPageStates } from '../lib/pageState'
import { supabase } from '../lib/supabase'

interface AuthState {
  user: any | null
  loading: boolean
  error: string | null
  login: (email: string, password: string) => Promise<void>
  logout: () => Promise<void>
  checkAuth: () => Promise<void>
}

// Utilisateur de la session Supabase enregistrée (localStorage), utilisé
// uniquement quand le serveur est injoignable
function storedSessionUser(): any | null {
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i) || ''
      if (!/^sb-.*-auth-token$/.test(k)) continue
      const parsed = JSON.parse(localStorage.getItem(k) || 'null')
      const user = parsed?.user || parsed?.currentSession?.user
      if (user?.id) return user
    }
  } catch {}
  return null
}

// Compte connecté sans session Supabase (connexion par nom) : repris seulement
// SANS connexion et sur l'appareil où le mode hors ligne est activé
function offlineLastUser(): any | null {
  try {
    if (localStorage.getItem('ba9alino_offline_mode') !== 'on' || navigator.onLine !== false) return null
    const u = JSON.parse(localStorage.getItem('ba9alino_last_user') || 'null')
    return u?.id ? u : null
  } catch {
    return null
  }
}

export const useAuthStore = create<AuthState>((set) => ({
  user: null,
  loading: true,
  error: null,

  login: async (email: string, password: string) => {
    set({ loading: true, error: null })
    try {
      let loginEmail = String(email || '').trim()

      // Allow login with username/phone by resolving it to an email from user_accounts
      if (loginEmail && !loginEmail.includes('@')) {
        const { data: ua, error: uaError } = await supabase
          .from('user_accounts')
          .select('email')
          .eq('username', loginEmail)
          .limit(1)
          .maybeSingle()

        if (!uaError && ua?.email) {
          loginEmail = ua.email
        }
      }

      const { data, error } = await supabase.auth.signInWithPassword({
        email: loginEmail,
        password,
      })
      if (error) throw error
      set({ user: data.user, loading: false })
    } catch (error: any) {
      set({ error: error.message, loading: false })
      throw error
    }
  },

  logout: async () => {
    set({ loading: true })
    // Oublier filtres / recherches / positions mémorisés des pages
    clearPageStates()
    // Déconnexion volontaire : ne plus reprendre ce compte hors ligne
    try { localStorage.removeItem('ba9alino_last_user') } catch {}
    try {
      await supabase.auth.signOut()
      set({ user: null, loading: false })
    } catch (error: any) {
      set({ error: error.message, loading: false })
    }
  },

  checkAuth: async () => {
    set({ loading: true })
    try {
      const { data: { session } } = await supabase.auth.getSession()
      if (session?.user) {
        set({ user: session.user, loading: false })
        return
      }
      // Sans connexion, le jeton expiré ne peut pas être renouvelé : on garde
      // l'utilisateur de la session enregistrée sur l'appareil (la caisse
      // continue de fonctionner ; le jeton sera renouvelé au retour du réseau).
      set({ user: storedSessionUser() || offlineLastUser(), loading: false })
    } catch (error: any) {
      set({ user: storedSessionUser() || offlineLastUser(), error: error.message, loading: false })
    }
  },
}))
