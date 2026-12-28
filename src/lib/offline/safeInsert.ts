// AJOUTS SANS DOUBLON, pour toutes les pages.
//
// Chaque ligne ajoutée reçoit son identifiant sur l'appareil AVANT l'envoi. Si
// la connexion coupe après l'arrivée au serveur mais avant sa réponse, le même
// ajout est renvoyé avec le même identifiant : le serveur refuse la deuxième
// copie au lieu de créer une vente, une commande ou un paiement de plus.

import { newId } from './writeQueue'

// Tables dont la clé est `id` (uuid)
const TABLES = new Set([
  'invoices', 'orders', 'order_items', 'payments', 'returns', 'return_events',
  'purchases', 'purchase_payments', 'supplier_payments', 'clients', 'suppliers',
  'expenses', 'employee_transactions', 'visits', 'stock_transfers', 'stock_transfer_items',
])

export type PreparedInsert = { url: string; body: string; ids: string[] }

export function prepareInsert(url: string, method: string, headers: Headers, body: any): PreparedInsert | null {
  if (method !== 'POST' || typeof body !== 'string') return null
  const m = url.match(/\/rest\/v1\/([^/?]+)/)
  if (!m || !TABLES.has(m[1])) return null
  if ((headers.get('Prefer') || '').includes('resolution=')) return null // upsert
  let parsed: any
  try { parsed = JSON.parse(body) } catch { return null }
  const rows = Array.isArray(parsed) ? parsed : [parsed]
  if (!rows.length || rows.some(r => !r || typeof r !== 'object')) return null
  const withIds = rows.map(r => (r.id ? r : { ...r, id: newId() }))
  // Ajout de plusieurs lignes : la liste des colonnes doit contenir l'identifiant,
  // sinon le serveur l'ignore
  const u = new URL(url)
  const cols = u.searchParams.get('columns')
  if (cols && !cols.split(',').includes('"id"')) u.searchParams.set('columns', `${cols},"id"`)
  return {
    url: u.toString(),
    body: JSON.stringify(Array.isArray(parsed) ? withIds : withIds[0]),
    ids: withIds.map(r => String(r.id)),
  }
}

export const isDuplicateId = (status: number, text: string) => status === 409 && /_pkey/.test(text)

const wait = (ms: number) => new Promise(r => setTimeout(r, ms))

/** Envoie l'ajout ; après une coupure, le renvoie avec le même identifiant. */
export async function sendInsert(p: PreparedInsert, init: RequestInit | undefined, headers: Headers): Promise<Response> {
  for (let attempt = 0; ; attempt++) {
    let res: Response
    try {
      res = await fetch(p.url, { ...init, method: 'POST', headers, body: p.body })
    } catch (e: any) {
      if (attempt >= 2 || e?.name === 'AbortError' || navigator.onLine === false) throw e
      await wait(700 * (attempt + 1))
      continue
    }
    // Refusé au renvoi parce que le premier envoi était bien arrivé
    if (attempt > 0 && res.status === 409 && isDuplicateId(409, await res.clone().text())) {
      if (!(headers.get('Prefer') || '').includes('return=representation')) return new Response(null, { status: 201 })
      const g = new URL(p.url)
      g.searchParams.delete('columns')
      g.searchParams.set('id', `in.(${p.ids.join(',')})`)
      const h = new Headers(headers)
      h.delete('Prefer')
      h.delete('Content-Type')
      const got = await fetch(g.toString(), { headers: h })
      return got.ok ? new Response(await got.text(), { status: 201, headers: got.headers }) : got
    }
    return res
  }
}
