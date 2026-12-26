// Unités de vente d'un produit, lues et enregistrées comme UN seul ensemble.
//
// `product_primary_variants` est une vue de `product_variants` : toute ligne
// (carton, kilo…) peut donc passer pour « la variante principale ». La fenêtre
// des unités n'affichait que les unités liées à une principale prise au hasard :
// un carton enregistré disparaissait, le kilo revenait, et les doublons
// s'accumulaient. Ici : une ligne par unité ; la ligne de l'unité de base est la
// principale, et toutes les unités (elle comprise) y sont rattachées.
import { supabase } from './supabase'
import { baseSaleUnit, isPackUnit, isPlainUnitName, normalizeUnitType, unitLabel, type TierPrices, PRICE_TIERS } from '../utils/units'

export interface UnitRow {
  id?: string
  primary_variant_id?: string | null
  variant_name?: string | null
  unit_type: string
  quantity_contained: number
  base_factor?: number | null
  barcode?: string | null
  is_default?: boolean | null
  created_at?: string | null
  [key: string]: any
}

const factorOf = (v: UnitRow) => (Number(v.base_factor) > 0 ? Number(v.base_factor) : 0)

/** Ligne principale (carte de la caisse) à laquelle une ligne est rattachée. */
const rootOf = (row: any, byId: Map<string, any>): string => {
  let current = row
  const seen = new Set<string>()
  while (!seen.has(current.id)) {
    seen.add(current.id)
    const parent = current.primary_variant_id ? byId.get(current.primary_variant_id) : null
    if (!parent || parent.id === current.id) return current.id
    current = parent
  }
  return [...seen].sort()[0]
}

export interface GroupedUnits<T> {
  /** Une ligne par unité de vente, unité de base comprise si elle est enregistrée. */
  rows: T[]
  /** Lignes en double, à arrêter à l'enregistrement. */
  duplicates: T[]
  /** Vraies variantes (goût, taille…) du même produit : jamais touchées ici. */
  others: T[]
}

/** Regroupe les lignes ACTIVES d'un produit. */
export function groupProductUnits<T extends UnitRow>(active: T[]): GroupedUnits<T> {
  const byId = new Map(active.map(v => [v.id as string, v]))
  const roots = active.filter(v => rootOf(v, byId) === v.id)
  const anchor = roots.find(r => r.is_default) || roots[0]
  const otherRoots = new Set(roots.filter(r => r !== anchor && !isPlainUnitName(r.variant_name)).map(r => r.id))
  const others = active.filter(v => otherRoots.has(rootOf(v, byId)))
  const mine = active.filter(v => !others.includes(v))

  // Ligne sans unité (« افتراضي ») : c'est la carte du produit, donc son unité de base
  const base = baseSaleUnit(mine.filter(v => v.unit_type))
  const groups = new Map<string, T[]>()
  for (const v of mine) {
    const unit = v.unit_type ? normalizeUnitType(v.unit_type) : base
    groups.set(unit, [...(groups.get(unit) || []), v])
  }

  const rows: T[] = []
  const duplicates: T[] = []
  for (const [unit, list] of groups) {
    const score = (v: T) => (v === anchor ? 4 : 0) + (factorOf(v) ? 2 : 0) + (v.is_default ? 1 : 0)
    const newest = (v: T) => (v.created_at ? new Date(v.created_at).getTime() : 0)
    // Carton / paquet / sac : le dernier saisi. Pièce / kilo : la ligne déjà utilisée.
    const sorted = [...list].sort((a, b) => isPackUnit(unit) ? newest(b) - newest(a) || score(b) - score(a) : score(b) - score(a) || newest(b) - newest(a))
    const [kept, ...rest] = sorted
    const merged = { ...kept, unit_type: unit, quantity_contained: isPackUnit(unit) ? Number(kept.quantity_contained) || 0 : 1 } as T
    if (!isPackUnit(unit) && !factorOf(merged)) {
      const withFactor = rest.find(factorOf)
      if (withFactor) merged.base_factor = withFactor.base_factor
    }
    if (!merged.barcode) merged.barcode = rest.find(r => r.barcode)?.barcode || null
    rows.push(merged)
    duplicates.push(...rest)
  }
  return { rows, duplicates, others }
}

const newId = () => {
  try { if (crypto.randomUUID) return crypto.randomUUID() } catch {}
  return 'xxxxxxxx-xxxx-4xxx-8xxx-xxxxxxxxxxxx'.replace(/x/g, () => Math.floor(Math.random() * 16).toString(16))
}

