// COPIE LOCALE des tables de la boutique (produits, unités et prix, clients,
// commandes et lignes, factures, paiements, achats, stock…), téléchargée en
// arrière-plan quand la connexion est là. Sans connexion, toutes les pages
// lisent dans cette copie (voir localQuery), avec les modifications faites
// hors ligne superposées (file writeQueue).

import { idbGet, idbSet } from './idb'
import { runLocalQuery } from './localQuery'
import { isOfflineModeOn } from './mode'
import { getPendingWrites, parseRestUrl, filtersOf, rowMatches, type QueuedWrite } from './writeQueue'

// Tables copiées (les comptes, mots de passe et superadmin ne le sont pas)
export const MIRROR_TABLES = [
  'products', 'product_variants', 'product_categories', 'promotions', 'coupons',
  'clients', 'orders', 'order_items', 'invoices', 'invoice_items', 'payments', 'returns', 'return_events',
  'purchases', 'purchase_items', 'purchase_payments', 'suppliers', 'supplier_payments',
  'warehouses', 'warehouse_stock', 'stock', 'stock_movements', 'stock_transfers', 'stock_transfer_items',
  'cash_sessions', 'expenses', 'employees', 'employee_transactions',
  'seller_commission_rates', 'company_info', 'visits',
]
const MIRROR_SET = new Set(MIRROR_TABLES)
// Colonnes jamais gardées sur l'appareil
const SECRET_COLUMNS = ['password_hash', 'password', 'pin', 'pin_hash']

const REFRESH_EVERY_MS = 30 * 60 * 1000
const PAGE = 1000
export const MIRROR_EVENT = 'ba9alino-mirror-changed'

// Même espace que la copie « page par page » (offlineFetch) : 'none' sans organisation
const org = () => { try { return localStorage.getItem('organization_id') || 'none' } catch { return 'none' } }
const tableKey = (o: string, t: string) => `mirror:${o}:${t}`
const metaKey = (o: string) => `mirror:${o}:meta`

type Meta = { tables: Record<string, string>; last_full?: string; last_error?: string | null; images_at?: string }

const memo = new Map<string, Row[]>()
type Row = Record<string, any>

export async function getMirrorMeta(): Promise<Meta> {
  const o = org()
  return (o && await idbGet<Meta>(metaKey(o))) || { tables: {} }
}

async function loadTable(t: string): Promise<Row[] | null> {
  const o = org()
  if (!o || !MIRROR_SET.has(t)) return null
  const k = tableKey(o, t)
  if (memo.has(k)) return memo.get(k)!
  const rows = await idbGet<Row[]>(k)
  if (!Array.isArray(rows)) return null
  memo.set(k, rows)
  return rows
}

// Modifications en attente appliquées par-dessus la copie
function overlay(table: string, rows: Row[], pending: QueuedWrite[]): Row[] {
  let out = rows
  let copied = false
  const ensure = () => { if (!copied) { out = [...out]; copied = true } }
  for (const w of pending) {
    if (w.rpc || w.table !== table) continue
    const { u } = parseRestUrl(w.url)
    try {
      if ((w.method === 'POST' || w.method === 'PUT') && w.body) {
        const b = JSON.parse(w.body)
        ensure()
        for (const r of Array.isArray(b) ? b : [b]) {
          const i = out.findIndex(x => String(x.id) === String(r.id))
          const now = w.created_at
          if (i >= 0) out[i] = { ...out[i], ...r }
          else out.unshift({ created_at: now, updated_at: now, organization_id: org() || undefined, ...r })
        }
      } else if (w.method === 'PATCH' && w.body) {
        const patch = JSON.parse(w.body)
        const f = filtersOf(u)
        ensure()
        out = out.map(r => (rowMatches(r, f) ? { ...r, ...patch } : r))
      } else if (w.method === 'DELETE') {
        const f = filtersOf(u)
        if (!f.length) continue
        ensure()
        out = out.filter(r => !rowMatches(r, f))
      }
    } catch {}
  }
  return out
}

