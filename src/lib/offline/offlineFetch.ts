// Consultation hors ligne de TOUTES les pages.
//
// Chaque lecture de données (GET/HEAD sur /rest/v1/) réussie est gardée sur
// l'appareil (Cache API), par organisation. Sans connexion, la même lecture
// renvoie la dernière réponse gardée : la page s'affiche avec les dernières
// données vues. Les modifications (POST/PATCH/DELETE, fonctions rpc) ne sont
// JAMAIS servies depuis la copie : elles échouent sans connexion (la caisse a
// sa propre file d'attente pour les ventes). Depuis writeQueue : les écritures
// sans connexion sont gardées et renvoyées au retour du réseau (un seul poste).

import { DATA_CACHE, enqueueWrite, hasPendingWritesSync, isQueueableWrite, pendingRowsFor, syncWriteQueue } from './writeQueue'
import { prepareInsert, sendInsert } from './safeInsert'
import { mirrorTableTime, queryMirror } from './mirror'
import { isOfflineModeOn } from './mode'
const MAX_ENTRIES = 4000
export const OFFLINE_WRITE_BLOCKED_EVENT = 'ba9alino-offline-write-blocked'
export const OFFLINE_SERVED_EVENT = 'ba9alino-offline-served'

const hasCacheApi = () => typeof caches !== 'undefined'

function orgId(): string {
  try { return localStorage.getItem('organization_id') || 'none' } catch { return 'none' }
}

function headerOf(init: RequestInit | undefined, req: Request | null, name: string): string {
  const h = new Headers(init?.headers || req?.headers || undefined)
  return h.get(name) || ''
}

// Clé : URL + organisation + en-têtes qui changent la réponse (objet seul, comptage)
function cacheKey(url: string, method: string, init?: RequestInit, req: Request | null = null) {
  const accept = headerOf(init, req, 'Accept')
  const prefer = headerOf(init, req, 'Prefer')
  const profile = headerOf(init, req, 'Accept-Profile')
  const k = `${url}${url.includes('?') ? '&' : '?'}__org=${encodeURIComponent(orgId())}` +
    `&__m=${method}&__a=${encodeURIComponent(accept)}&__p=${encodeURIComponent(prefer)}&__s=${encodeURIComponent(profile)}`
  return new Request(k)
}

const isNetworkFailure = (e: any) =>
  e?.name === 'TypeError' || e?.name === 'AbortError' || /fetch|network|load failed/i.test(String(e?.message || e))

let writeCount = 0
// `res` doit être une COPIE faite avant de rendre la réponse à la page (sinon
// la page a déjà lu le contenu et la copie échoue)
async function store(key: Request, res: Response, method: string) {
  if (!hasCacheApi()) return
  try {
    const cache = await caches.open(DATA_CACHE)
    const headers = new Headers(res.headers)
    headers.set('x-ba9alino-cached-at', new Date().toISOString())
    const body = method === 'HEAD' ? null : await res.arrayBuffer()
    await cache.put(key, new Response(body, { status: res.status, statusText: res.statusText, headers }))
    if (++writeCount % 200 === 0) prune().catch(() => {})
  } catch {}
}

async function prune() {
  const cache = await caches.open(DATA_CACHE)
  const keys = await cache.keys()
  if (keys.length <= MAX_ENTRIES) return
  // Les plus anciennes entrées d'abord (ordre d'insertion)
  await Promise.all(keys.slice(0, keys.length - MAX_ENTRIES).map(k => cache.delete(k)))
}

async function fromCache(key: Request): Promise<Response | null> {
  if (!hasCacheApi()) return null
  try {
    const hit = await caches.match(key, { cacheName: DATA_CACHE } as any)
    if (!hit) return null
    try {
      window.dispatchEvent(new CustomEvent(OFFLINE_SERVED_EVENT, {
        detail: { cachedAt: hit.headers.get('x-ba9alino-cached-at') },
      }))
    } catch {}
    return hit
  } catch {
    return null
  }
}

export const offlineFetch: typeof fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
  // Ajout : identifiant fixé avant l'envoi, un renvoi ne crée pas de doublon
  if (!(input instanceof Request)) {
    const h = new Headers(init?.headers || undefined)
    const insert = prepareInsert(String(input), String(init?.method || 'GET').toUpperCase(), h, init?.body)
    if (insert) {
      if (!isOfflineModeOn()) return sendInsert(insert, init, h)
      const offlineNow = typeof navigator !== 'undefined' && navigator.onLine === false
      if (offlineNow || hasPendingWritesSync()) {
        const res = await enqueueWrite(insert.url, 'POST', h, insert.body)
        if (!offlineNow) syncWriteQueue().catch(() => {})
        return res
      }
      try {
        return await sendInsert(insert, init, h)
      } catch (e) {
        if (!isNetworkFailure(e)) throw e
        return enqueueWrite(insert.url, 'POST', h, insert.body)
      }
    }
  }
  // Mode hors ligne non activé sur cet appareil : réseau seul, rien n'est gardé
  if (!isOfflineModeOn()) return fetch(input as any, init)
