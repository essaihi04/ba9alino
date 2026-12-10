import { ADMIN_MENU, menuPathFor, type AdminMenuItem } from './adminMenu'

// Historique d'ouverture des pages (admin, PC) : on retient, pour chaque page,
// vers quelles pages on part ensuite. La barre de raccourcis propose d'abord
// celles qu'on ouvre le plus souvent DEPUIS la page courante.
// Gardé dans localStorage (par appareil), avec un oubli progressif pour que
// les habitudes récentes comptent plus que les anciennes.

const KEY = 'page_usage_v1'
const DECAY = 0.97

interface Usage {
  from: Record<string, Record<string, number>>
  total: Record<string, number>
}

const read = (): Usage => {
  try {
    const raw = localStorage.getItem(KEY)
    if (raw) {
      const u = JSON.parse(raw)
      return { from: u.from || {}, total: u.total || {} }
    }
  } catch { /* ignore */ }
  return { from: {}, total: {} }
}

/** Enregistre un passage de la page `fromPath` vers `toPath` (adresses brutes). */
export function recordPageVisit(fromPath: string | null, toPath: string) {
  const to = menuPathFor(toPath)
  if (!to) return
  const from = fromPath ? menuPathFor(fromPath) : null
  if (from === to) return
  const u = read()
  for (const k of Object.keys(u.total)) u.total[k] *= DECAY
  u.total[to] = (u.total[to] || 0) + 1
  if (from) {
    const row = u.from[from] || {}
    for (const k of Object.keys(row)) row[k] *= DECAY
    row[to] = (row[to] || 0) + 1
    u.from[from] = row
  }
  try { localStorage.setItem(KEY, JSON.stringify(u)) } catch { /* ignore */ }
}

// Pages habituellement utiles depuis chaque page (avant d'avoir un historique)
const DEFAULTS: Record<string, string[]> = {
  '/pos': ['/products', '/purchases', '/credits', '/invoices', '/stock', '/clients'],
  '/orders': ['/pos', '/credits', '/invoices', '/clients', '/stock'],
  '/credits': ['/pos', '/payments', '/invoices', '/clients', '/orders'],
  '/invoices': ['/pos', '/credits', '/payments', '/orders'],
  '/payments': ['/credits', '/invoices', '/pos'],
  '/products': ['/stock', '/purchases', '/pos', '/families'],
  '/stock': ['/products', '/purchases', '/stock-transfers', '/warehouses'],
  '/purchases': ['/suppliers', '/supplier-credits', '/products', '/stock'],
  '/suppliers': ['/purchases', '/supplier-credits'],
  '/supplier-credits': ['/suppliers', '/purchases'],
  '/clients': ['/credits', '/orders', '/pos'],
}
const GENERAL = ['/pos', '/orders', '/credits', '/invoices', '/products', '/stock', '/purchases']

/** Raccourcis proposés pour la page courante (la plus utile d'abord). */
export function shortcutsFor(pathname: string, max = 7): AdminMenuItem[] {
  const current = menuPathFor(pathname)
  const u = read()
  const scores = new Map<string, number>()
  const add = (path: string, score: number) => {
    if (path === current || path === '/dashboard') return
    scores.set(path, (scores.get(path) || 0) + score)
  }
  // 1. ce qu'on ouvre depuis cette page, 2. les pages les plus ouvertes,
  // 3. les pages habituelles de cette page, 4. les pages générales
  for (const [p, n] of Object.entries((current && u.from[current]) || {})) add(p, n * 10)
  for (const [p, n] of Object.entries(u.total)) add(p, n)
  ;(current && DEFAULTS[current] || []).forEach((p, i) => add(p, 0.5 - i * 0.01))
  GENERAL.forEach((p, i) => add(p, 0.1 - i * 0.001))
  return [...scores.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([p]) => ADMIN_MENU.find((m) => m.path === p))
    .filter((m): m is AdminMenuItem => !!m)
    .slice(0, max)
}