// Lecture locale d'une URL PostgREST (null si la table n'est pas copiée)
export async function queryMirror(url: string, method: string, accept: string, prefer: string): Promise<Response | null> {
  const { name, rpc } = parseRestUrl(url)
  if (rpc || !MIRROR_SET.has(name)) return null
  if (!(await loadTable(name))) return null
  const pending = await getPendingWrites()
  const source = async (t: string) => {
    const rows = await loadTable(t)
    return rows ? overlay(t, rows, pending) : null
  }
  return runLocalQuery(url, method, accept, prefer, source)
}

export async function mirrorTableTime(table: string): Promise<number> {
  const meta = await getMirrorMeta()
  const t = meta.tables[table]
  return t ? Date.parse(t) : 0
}

// ---- Téléchargement ------------------------------------------------------------
let running = false
export const isMirrorRunning = () => running
// Avancement du téléchargement (affiché dans le bandeau)
export type MirrorProgress = {
  running: boolean; done: number; total: number; finishedAt: string | null; failed: string[]
  phase: 'tables' | 'images'; imagesDone: number; imagesTotal: number
}
let progress: MirrorProgress = { running: false, done: 0, total: MIRROR_TABLES.length, finishedAt: null, failed: [], phase: 'tables', imagesDone: 0, imagesTotal: 0 }
export const getMirrorProgress = () => progress
const setProgress = (p: Partial<MirrorProgress>) => {
  progress = { ...progress, ...p }
  try { window.dispatchEvent(new CustomEvent(MIRROR_EVENT, { detail: progress })) } catch {}
}

export async function refreshMirror(force = false): Promise<{ ok: number; failed: string[] } | null> {
  if (!isOfflineModeOn()) return null
  if (running || typeof navigator !== 'undefined' && navigator.onLine === false) return null
  const o = org()
  if (!o) return null
  const meta = await getMirrorMeta()
  // Photos jamais téléchargées (appareil préparé avant leur ajout) : on y va tout de suite
  if (!force && meta.last_full && meta.images_at && Date.now() - Date.parse(meta.last_full) < REFRESH_EVERY_MS) return null

  running = true
  setProgress({ running: true, done: 0, total: MIRROR_TABLES.length, finishedAt: null, failed: [], phase: 'tables', imagesDone: 0, imagesTotal: 0 })
  const failed: string[] = []
  let ok = 0
  let cut = false
  try {
    const { supabase } = await import('../supabase')
    const base = (import.meta.env.VITE_SUPABASE_URL as string).replace(/\/$/, '')
    const anon = import.meta.env.VITE_SUPABASE_ANON_KEY as string
    // Même autorisation que l'application : session si elle existe, sinon clé
    // publique (connexions commercial / par nom, sans session Supabase)
    let token: string | null = null
    try { token = (await supabase.auth.getSession()).data.session?.access_token || null } catch {}
    const headers = { apikey: anon, Authorization: `Bearer ${token || anon}`, Accept: 'application/json' }

    for (const t of MIRROR_TABLES) {
      if (org() !== o) break // changement de compte pendant le téléchargement
      try {
        let all: Row[] = []
        for (let from = 0; ; from += PAGE) {
          // fetch natif : ne passe pas par la copie « page par page »
          const res = await fetch(`${base}/rest/v1/${t}?select=*&order=id.asc&offset=${from}&limit=${PAGE}`, { headers })
          if (!res.ok) throw new Error(`${res.status}`)
          const page = await res.json()
          if (!Array.isArray(page)) throw new Error('réponse inattendue')
          all = all.concat(page)
          if (page.length < PAGE) break
        }
        for (const r of all) for (const c of SECRET_COLUMNS) if (c in r) delete r[c]
        await idbSet(tableKey(o, t), all)
        memo.set(tableKey(o, t), all)
        meta.tables[t] = new Date().toISOString()
        ok++
        await idbSet(metaKey(o), meta)
      } catch (e: any) {
        if (e?.name === 'TypeError') { failed.push(t); cut = true; break } // connexion coupée
        failed.push(t)
      }
      setProgress({ done: ok + failed.length, failed: [...failed] })
    }
    // Photos des produits gardées sur l'appareil (seulement celles qui manquent)
    if (!cut) {
      cut = !(await precacheProductImages())
      if (!cut) meta.images_at = new Date().toISOString()
    }
    // Coupure : on réessaie au prochain passage ; sinon prochaine copie dans 30 min
    if (!cut) meta.last_full = new Date().toISOString()
    meta.last_error = failed.length ? `tables non copiées : ${failed.join(', ')}` : null
    await idbSet(metaKey(o), meta)
    return { ok, failed }
  } finally {
    running = false
    setProgress({ running: false, finishedAt: new Date().toISOString() })
  }
}

