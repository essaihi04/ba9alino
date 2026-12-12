// Détection « pas de connexion » : navigateur hors ligne, ou requête qui
// échoue au niveau réseau (serveur injoignable, délai dépassé).

export const isBrowserOffline = () =>
  typeof navigator !== 'undefined' && navigator.onLine === false

export function isNetworkError(err: any): boolean {
  if (!err) return false
  if (isBrowserOffline()) return true
  const msg = String(err?.message || err?.details || err || '').toLowerCase()
  const name = String(err?.name || '')
  return (
    name === 'TypeError' && msg.includes('fetch') ||
    msg.includes('failed to fetch') ||
    msg.includes('networkerror') ||
    msg.includes('network request failed') ||
    msg.includes('load failed') ||
    msg.includes('err_internet_disconnected') ||
    msg.includes('err_network') ||
    msg.includes('timeout') ||
    name === 'AbortError' ||
    name === 'AuthRetryableFetchError'
  )
}
