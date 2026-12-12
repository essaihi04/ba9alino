// Répond à une lecture PostgREST (GET /rest/v1/<table>?...) à partir de la
// COPIE LOCALE des tables (mirror), quand le serveur est injoignable.
// Gère : select (colonnes, alias, « * », liaisons client:clients(...),
// payments(...), !inner, !fk), filtres (eq, neq, gt, gte, lt, lte, in, is,
// like, ilike, not.*, or=(...), and=(...)), order, limit, offset, comptage,
// objet seul (single / maybeSingle).
// Toute syntaxe inconnue => null (on n'invente pas de résultat).

type Row = Record<string, any>
export type TableSource = (table: string) => Promise<Row[] | null>

class Unsupported extends Error {}

// ---- select ------------------------------------------------------------------
type SelItem =
  | { kind: 'star' }
  | { kind: 'col'; name: string; alias: string }
  | { kind: 'embed'; table: string; alias: string; hint: string | null; inner: boolean; items: SelItem[] }

function splitTop(s: string): string[] {
  const out: string[] = []
  let depth = 0, cur = '', quote = false
  for (const ch of s) {
    if (ch === '"') quote = !quote
    if (!quote && ch === '(') depth++
    if (!quote && ch === ')') depth--
    if (!quote && ch === ',' && depth === 0) { out.push(cur); cur = ''; continue }
    cur += ch
  }
  if (cur.trim()) out.push(cur)
  return out.map(x => x.trim()).filter(Boolean)
}

function parseSelect(s: string): SelItem[] {
  return splitTop(s.replace(/\s+/g, '')).map(part => {
    if (part === '*') return { kind: 'star' } as SelItem
    const paren = part.indexOf('(')
    if (paren >= 0) {
      if (!part.endsWith(')')) throw new Unsupported(part)
      let head = part.slice(0, paren)
      const inner = part.slice(paren + 1, -1)
      let alias = ''
      const colon = head.indexOf(':')
      if (colon >= 0) { alias = head.slice(0, colon); head = head.slice(colon + 1) }
      const bits = head.split('!')
      const table = bits[0]
      let hint: string | null = null
      let isInner = false
      for (const b of bits.slice(1)) {
        if (b === 'inner') isInner = true
        else if (b === 'left') { /* défaut */ }
        else hint = b
      }
      return { kind: 'embed', table, alias: alias || table, hint, inner: isInner, items: parseSelect(inner) } as SelItem
    }
    if (part.includes('->') || /\b(count|sum|avg|min|max)\(/.test(part)) throw new Unsupported(part)
    let name = part, alias = ''
    const colon = part.indexOf(':')
    if (colon >= 0) { alias = part.slice(0, colon); name = part.slice(colon + 1) }
    name = name.replace(/::\w+$/, '')
    return { kind: 'col', name, alias: alias || name } as SelItem
  })
}

// ---- filtres -----------------------------------------------------------------
type Cond = { col: string; op: string; neg: boolean; val: string } | { logic: 'or' | 'and'; neg: boolean; items: Cond[] }

const OPS = new Set(['eq', 'neq', 'gt', 'gte', 'lt', 'lte', 'in', 'is', 'like', 'ilike', 'cs', 'cd', 'fts', 'plfts', 'phfts', 'wfts', 'ov', 'match', 'imatch', 'isdistinct'])

function parseOpVal(col: string, s: string): Cond {
  let neg = false
  if (s.startsWith('not.')) { neg = true; s = s.slice(4) }
  const i = s.indexOf('.')
  if (i < 0) throw new Unsupported(s)
  const op = s.slice(0, i)
  if (!OPS.has(op) || ['cs', 'cd', 'fts', 'plfts', 'phfts', 'wfts', 'ov', 'match', 'imatch', 'isdistinct'].includes(op)) throw new Unsupported(op)
  return { col, op, neg, val: s.slice(i + 1) }
}

function parseLogic(logic: 'or' | 'and', neg: boolean, body: string): Cond {
  const inner = body.replace(/^\(|\)$/g, '')
  const items = splitTop(inner).map(part => {
    const m = part.match(/^(not\.)?(or|and)\((.*)\)$/)
    if (m) return parseLogic(m[2] as any, !!m[1], `(${m[3]})`)
    const i = part.indexOf('.')
    if (i < 0) throw new Unsupported(part)
    return parseOpVal(part.slice(0, i), part.slice(i + 1))
  })
  return { logic, neg, items }
}

function unquote(v: string) { return v.replace(/^"(.*)"$/, '$1') }

function cmp(a: any, b: string): number {
  if (a === null || a === undefined) return NaN
  if (typeof a === 'number' || (typeof a === 'string' && a.trim() !== '' && !isNaN(Number(a)) && b.trim() !== '' && !isNaN(Number(b)))) {
    const na = Number(a), nb = Number(b)
    if (!isNaN(na) && !isNaN(nb)) return na - nb
  }
  const sa = String(a), sb = b
  // Dates / horodatages : comparaison sur l'instant
  if (/^\d{4}-\d{2}-\d{2}/.test(sa) && /^\d{4}-\d{2}-\d{2}/.test(sb)) {
    const ta = Date.parse(sa.length === 10 ? sa + 'T00:00:00' : sa)
    const tb = Date.parse(sb.length === 10 ? sb + 'T00:00:00' : sb)
    if (!isNaN(ta) && !isNaN(tb)) return ta - tb
  }
  return sa < sb ? -1 : sa > sb ? 1 : 0
}

function likeRe(pattern: string, ci: boolean) {
  const esc = unquote(pattern).replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/[*%]/g, '.*').replace(/_/g, '.')
  return new RegExp('^' + esc + '$', ci ? 'is' : 's')
}

