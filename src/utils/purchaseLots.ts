// Stock restant par prix d'achat (lots), pour l'afficher à la caisse.
//
// On vend toujours le plus ancien d'abord : le stock restant appartient donc aux
// achats les plus récents. On part du stock actuel et on remonte les achats du
// plus récent au plus ancien jusqu'à l'avoir couvert. Un lot entièrement vendu
// n'apparaît plus. Si le stock dépasse les achats connus, le reste est un lot
// « sans facture » au coût moyen du produit.

import { purchaseBaseQuantity, type UnitType } from './units'

export interface PurchaseLineForLots {
  product_id?: string
  primary_variant_id?: string | null
  quantity?: number | string
  unit_price?: number | string
  line_total?: number | string
  base_quantity?: number | string | null
  unit_type?: string | null
  units_per_carton?: number | null
  weight_per_unit?: number | null
  packaging_mode?: string | null
}

export interface PurchaseForLots {
  purchase_date?: string | null
  created_at?: string | null
  status?: string | null
  items?: unknown
}

export interface PurchaseLot {
  /** Date de l'achat (null : stock sans facture d'achat connue). */
  date: string | null
  /** Coût d'une unité de stock (pièce, kilo ou litre). */
  unitCost: number
  /** Unités de stock encore en magasin pour ce prix. */
  remaining: number
}

const parseItems = (raw: unknown): PurchaseLineForLots[] => {
  if (Array.isArray(raw)) return raw as PurchaseLineForLots[]
  if (typeof raw === 'string') {
    try {
      const parsed = JSON.parse(raw)
      return Array.isArray(parsed) ? parsed : []
    } catch {
      return []
    }
  }
  return []
}

const lineBaseQuantity = (line: PurchaseLineForLots): number => {
  const recorded = Number(line.base_quantity)
  if (Number.isFinite(recorded) && recorded > 0) return recorded
  return purchaseBaseQuantity({
    quantity: Number(line.quantity) || 0,
    unit_type: (line.unit_type || 'kilo') as UnitType,
    units_per_carton: line.units_per_carton,
    weight_per_unit: line.weight_per_unit,
  })
}

export function computePurchaseLots(params: {
  stock: number
  productId: string
  primaryVariantId?: string | null
  purchases: PurchaseForLots[]
  /** Coût moyen du produit, pour le stock sans facture connue. */
  fallbackCost: number
}): PurchaseLot[] {
  const { productId, primaryVariantId, purchases, fallbackCost } = params
  let toCover = Math.max(0, Number(params.stock) || 0)
  if (toCover <= 0) return []

  const entries: Array<{ date: string; sortKey: string; unitCost: number; quantity: number }> = []
  for (const purchase of purchases) {
    if (purchase.status && purchase.status !== 'received') continue
    for (const line of parseItems(purchase.items)) {
      if (line.product_id !== productId) continue
      if (primaryVariantId && line.primary_variant_id && line.primary_variant_id !== primaryVariantId) continue
      const quantity = lineBaseQuantity(line)
      if (!(quantity > 0)) continue
      const total = Number(line.line_total) || (Number(line.unit_price) || 0) * (Number(line.quantity) || 0)
      entries.push({
        date: String(purchase.purchase_date || purchase.created_at || ''),
        sortKey: `${purchase.purchase_date || ''}|${purchase.created_at || ''}`,
        unitCost: total / quantity,
        quantity,
      })
    }
  }
  entries.sort((a, b) => (a.sortKey < b.sortKey ? 1 : a.sortKey > b.sortKey ? -1 : 0))

  const lots: PurchaseLot[] = []
  for (const entry of entries) {
    if (toCover <= 0) break
    const take = Math.min(toCover, entry.quantity)
    lots.push({ date: entry.date || null, unitCost: entry.unitCost, remaining: take })
    toCover -= take
  }
  if (toCover > 0.0001) lots.push({ date: null, unitCost: fallbackCost, remaining: toCover })

  // Du plus ancien (vendu en premier) au plus récent, en regroupant les achats
  // consécutifs au même prix.
  const ordered = lots.reverse()
  const merged: PurchaseLot[] = []
  for (const lot of ordered) {
    const last = merged[merged.length - 1]
    if (last && Math.abs(last.unitCost - lot.unitCost) < 0.005) {
      last.remaining += lot.remaining
      last.date = lot.date || last.date
    } else {
      merged.push({ ...lot })
    }
  }
  return merged.map(l => ({ ...l, remaining: Number(l.remaining.toFixed(3)), unitCost: Number(l.unitCost.toFixed(4)) }))
}

/**
 * Coût d'une unité de stock (pièce, kilo ou litre) au DERNIER achat reçu de
 * chaque produit : total de la ligne ÷ quantité ajoutée au stock.
 * Clés : `productId` et `productId:primaryVariantId`.
 */
export function lastBaseCosts(purchases: PurchaseForLots[]): Map<string, number> {
  const entries: Array<{ sortKey: string; keys: string[]; cost: number }> = []
  for (const purchase of purchases) {
    if (purchase.status && purchase.status !== 'received') continue
    const sortKey = `${purchase.purchase_date || ''}|${purchase.created_at || ''}`
    for (const line of parseItems(purchase.items)) {
      if (!line.product_id) continue
      const quantity = lineBaseQuantity(line)
      const total = Number(line.line_total) || (Number(line.unit_price) || 0) * (Number(line.quantity) || 0)
      if (!(quantity > 0) || !(total > 0)) continue
      const keys = [line.product_id]
      if (line.primary_variant_id) keys.push(`${line.product_id}:${line.primary_variant_id}`)
      entries.push({ sortKey, keys, cost: total / quantity })
    }
  }
  // Du plus récent au plus ancien : la première valeur rencontrée est retenue.
  entries.sort((a, b) => (a.sortKey < b.sortKey ? 1 : a.sortKey > b.sortKey ? -1 : 0))
  const out = new Map<string, number>()
  for (const e of entries) for (const k of e.keys) if (!out.has(k)) out.set(k, e.cost)
  return out
}
