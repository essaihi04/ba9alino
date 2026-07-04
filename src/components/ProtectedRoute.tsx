import { Navigate } from 'react-router-dom'
import { useAuthStore } from '../store/auth'
import { getActiveProfile, PROFILE_HOME, type ActiveProfile } from '../lib/activeProfile'

interface ProtectedRouteProps {
  children: React.ReactNode
}

export default function ProtectedRoute({ children }: ProtectedRouteProps) {
  const { user, loading } = useAuthStore()

  if (loading) {
    return (
      <div className="flex items-center justify-center min-h-screen bg-gradient-to-br from-blue-50 to-indigo-100">
        <div className="text-center">
          <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-indigo-600 mx-auto mb-4"></div>
          <p className="text-gray-600">جاري التحميل...</p>
        </div>
      </div>
    )
  }

  if (!user) {
    return <Navigate to="/login" replace />
  }

  // Les routes admin exigent un profil admin. La connexion commercial/employé
  // crée elle aussi une vraie session Supabase : sans ce contrôle, au redémarrage
  // (URL admin restaurée par la WebView / historique), un commercial entrait
  // directement dans l'interface admin sans login. On le renvoie vers SON accueil.
  const profile = getActiveProfile()
  const role = String((user as any)?.user_metadata?.role || '').toLowerCase()
  const nonAdmin: ActiveProfile | null =
    profile && profile !== 'admin'
      ? profile
      : role === 'commercial'
        ? 'commercial'
        : role === 'employee'
          ? 'employee'
          : null
  if (nonAdmin) {
    return <Navigate to={PROFILE_HOME[nonAdmin]} replace />
  }

  return <>{children}</>
}