function test(row: Row, c: Cond): boolean {
  if ('logic' in c) {
    const r = c.logic === 'or' ? c.items.some(i => test(row, i)) : c.items.every(i => test(row, i))
    return c.neg ? !r : r
  }
  const v = row[c.col]
  let r: boolean
  switch (c.op) {
    case 'eq': r = v !== null && v !== undefined && (String(v) === unquote(c.val) || cmp(v, unquote(c.val)) === 0); break
    case 'neq': r = v !== null && v !== undefined && !(String(v) === unquote(c.val) || cmp(v, unquote(c.val)) === 0); break
    case 'gt': r = cmp(v, unquote(c.val)) > 0; break
    case 'gte': r = cmp(v, unquote(c.val)) >= 0; break
    case 'lt': r = cmp(v, unquote(c.val)) < 0; break
    case 'lte': r = cmp(v, unquote(c.val)) <= 0; break
    case 'is': {
      const t = c.val.toLowerCase()
      r = t === 'null' ? v === null || v === undefined : t === 'true' ? v === true : t === 'false' ? v === false : t === 'unknown' ? v == null : false
      break
    }
    case 'in': {
      const list = splitTop(c.val.replace(/^\(|\)$/g, '')).map(unquote)
      r = v !== null && v !== undefined && list.includes(String(v))
      break
    }
    case 'like': r = v != null && likeRe(c.val, false).test(String(v)); break
    case 'ilike': r = v != null && likeRe(c.val, true).test(String(v)); break
    default: throw new Unsupported(c.op)
  }
  return c.neg ? !r : r
}

// ---- liaisons entre tables -----------------------------------------------------
const singular = (t: string) => t.endsWith('ies') ? t.slice(0, -3) + 'y' : t.endsWith('ses') ? t.slice(0, -2) : t.endsWith('s') ? t.slice(0, -1) : t

type Link = { kind: 'one'; parentCol: string } | { kind: 'many'; childCol: string }

