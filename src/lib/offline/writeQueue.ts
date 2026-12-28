// MODIFICATIONS HORS LIGNE de toutes les pages (un seul poste gère tout).
//
// Sans connexion, chaque écriture vers /rest/v1/ (ajout, modification,
// suppression, mouvements de stock) est :
//   1. gardée sur l'appareil dans l'ordre (IndexedDB) ;
//   2. appliquée tout de suite à la copie locale des données, pour que les
//      pages affichent le changement ;
//   3. renvoyée au serveur, dans le même ordre, dès le retour du réseau.
// Les ajouts reçoivent leur identifiant (uuid) sur l'appareil : les écritures
// suivantes peuvent s'y référer, et un renvoi ne crée jamais de doublon.

import { idbGet, idbSet } from './idb'

export const DATA_CACHE = 'ba9alino-data-v1'
export const WRITE_QUEUE_EVENT = 'ba9alino-write-queue-changed'

// Fonctions serveur qui peuvent attendre (mouvements de stock). Les autres
// (connexion, comptes, superadmin) exigent le serveur.
const QUEUEABLE_RPC = new Set([
  'sync_reference_stock',
  'apply_stock_movement',
  'set_stock_level',
  'complete_stock_transfer',
  'complete_stock_transfer_simple',
])

export type QueuedWrite = {
  qid: string
  created_at: string
  method: string
  url: string
  headers: Record<string, string>
  body: string | null
  table: string
  rpc: boolean
  error?: string
  failed_at?: string
}

const QUEUE_KEY = 'write_queue'
const FAILED_KEY = 'write_queue_failed'

