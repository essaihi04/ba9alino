// Prix d'un produit : UNE règle pour l'écrire partout où il est lu.
//
// Le même prix est enregistré à deux endroits : `products.price_*` (page Produits,
// commercial) et la ligne principale du produit dans `product_variants` (caisse).
// La page Produits et la caisse n'écrivaient pas les mêmes, et la page Produits
// recopiait le prix de la pièce sur la ligne du kilo.
import { supabase } from './supabase'
import { baseSaleUnit, normalizeUnitType, PRICE_TIERS, tierPricesOf, type PriceTier } from '../utils/units'

export interface PriceRow {
  id: string
  primary_variant_id?: string | null
  unit_type?: string | null
  is_default?: boolean | null
  [key: string]: any
}

export interface ProductPriceRows {
  /** Ligne lue par la caisse pour le prix du produit. */
  main: PriceRow | null
  /** Lignes qui portent le prix du produit (la principale et celles de la même unité). */
  baseIds: string[]
  /**
   * La ligne principale porte le prix d'une AUTRE unité que la fiche (kilo à 95
   * et pièce de 200 g à 19) : recopier un prix sur l'autre serait faux.
   */
  mixed: boolean
}

export function productPriceRows(product: Partial<Record<PriceTier, unknown>>, activeRows: PriceRow[]): ProductPriceRows {
  const rows = [...activeRows].sort((a, b) => String(a.id).localeCompare(String(b.id)))
  const ids = new Set(rows.map(r => r.id))
  const hasParent = (r: PriceRow) => Boolean(r.primary_variant_id) && r.primary_variant_id !== r.id && ids.has(r.primary_variant_id as string)
  const roots = rows.filter(r => !hasParent(r))
  const main = roots.find(r => r.is_default) || roots[0] || rows.find(r => r.is_default) || rows[0] || null
  if (!main) return { main: null, baseIds: [], mixed: false }

  const group = rows.filter(r => r === main || r.primary_variant_id === main.id)
  const base = baseSaleUnit(group.filter(r => r.unit_type))
  // Ligne sans unité (« افتراضي ») : c'est la carte du produit, donc son unité de base
  const mainIsBase = !main.unit_type || normalizeUnitType(main.unit_type) === base
  const own = tierPricesOf(product)
  const mainPrices = tierPricesOf(main as any)
  const mixed = !mainIsBase && PRICE_TIERS.some(t => {
    if (!(own[t] > 0) || !(mainPrices[t] > 0)) return false
    const ratio = mainPrices[t] / own[t]
    return ratio > 1.5 || ratio < 1 / 1.5
  })
  const baseIds = group
    .filter(r => (r === main ? !mixed : Boolean(r.unit_type) && normalizeUnitType(r.unit_type) === base))
    .map(r => r.id)
  return { main, baseIds, mixed }
}

export async function loadProductPriceRows(productId: string): Promise<ProductPriceRows> {
  const [productRes, rowsRes] = await Promise.all([
    supabase.from('products').select('price_a, price_b, price_c, price_d, price_e').eq('id', productId).maybeSingle(),
    supabase.from('product_variants')
      .select('id, primary_variant_id, unit_type, is_default, price_a, price_b, price_c, price_d, price_e')
      .eq('product_id', productId).eq('is_active', true),
  ])
  if (productRes.error) throw productRes.error
  if (rowsRes.error) throw rowsRes.error
  return productPriceRows((productRes.data || {}) as any, (rowsRes.data || []) as any)
}

/** Écrit un prix de la page Produits partout où la caisse et le commercial le lisent. */
export async function saveProductPrice(productId: string, field: PriceTier, price: number): Promise<{ mixed: boolean }> {
  const { baseIds, mixed } = await loadProductPriceRows(productId)
  const { data, error } = await supabase.from('products').update({ [field]: price }).eq('id', productId).select('id')
  if (error) throw error
  if (!data || data.length === 0) throw new Error('0 ligne mise à jour (permissions)')
  if (baseIds.length > 0) {
    const res = await supabase.from('product_variants').update({ [field]: price }).in('id', baseIds).select('id')
    if (res.error) throw res.error
    if (!res.data || res.data.length === 0) throw new Error('0 ligne mise à jour (permissions)')
  }
  return { mixed }
}