/** Enregistre les unités ; celles retirées sont arrêtées, pas supprimées (historique). */
export async function saveProductUnits({ productId, rows, others, basePrices, costOf }: {
  productId: string
  rows: UnitRow[]
  others: UnitRow[]
  basePrices: TierPrices
  /** Prix d'achat d'une unité ; null = laisser celui enregistré. */
  costOf: (row: UnitRow) => number | null
}) {
  const { data: existing, error: readError } = await supabase.from('product_variants').select('id, is_active, unit_type, quantity_contained, base_factor').eq('product_id', productId)
  if (readError) throw readError

  const base = baseSaleUnit(rows)
  const isBase = (r: UnitRow) => normalizeUnitType(r.unit_type) === base
  const list = rows.map(r => ({ row: r, id: r.id || newId() }))
  const main = list.find(x => isBase(x.row)) || null
  const before = new Map(((existing || []) as any[]).map(v => [v.id, v]))
  const pieceFactor = main && factorOf(main.row) ? factorOf(main.row) : 1

  // La ligne principale d'abord : les autres y sont rattachées
  for (const { row, id } of [...list].sort((a, b) => Number(isBase(b.row)) - Number(isBase(a.row)))) {
    const unit = normalizeUnitType(row.unit_type)
    const baseRow = isBase(row)
    const cost = costOf(row)
    const payload: Record<string, unknown> = {
      unit_type: unit,
      variant_name: baseRow && !isPlainUnitName(row.variant_name) ? row.variant_name : unitLabel(unit),
      quantity_contained: isPackUnit(unit) ? Number(row.quantity_contained) : 1,
      primary_variant_id: main?.id || null,
      barcode: String(row.barcode ?? '').trim() || null,
      is_active: true,
      is_default: baseRow,
    }
    for (const t of PRICE_TIERS) payload[t] = Number(baseRow ? basePrices[t] : row[t]) || 0
    if (cost !== null) payload.purchase_price = cost
    // Emballage dont le contenu n'a pas changé : son facteur de stock reste tel quel
    const old = row.id ? before.get(row.id) : null
    const sameContent = old && factorOf(old) > 0 && Number(old.quantity_contained) === Number(row.quantity_contained)
    if (isPackUnit(unit) && !sameContent && (factorOf(row) || pieceFactor !== 1)) payload.base_factor = Number((Number(row.quantity_contained) * pieceFactor).toFixed(6))
    if (!isPackUnit(unit) && factorOf(row)) payload.base_factor = factorOf(row)
    const { error } = row.id
      ? await supabase.from('product_variants').update(payload).eq('id', id)
      : await supabase.from('product_variants').insert({ id, product_id: productId, stock: 0, alert_threshold: 10, purchase_price: 0, ...payload })
    if (error) throw new Error(`${unitLabel(unit)}: ${error.message}`)
  }

  // En dernier : si un enregistrement échoue avant, aucune unité n'est perdue.
  // Détachées de la principale, sinon un achat les réactivait.
  const kept = new Set([...list.map(x => x.id), ...others.map(o => o.id)])
  const removed = ((existing || []) as any[]).filter(v => v.is_active !== false && !kept.has(v.id)).map(v => v.id)
  if (removed.length) {
    const { error } = await supabase.from('product_variants').update({ is_active: false, is_default: false, primary_variant_id: null }).in('id', removed)
    if (error) throw error
  }
}

/** Parmi les « principales » (la vue renvoie toutes les lignes), garde les vraies. */
export function onlyMainRows<T extends { id?: string }>(primaries: T[], activeVariants: Array<{ id?: string; primary_variant_id?: string | null }>): T[] {
  const byId = new Map<string, any>(activeVariants.filter(v => v.id).map(v => [v.id as string, v]))
  const main = primaries.filter(p => !p.id || !byId.has(p.id) || rootOf(byId.get(p.id), byId) === p.id)
  return main.length > 0 ? main : primaries
}

/**
 * Une seule carte par produit dans la caisse.
 *
 * Des lignes ont perdu leur ligne principale (supprimée ou arrêtée) : la caisse les
 * prenait pour des articles et montrait le produit deux fois. Seules restent des
 * cartes à part les vraies variantes : un nom à elles (goût, taille…) ou un autre
 * code-barres. Les unités de vente des cartes masquées passent sur la carte gardée.
 */
export function singleCardPerProduct(
  cards: any[],
  variants: any[],
  productOf: (productId: string) => any,
): { cards: any[]; extraUnits: Map<string, any[]> } {
  const extraUnits = new Map<string, any[]>()
  const byProduct = new Map<string, any[]>()
  for (const c of cards) byProduct.set(c.product_id, [...(byProduct.get(c.product_id) || []), c])
  const code = (c: any) => String(c.barcode || '').trim()
  const out: any[] = []

  for (const [productId, list] of byProduct) {
    if (list.length === 1) { out.push(list[0]); continue }
    const product = productOf(productId) || {}
    // Carte gardée : celle par défaut, sinon celle qui porte les prix de la fiche produit
    const samePrices = (c: any) => PRICE_TIERS.filter(t => Number(c[t] || 0) > 0 && Number(c[t]) === Number(product[t] || 0)).length
    const main = [...list].sort((a, b) => Number(!!b.is_default) - Number(!!a.is_default) || samePrices(b) - samePrices(a))[0]
    const isOther = (c: any) => c !== main && (!isPlainUnitName(c.variant_name) || (!!code(c) && !!code(main) && code(c) !== code(main)))
    const hidden = list.filter(c => c !== main && !isOther(c))
    out.push(hidden.length && !code(main) ? { ...main, barcode: hidden.map(code).find(Boolean) || main.barcode } : main, ...list.filter(isOther))
    if (!hidden.length) continue

    const mine = variants.filter(v => v.product_id === productId)
    const attached = mine.filter(v => v.primary_variant_id === main.id)
    const current = attached.length ? attached : mine.filter(v => !v.primary_variant_id)
    const units = new Set([...current, ...mine.filter(v => v.id === main.id)].map(v => normalizeUnitType(v.unit_type)))
    const hiddenIds = new Set(hidden.map(c => c.id))
    const extra: any[] = []
    for (const v of mine) {
      const unit = normalizeUnitType(v.unit_type)
      if (units.has(unit) || !(hiddenIds.has(v.id) || hiddenIds.has(v.primary_variant_id))) continue
      // Emballage au prix d'une seule unité : la fiche mélange deux prix, son prix
      // serait recalculé de travers. Mieux vaut ne pas le proposer.
      const price = (row: any, t: string) => Number(row[t] || 0)
      if (isPackUnit(unit) && PRICE_TIERS.some(t => price(v, t) > 0 && price(v, t) <= (price(main, t) || price(product, t)))) continue
      units.add(unit)
      extra.push(v)
    }
    if (extra.length) extraUnits.set(main.id, [...current, ...extra])
  }
  return { cards: out, extraUnits }
}