// ---- Photos des produits --------------------------------------------------------
export const IMAGE_CACHE = 'ba9alino-images-v1'

async function precacheProductImages(): Promise<boolean> {
  if (typeof caches === 'undefined') return true
  const products = (await loadTable('products')) || []
  const variants = (await loadTable('product_variants')) || []
  const urls = new Set<string>()
  for (const r of [...products, ...variants]) {
    const u = r?.image_url
    if (typeof u === 'string' && u.includes('/storage/v1/object/public/')) urls.add(u)
  }
  const cache = await caches.open(IMAGE_CACHE)
  const missing: string[] = []
  for (const u of urls) if (!(await cache.match(u))) missing.push(u)
  setProgress({ phase: 'images', imagesDone: 0, imagesTotal: missing.length })
  let done = 0
  // 3 à la fois : rapide sans saturer une connexion lente
  const queue = [...missing]
  let cut = false
  const worker = async () => {
    while (queue.length && !cut) {
      const u = queue.shift()!
      try {
        const res = await fetch(u)
        if (res.ok) await cache.put(u, res)
      } catch {
        cut = true
      }
      done++
      if (done % 5 === 0 || done === missing.length) setProgress({ imagesDone: done })
    }
  }
  await Promise.all([worker(), worker(), worker()])
  return !cut
}

// ---- Relevé de la copie locale (rapport affiché à l'utilisateur) ---------------
export type MirrorReport = {
  tables: { table: string; rows: number | null; at: string | null }[]
  imagesCached: number
  imagesReferenced: number
  lastFull: string | null
}

export async function getMirrorReport(): Promise<MirrorReport> {
  const meta = await getMirrorMeta()
  const tables: MirrorReport['tables'] = []
  for (const t of MIRROR_TABLES) {
    const rows = await loadTable(t)
    tables.push({ table: t, rows: rows ? rows.length : null, at: meta.tables[t] || null })
  }
  const urls = new Set<string>()
  for (const r of [...((await loadTable('products')) || []), ...((await loadTable('product_variants')) || [])]) {
    const u = r?.image_url
    if (typeof u === 'string' && u.includes('/storage/v1/object/public/')) urls.add(u)
  }
  let imagesCached = 0
  try {
    if (typeof caches !== 'undefined' && await caches.has(IMAGE_CACHE)) {
      const c = await caches.open(IMAGE_CACHE)
      for (const u of urls) if (await c.match(u)) imagesCached++
    }
  } catch {}
  return { tables, imagesCached, imagesReferenced: urls.size, lastFull: meta.last_full || null }
}

let started = false
export function startMirrorSync() {
  if (started || typeof window === 'undefined') return
  started = true
  // Stockage protégé : le navigateur n'efface pas la copie s'il manque de place
  if (isOfflineModeOn()) { try { (navigator as any).storage?.persist?.() } catch {} }
  const run = () => { refreshMirror().catch(() => {}) }
  // Après le chargement de la page (ne ralentit pas l'ouverture)
  setTimeout(run, 15_000)
  window.addEventListener('online', () => setTimeout(run, 20_000))
  window.addEventListener('ba9alino-writes-synced', () => setTimeout(() => refreshMirror(true).catch(() => {}), 3000))
  setInterval(run, 5 * 60 * 1000)
}
