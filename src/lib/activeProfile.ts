// Profil actif de l'appareil (dernier type de compte connecté).
// Sert à restaurer la bonne interface au redémarrage à froid de l'app mobile :
// sans lui, la restauration de route peut renvoyer un commercial vers le
// dashboard admin si une ancienne session admin traîne dans l'historique.

export type ActiveProfile = 'admin' | 'employee' | 'commercial' | 'superadmin'

const KEY = 'active_profile'

export const PROFILE_HOME: Record<ActiveProfile, string> = {
  admin: '/dashboard',
  employee: '/employee/dashboard',
  commercial: '/commercial/dashboard',
  superadmin: '/superadmin',
}

/**
 * Espace ouvert par le rôle d'un compte. Seul « admin » ouvre l'espace admin :
 * tout autre rôle (livreur, magasinier, rôle inconnu...) va dans l'espace employé.
 */
export function profileForRole(role: unknown): 'admin' | 'employee' | 'commercial' {
  const r = String(role || '').trim().toLowerCase()
  return r === 'admin' || r === 'commercial' ? r : 'employee'
}

export function setActiveProfile(profile: ActiveProfile) {
  try { localStorage.setItem(KEY, profile) } catch {}
}

// Admin passé dans l'espace commercial sans se déconnecter (son identifiant).
// Effacé à chaque connexion et déconnexion : un commercial qui se connecte sur
// un appareil où traîne une session admin n'a jamais le bouton de retour.
const SWITCH_KEY = 'admin_in_commercial'
export function setAdminSwitch(userId: string | null) {
  try {
    if (userId) localStorage.setItem(SWITCH_KEY, userId)
    else localStorage.removeItem(SWITCH_KEY)
  } catch {}
}
export function getAdminSwitch(): string | null {
  try { return localStorage.getItem(SWITCH_KEY) } catch { return null }
}

export function clearActiveProfile() {
  setAdminSwitch(null)
  try { localStorage.removeItem(KEY) } catch {}
}

export function getActiveProfile(): ActiveProfile | null {
  try {
    const v = localStorage.getItem(KEY)
    if (v === 'admin' || v === 'employee' || v === 'commercial' || v === 'superadmin') return v
    return null
  } catch {
    return null
  }
}

// Détermine à quel profil appartient une route.
// Attention : /commercial-orders et /employees sont des pages ADMIN,
// d'où le test sur le préfixe avec "/" terminal.
export function routeProfile(pathname: string): ActiveProfile {
  if (pathname === '/superadmin' || pathname.startsWith('/superadmin/')) return 'superadmin'
  if (pathname === '/commercial' || pathname.startsWith('/commercial/')) return 'commercial'
  if (pathname === '/employee' || pathname.startsWith('/employee/')) return 'employee'
  return 'admin'
}