function resolveLink(parentTable: string, parentRows: Row[], embed: { table: string; hint: string | null }, childRows: Row[]): Link {
  const sample = parentRows.find(Boolean) || {}
  const childSample = childRows.find(Boolean) || {}
  const has = (o: Row, k: string) => Object.prototype.hasOwnProperty.call(o, k)
  if (embed.hint) {
    // Indice : nom de colonne (client_id) ou de contrainte (orders_client_id_fkey)
    const h = embed.hint.replace(/_fkey$/, '')
    const candidates = [embed.hint, h, h.replace(new RegExp(`^${parentTable}_`), ''), h.replace(new RegExp(`^${embed.table}_`), '')]
    for (const c of candidates) if (has(sample, c)) return { kind: 'one', parentCol: c }
    for (const c of candidates) if (has(childSample, c)) return { kind: 'many', childCol: c }
  }
  const oneCol = `${singular(embed.table)}_id`
  if (has(sample, oneCol)) return { kind: 'one', parentCol: oneCol }
  const manyCol = `${singular(parentTable)}_id`
  if (has(childSample, manyCol)) return { kind: 'many', childCol: manyCol }
// Dernier recours : colonne *_id du parent dont les valeurs sont des ids de la table liée
  const ids = new Set(childRows.map(r => String(r.id)))
  for (const k of Object.keys(sample)) {
    if (!k.endsWith('_id')) continue
    if (parentRows.some(r => r[k] != null && ids.has(String(r[k])))) return { kind: 'one', parentCol: k }
  }
  return { kind: 'many', childCol: manyCol }
}

// ---- projection ----------------------------------------------------------------
async function project(
  table: string,
  rows: Row[],
  items: SelItem[],
  source: TableSource,
  embedFilters: Map<string, Cond[]>,
  path: string,
): Promise<Row[]> {
  let result = rows.map(r => {
    const o: Row = {}
    for (const it of items) {
      if (it.kind === 'star') Object.assign(o, r)
      else if (it.kind === 'col') o[it.alias] = r[it.name] === undefined ? null : r[it.name]
    }
    return o
  })
  for (const it of items) {
    if (it.kind !== 'embed') continue
    const child = await source(it.table)
    if (!child) throw new Unsupported(`table ${it.table}`)
    const link = resolveLink(table, rows, it, child)
    const subPath = path ? `${path}.${it.alias}` : it.alias
    const conds = embedFilters.get(subPath) || embedFilters.get(path ? `${path}.${it.table}` : it.table) || []
    const filtered = conds.length ? child.filter(r => conds.every(c => test(r, c))) : child
    if (link.kind === 'one') {
      const byId = new Map(filtered.map(r => [String(r.id), r]))
      const keep: boolean[] = []
      for (let i = 0; i < rows.length; i++) {
        const target = rows[i][link.parentCol] == null ? undefined : byId.get(String(rows[i][link.parentCol]))
        const proj = target ? (await project(it.table, [target], it.items, source, embedFilters, subPath))[0] : null
        result[i][it.alias] = proj
        keep.push(!it.inner || !!proj)
      }
      if (it.inner) { result = result.filter((_, i) => keep[i]); rows = rows.filter((_, i) => keep[i]) }
    } else {
      const byParent = new Map<string, Row[]>()
      for (const r of filtered) {
        const k = r[link.childCol]
        if (k == null) continue
        const arr = byParent.get(String(k))
        if (arr) arr.push(r)
        else byParent.set(String(k), [r])
      }
      const keep: boolean[] = []
      for (let i = 0; i < rows.length; i++) {
        const kids = byParent.get(String(rows[i].id)) || []
        result[i][it.alias] = await project(it.table, kids, it.items, source, embedFilters, subPath)
        keep.push(!it.inner || kids.length > 0)
      }
      if (it.inner) { result = result.filter((_, i) => keep[i]); rows = rows.filter((_, i) => keep[i]) }
    }
  }
  return result
}