const req = input instanceof Request ? input : null
  const url = req ? req.url : String(input)
  const method = String(init?.method || req?.method || 'GET').toUpperCase()
  const isRead = (method === 'GET' || method === 'HEAD') && url.includes('/rest/v1/')

  if (!isRead) {
    // Modification : sans connexion (ou si d'autres attendent déjà, pour
    // garder l'ordre), elle est gardée sur l'appareil et renvoyée plus tard
    if (isQueueableWrite(url, method)) {
      const headers = new Headers(init?.headers || req?.headers || undefined)
      const body = init?.body ?? (req ? await req.clone().text() : null)
      const offlineNow = typeof navigator !== 'undefined' && navigator.onLine === false
      if (offlineNow || hasPendingWritesSync()) {
        const res = await enqueueWrite(url, method, headers, body)
        if (!offlineNow) syncWriteQueue().catch(() => {})
        return res
      }
      try {
        return await fetch(input as any, init)
      } catch (e) {
        if (!isNetworkFailure(e)) throw e
        return enqueueWrite(url, method, headers, body)
      }
    }
    try {
      return await fetch(input as any, init)
    } catch (e) {
      if (url.includes('/rest/v1/') && isNetworkFailure(e)) {
        try { window.dispatchEvent(new CustomEvent(OFFLINE_WRITE_BLOCKED_EVENT)) } catch {}
      }
      throw e
    }
  }

  const key = cacheKey(url, method, init, req)
  // Hors ligne déclaré : copie locale directement (pas d'attente réseau)
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    const hit = await offlineAnswer(key, url, method, init, req)
    if (hit) return hit
  }
  try {
    const res = await fetch(input as any, init)
    if (res.ok) store(key, res.clone(), method)
    return res
  } catch (e) {
    if (isNetworkFailure(e)) {
      const hit = await offlineAnswer(key, url, method, init, req)
      if (hit) return hit
    }
    throw e
  }
}

// Réponse sans serveur : d'abord la copie complète des tables (elle recalcule
// les liaisons — nom du client d'une commande, paiements d'une facture… — et
// inclut les modifications faites hors ligne) ; à défaut, la copie de cette
// lecture précise.
async function offlineAnswer(key: Request, url: string, method: string, init?: RequestInit, req: Request | null = null): Promise<Response | null> {
  let mirrorRes: Response | null = null
  try {
    const { parseRestUrl } = await import('./writeQueue')
    if (await mirrorTableTime(parseRestUrl(url).name)) {
      mirrorRes = await queryMirror(url, method, headerOf(init, req, 'Accept'), headerOf(init, req, 'Prefer'))
    }
  } catch {}
  if (mirrorRes) {
    notifyServed(new Date().toISOString())
    return mirrorRes
  }
  return (await fromCache(key)) || (await fromPending(url, init, req)) ||
    (await queryMirror(url, method, headerOf(init, req, 'Accept'), headerOf(init, req, 'Prefer')).catch(() => null))
}

function notifyServed(cachedAt: string | null) {
  try { window.dispatchEvent(new CustomEvent(OFFLINE_SERVED_EVENT, { detail: { cachedAt } })) } catch {}
}

// Élément ajouté hors ligne, demandé par son id (pas encore sur le serveur)
async function fromPending(url: string, init?: RequestInit, req: Request | null = null): Promise<Response | null> {
  try {
    const rows = await pendingRowsFor(url)
    if (!rows) return null
    if (headerOf(init, req, 'Accept').includes('vnd.pgrst.object')) {
      return new Response(JSON.stringify(rows[0]), { status: 200, headers: { 'Content-Type': 'application/vnd.pgrst.object+json' } })
    }
    return new Response(JSON.stringify(rows), { status: 200, headers: { 'Content-Type': 'application/json' } })
  } catch {
    return null
  }
}

// Efface les données gardées (déconnexion volontaire)
export async function clearOfflineData() {
  if (hasCacheApi()) { try { await caches.delete(DATA_CACHE) } catch {} }
}