export const newId = (): string => {
  try {
    if (typeof crypto !== 'undefined' && (crypto as any).randomUUID) return (crypto as any).randomUUID()
  } catch {}
  const b = new Uint8Array(16)
  if (typeof crypto !== 'undefined' && crypto.getRandomValues) crypto.getRandomValues(b)
  else for (let i = 0; i < 16; i++) b[i] = Math.floor(Math.random() * 256)
  b[6] = (b[6] & 0x0f) | 0x40
  b[8] = (b[8] & 0x3f) | 0x80
  const h = Array.from(b, x => x.toString(16).padStart(2, '0')).join('')
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`
}

const notify = () => {
  try { window.dispatchEvent(new CustomEvent(WRITE_QUEUE_EVENT)) } catch {}
}

// Liste en mémoire (rapide) + copie IndexedDB
let queueMem: QueuedWrite[] | null = null
let chain: Promise<any> = Promise.resolve()
// Verrou partagé entre les onglets ; la file est relue à chaque fois (un autre
// onglet a pu la changer : sans cela il remettait des écritures déjà envoyées)
const withTabLock = <T,>(name: string, fn: () => Promise<T>): Promise<T> => {
  const locks = typeof navigator !== 'undefined' ? (navigator as any).locks : null
  return locks?.request ? locks.request(name, fn) : fn()
}
const locked = <T,>(fn: () => Promise<T>): Promise<T> => {
  const run = () => withTabLock('ba9alino-write-queue', () => { queueMem = null; return fn() })
  const p = chain.then(run, run)
  chain = p.catch(() => {})
  return p
}

async function loadQueue(): Promise<QueuedWrite[]> {
  if (queueMem) return queueMem
  const q = await idbGet<QueuedWrite[]>(QUEUE_KEY)
  queueMem = Array.isArray(q) ? q : []
  // Copie de secours : seulement si la file a disparu (pas si elle est vide)
  if (!Array.isArray(q)) {
    try {
      const b = JSON.parse(localStorage.getItem(QUEUE_KEY + '_backup') || '[]')
      if (Array.isArray(b) && b.length) queueMem = b
    } catch {}
  }
  return queueMem
}

async function saveQueue(q: QueuedWrite[]) {
  queueMem = q
  await idbSet(QUEUE_KEY, q)
  try { localStorage.setItem(QUEUE_KEY + '_backup', JSON.stringify(q)) } catch {
    try { localStorage.removeItem(QUEUE_KEY + '_backup') } catch {} // jamais de copie périmée
  }
  notify()
}

export async function getPendingWrites(): Promise<QueuedWrite[]> { return [...(await loadQueue())] }
export async function getFailedWrites(): Promise<QueuedWrite[]> {
  const f = await idbGet<QueuedWrite[]>(FAILED_KEY)
  return Array.isArray(f) ? f : []
}
export function hasPendingWritesSync(): boolean { return !!queueMem && queueMem.length > 0 }

// ---- Analyse d'une URL PostgREST ------------------------------------------
export function parseRestUrl(url: string) {
  const u = new URL(url, typeof location !== 'undefined' ? location.origin : 'http://x')
  const m = u.pathname.match(/\/rest\/v1\/(rpc\/)?([^/?]+)/)
  return { u, rpc: !!m?.[1], name: m?.[2] || '' }
}

export function isQueueableWrite(url: string, method: string): boolean {
  if (!url.includes('/rest/v1/')) return false
  if (!['POST', 'PATCH', 'DELETE', 'PUT'].includes(method)) return false
  const { rpc, name } = parseRestUrl(url)
  return rpc ? QUEUEABLE_RPC.has(name) : !!name
}

// Filtres simples « col=op.valeur » d'une URL (paramètres techniques exclus)
const TECH = new Set(['select', 'order', 'limit', 'offset', 'on_conflict', 'columns'])
type Filter = { col: string; op: string; val: string }
export function filtersOf(u: URL): Filter[] {
  const out: Filter[] = []
  u.searchParams.forEach((v, k) => {
    if (TECH.has(k) || k.startsWith('__') || k.includes('.')) return
    const i = v.indexOf('.')
    if (i < 0) return
    let op = v.slice(0, i)
    let val = v.slice(i + 1)
    if (op === 'not') { const j = val.indexOf('.'); op = 'not.' + val.slice(0, j); val = val.slice(j + 1) }
    out.push({ col: k, op, val })
  })
  // or=(...) / and=(...) : non évalués (considérés comme vrais)
  return out
}

function cmp(a: any, b: string) {
  const na = Number(a), nb = Number(b)
  if (a !== null && a !== '' && !isNaN(na) && b !== '' && !isNaN(nb)) return na - nb
  return String(a ?? '').localeCompare(b)
}

export function rowMatches(row: any, filters: Filter[]): boolean {
  for (const f of filters) {
    const v = row?.[f.col]
    if (v === undefined) continue // colonne absente de la ligne : ne pas exclure
    const s = v === null ? null : String(v)
    switch (f.op) {
      case 'eq': if (s !== f.val && !(typeof v === 'boolean' && String(v) === f.val)) return false; break
      case 'neq': case 'not.eq': if (s === f.val) return false; break
      case 'gt': if (!(cmp(v, f.val) > 0)) return false; break
      case 'gte': if (!(cmp(v, f.val) >= 0)) return false; break
      case 'lt': if (!(cmp(v, f.val) < 0)) return false; break
      case 'lte': if (!(cmp(v, f.val) <= 0)) return false; break
      case 'is': if (f.val === 'null' ? v !== null : String(v) !== f.val) return false; break
      case 'not.is': if (f.val === 'null' ? v === null : String(v) === f.val) return false; break
      case 'in': {
        const list = f.val.replace(/^\(|\)$/g, '').split(',').map(x => x.replace(/^"|"$/g, ''))
        if (!list.includes(String(v))) return false
        break
      }
      case 'ilike': case 'like': {
        const re = new RegExp('^' + f.val.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/[*%]/g, '.*') + '$', f.op === 'ilike' ? 'i' : '')
        if (!re.test(String(v ?? ''))) return false
        break
      }
      default: break
    }
  }
  return true
}

// ---- Copie locale des données : appliquer un changement fait hors ligne ----
async function forEachCachedTable(table: string, fn: (data: any, keyUrl: URL) => any | undefined) {
  if (typeof caches === 'undefined') return
  const cache = await caches.open(DATA_CACHE)
  const keys = await cache.keys()
  for (const k of keys) {
    const ku = new URL(k.url)
    if (!ku.pathname.endsWith(`/rest/v1/${table}`)) continue
    if (ku.searchParams.get('__m') !== 'GET') continue
    const res = await cache.match(k)
    if (!res) continue
    let data: any
    try { data = await res.clone().json() } catch { continue }
    const next = fn(data, ku)
    if (next === undefined) continue
    const headers = new Headers(res.headers)
    if (Array.isArray(next)) {
      const cr = headers.get('content-range')
      if (cr) {
        const total = cr.split('/')[1]
        const delta = next.length - (Array.isArray(data) ? data.length : 0)
        if (total && total !== '*' && !isNaN(Number(total))) {
          headers.set('content-range', `${next.length ? `0-${next.length - 1}` : '*'}/${Math.max(0, Number(total) + delta)}`)
        }
      }
    }
    await cache.put(k, new Response(JSON.stringify(next), { status: res.status, statusText: res.statusText, headers }))
  }
}

async function applyLocally(w: QueuedWrite, rows: any[]) {
  if (w.rpc) return
  const { u } = parseRestUrl(w.url)
  const filters = filtersOf(u)
  try {
    if (w.method === 'POST' || w.method === 'PUT') {
      await forEachCachedTable(w.table, (data, ku) => {
        const kf = filtersOf(ku)
        const add = rows.filter(r => rowMatches(r, kf))
        if (Array.isArray(data)) {
          const ids = new Set(add.map(r => String(r.id)))
          const kept = data.map((d: any) => (ids.has(String(d?.id)) ? { ...d, ...add.find(r => String(r.id) === String(d.id)) } : d))
          const fresh = add.filter(r => !data.some((d: any) => String(d?.id) === String(r.id)))
          if (!fresh.length && kept.every((d: any, i: number) => d === data[i])) return undefined
          // Nouveaux éléments en tête (les listes sont surtout triées du plus récent)
          return [...fresh, ...kept]
        }
        return undefined
      })
    } else if (w.method === 'PATCH') {
      const patch = w.body ? JSON.parse(w.body) : {}
      await forEachCachedTable(w.table, (data) => {
        if (Array.isArray(data)) {
          let changed = false
          const next = data.map((d: any) => {
            if (!rowMatches(d, filters)) return d
            changed = true
            return { ...d, ...patch }
          })
          return changed ? next : undefined
        }
        if (data && typeof data === 'object' && rowMatches(data, filters)) return { ...data, ...patch }
        return undefined
      })
    } else if (w.method === 'DELETE') {
      if (!filters.length) return
      await forEachCachedTable(w.table, (data) => {
        if (!Array.isArray(data)) return undefined
        const next = data.filter((d: any) => !rowMatches(d, filters))
        return next.length !== data.length ? next : undefined
      })
    }
  } catch (e) {
    console.warn('[offline] copie locale non mise à jour', e)
  }
}

// Ligne actuelle (copie locale) pour répondre à un PATCH « return=representation »
async function findCachedRows(table: string, filters: Filter[]): Promise<any[]> {
  const found = new Map<string, any>()
  await forEachCachedTable(table, (data) => {
    const arr = Array.isArray(data) ? data : data && typeof data === 'object' ? [data] : []
    for (const d of arr) if (d?.id && rowMatches(d, filters) && !found.has(String(d.id))) found.set(String(d.id), d)
    return undefined
  })
  return Array.from(found.values())
}

// Ajout fait hors ligne, cherché par son id (ex. ouvrir la fiche créée)
export async function pendingRowsFor(url: string): Promise<any[] | null> {
  const { u, rpc, name } = parseRestUrl(url)
  if (rpc) return null
  const filters = filtersOf(u)
  if (!filters.some(f => f.col === 'id' && (f.op === 'eq' || f.op === 'in'))) return null
  const q = await loadQueue()
  const rows: any[] = []
  for (const w of q) {
    if (w.table !== name || (w.method !== 'POST' && w.method !== 'PUT') || !w.body) continue
    try {
      const b = JSON.parse(w.body)
      for (const r of Array.isArray(b) ? b : [b]) if (rowMatches(r, filters)) rows.push(r)
    } catch {}
  }
  return rows.length ? rows : null
}

// ---- Mettre une écriture en attente et répondre comme le serveur -----------
export async function enqueueWrite(url: string, method: string, headers: Headers, rawBody: any): Promise<Response> {
  return locked(async () => {
    const { rpc, name } = parseRestUrl(url)
    let body: string | null = typeof rawBody === 'string' ? rawBody : rawBody == null ? null : String(rawBody)
    const prefer = headers.get('Prefer') || ''
    const accept = headers.get('Accept') || ''
    const wantsRepresentation = prefer.includes('return=representation')
    const wantsObject = accept.includes('vnd.pgrst.object')
    const now = new Date().toISOString()
    let rows: any[] = []

    if (!rpc && (method === 'POST' || method === 'PUT') && body) {
      let parsed: any
      try { parsed = JSON.parse(body) } catch { parsed = null }
      if (parsed) {
        const org = (() => { try { return localStorage.getItem('organization_id') } catch { return null } })()
        const fill = (r: any) => ({ id: newId(), ...r })
        const list = (Array.isArray(parsed) ? parsed : [parsed]).map(fill)
        body = JSON.stringify(Array.isArray(parsed) ? list : list[0])
        rows = list.map(r => ({
          created_at: now,
          updated_at: now,
          ...(org && r.organization_id === undefined ? { organization_id: org } : {}),
          ...r,
        }))
      }
    } else if (!rpc && method === 'PATCH') {
      const { u } = parseRestUrl(url)
      const patch = body ? (() => { try { return JSON.parse(body!) } catch { return {} } })() : {}
      if (wantsRepresentation) {
        const filters = filtersOf(u)
        let found = await findCachedRows(name, filters)
        if (!found.length) found = (await pendingRowsFor(url)) || []
        // Ligne absente de la copie locale : elle existe quand même sur le
        // serveur. Répondre « introuvable » faisait créer une 2e facture.
        const id = filters.find(f => f.col === 'id' && f.op === 'eq')?.val
        if (!found.length && id) found = [{ id }]
        rows = found.map(r => ({ ...r, ...patch, updated_at: now }))
      }
    } else if (!rpc && method === 'DELETE') {
      const { u } = parseRestUrl(url)
      if (wantsRepresentation) rows = await findCachedRows(name, filtersOf(u))
    }

    const keep: Record<string, string> = {}
    for (const h of ['Content-Type', 'Prefer', 'Accept', 'Content-Profile', 'Accept-Profile']) {
      const v = headers.get(h)
      if (v) keep[h] = v
    }
    const w: QueuedWrite = { qid: newId(), created_at: now, method, url, headers: keep, body, table: name, rpc }
    const q = await loadQueue()
    await saveQueue([...q, w])
    await applyLocally(w, rows)

    // Réponse identique à celle du serveur
    if (rpc) return new Response('null', { status: 200, headers: { 'Content-Type': 'application/json' } })
    if (!wantsRepresentation) return new Response(null, { status: method === 'POST' ? 201 : 204 })
    if (wantsObject) {
      if (!rows[0]) return new Response(JSON.stringify({ code: 'PGRST116', message: 'hors ligne : élément introuvable dans la copie locale' }), { status: 406, headers: { 'Content-Type': 'application/json' } })
      return new Response(JSON.stringify(rows[0]), { status: method === 'POST' ? 201 : 200, headers: { 'Content-Type': 'application/vnd.pgrst.object+json' } })
    }
    return new Response(JSON.stringify(rows), { status: method === 'POST' ? 201 : 200, headers: { 'Content-Type': 'application/json' } })
  })
}

// ---- Renvoi au serveur ------------------------------------------------------
let syncing = false
export const isWriteSyncRunning = () => syncing

export type WriteSyncResult = { sent: number; failed: number; pending: number; offline: boolean }

// Un seul onglet envoie à la fois
export async function syncWriteQueue(): Promise<WriteSyncResult> {
  return withTabLock('ba9alino-write-sync', sendWriteQueue)
}

async function sendWriteQueue(): Promise<WriteSyncResult> {
  if (syncing) return { sent: 0, failed: 0, pending: (await loadQueue()).length, offline: false }
  syncing = true
  notify()
  let sent = 0, failed = 0, offline = false
  try {
    const { supabase } = await import('../supabase')
    let token: string | null = null
    try { token = (await supabase.auth.getSession()).data.session?.access_token || null } catch {}
    const anon = import.meta.env.VITE_SUPABASE_ANON_KEY as string

    while (true) {
      const q = await locked(loadQueue)
      const w = q[0]
      if (!w) break
      let res: Response
      try {
        res = await fetch(w.url, {
          method: w.method,
          headers: { ...w.headers, apikey: anon, Authorization: `Bearer ${token || anon}` },
          body: w.body,
        })
      } catch {
        offline = true
        break
      }
      let ok = res.ok
      let errText = ''
      if (!ok) {
        errText = await res.text().catch(() => '')
        // Ajout déjà arrivé au serveur (renvoi après coupure) : rien à refaire
        if ((w.method === 'POST' || w.method === 'PUT') && !w.rpc && res.status === 409 && /_pkey/.test(errText)) ok = true
        // Jeton expiré : on le renouvelle une fois puis on réessaie
        else if (res.status === 401) {
          try {
            const r = await supabase.auth.refreshSession()
            const t = r.data.session?.access_token
            if (t && t !== token) { token = t; continue }
          } catch {}
        }
      }
      await locked(async () => {
        const cur = await loadQueue()
        await saveQueue(cur.filter(x => x.qid !== w.qid))
      })
      if (ok) sent++
      else {
        failed++
        const f = await getFailedWrites()
        f.push({ ...w, error: `${res.status} ${errText}`.slice(0, 500), failed_at: new Date().toISOString() })
        await idbSet(FAILED_KEY, f.slice(-200))
        console.error('[offline] modification refusée par le serveur', w.method, w.url, errText)
      }
    }
    return { sent, failed, pending: (await loadQueue()).length, offline }
  } finally {
    syncing = false
    notify()
    // Modifications arrivées sur le serveur : rafraîchir la copie locale
    if (sent > 0) { try { window.dispatchEvent(new CustomEvent('ba9alino-writes-synced')) } catch {} }
  }
}

// Remettre les modifications refusées dans la file (après correction)
export async function retryFailedWrites() {
  const f = await getFailedWrites()
  if (!f.length) return
  await locked(async () => {
    const q = await loadQueue()
    await saveQueue([...f.map(({ error: _e, failed_at: _f, ...w }) => w), ...q])
  })
  await idbSet(FAILED_KEY, [])
  notify()
  return syncWriteQueue()
}

export async function dismissFailedWrites() {
  await idbSet(FAILED_KEY, [])
  notify()
}

let started = false
export function startWriteSync() {
  if (started || typeof window === 'undefined') return
  started = true
  loadQueue().then(() => notify())
  const run = () => { if (navigator.onLine !== false) syncWriteQueue().catch(() => {}) }
  window.addEventListener('online', run)
  setTimeout(run, 2000)
  setInterval(() => { if (hasPendingWritesSync()) run() }, 30_000)
}