// ---- tri -----------------------------------------------------------------------
function sortRows(rows: Row[], order: string) {
  const keys = splitTop(order).map(p => {
    const bits = p.split('.')
    const col = bits[0]
    if (col.includes('(') || col.includes('->')) throw new Unsupported(p)
    const desc = bits.includes('desc')
    const nullsFirst = bits.includes('nullsfirst') ? true : bits.includes('nullslast') ? false : desc
    return { col, desc, nullsFirst }
  })
  return [...rows].sort((a, b) => {
    for (const k of keys) {
      const va = a[k.col], vb = b[k.col]
      const na = va === null || va === undefined, nb = vb === null || vb === undefined
      if (na && nb) continue
      if (na) return k.nullsFirst ? -1 : 1
      if (nb) return k.nullsFirst ? 1 : -1
      let c = cmp(va, String(vb))
      if (isNaN(c)) c = String(va).localeCompare(String(vb))
      if (c !== 0) return k.desc ? -c : c
    }
    return 0
  })
}

// ---- point d'entrée ------------------------------------------------------------
export async function runLocalQuery(
  url: string,
  method: string,
  accept: string,
  prefer: string,
  source: TableSource,
): Promise<Response | null> {
  try {
    const u = new URL(url)
    const m = u.pathname.match(/\/rest\/v1\/([^/]+)$/)
    if (!m || m[1] === 'rpc') return null
    const table = decodeURIComponent(m[1])
    const base = await source(table)
    if (!base) return null

    const conds: Cond[] = []
    const embedFilters = new Map<string, Cond[]>()
    let select = '*', order = '', limit: number | null = null, offset = 0
    for (const [k, v] of u.searchParams.entries()) {
      if (k.startsWith('__')) continue
      if (k === 'select') { select = v; continue }
      if (k === 'order') { order = v; continue }
      if (k === 'limit') { limit = Number(v); continue }
      if (k === 'offset') { offset = Number(v); continue }
      if (k === 'columns' || k === 'on_conflict') continue
      if (k.endsWith('.order') || k.endsWith('.limit') || k.endsWith('.offset')) continue // tri / limite des liaisons : ignorés
      const lm = k.match(/^(.*\.)?(not\.)?(or|and)$/)
      if (lm) {
        if (lm[1]) throw new Unsupported(k)
        conds.push(parseLogic(lm[3] as any, !!lm[2], v))
        continue
      }
      const dot = k.lastIndexOf('.')
      if (dot >= 0) {
        // Filtre sur une liaison : client.company_name_ar=ilike.*x*
        const path = k.slice(0, dot)
        const arr = embedFilters.get(path) || []
        arr.push(parseOpVal(k.slice(dot + 1), v))
        embedFilters.set(path, arr)
        continue
      }
      conds.push(parseOpVal(k, v))
    }

    let rows = conds.length ? base.filter(r => conds.every(c => test(r, c))) : [...base]
    if (order) rows = sortRows(rows, order)
    const items = parseSelect(select)
    // Les filtres sur liaison sans !inner ne retirent pas de lignes : on projette d'abord
    let projected = await project(table, rows, items, source, embedFilters, '')
    const total = projected.length
    if (offset) projected = projected.slice(offset)
    if (limit !== null && !isNaN(limit)) projected = projected.slice(0, limit)

    const headers: Record<string, string> = {
      'Content-Type': 'application/json; charset=utf-8',
      'x-ba9alino-local': '1',
    }
    if (/count=(exact|planned|estimated)/.test(prefer)) {
      headers['Content-Range'] = projected.length ? `${offset}-${offset + projected.length - 1}/${total}` : `*/${total}`
    }
    if (method === 'HEAD') return new Response(null, { status: 200, headers })
    if (accept.includes('vnd.pgrst.object')) {
      if (projected.length !== 1) {
        return new Response(JSON.stringify({
          code: 'PGRST116',
          message: 'JSON object requested, multiple (or no) rows returned',
          details: `The result contains ${projected.length} rows`,
          hint: null,
        }), { status: 406, headers: { 'Content-Type': 'application/json' } })
      }
      return new Response(JSON.stringify(projected[0]), { status: 200, headers: { ...headers, 'Content-Type': 'application/vnd.pgrst.object+json; charset=utf-8' } })
    }
    return new Response(JSON.stringify(projected), { status: 200, headers })
  } catch (e) {
    if (!(e instanceof Unsupported)) console.warn('[offline] lecture locale impossible', url, e)
    return null
  }
}
