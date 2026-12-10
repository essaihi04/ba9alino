// Façon d'acheter un produit (colonne products.purchase_setup) : unité d'achat,
// contenu et prix d'achat. Saisie dans la fiche produit, mise à jour à chaque
// achat, et utilisée pour pré-remplir la page Achats.
import { supabase } from './supabase'
import { isBulkUnit, isPackUnit, normalizeRememberedUnit, type RememberedPurchaseUnit } from '../utils/units'

export type PurchaseSetup = RememberedPurchaseUnit

export const readPurchaseSetup = (raw: unknown): PurchaseSetup | null => normalizeRememberedUnit(raw)

/** Unités de stock (pièces, kilos) contenues dans une unité d'achat. */
export const setupContent = (setup: PurchaseSetup): number => {
  if (isPackUnit(setup.unit_type)) return (Number(setup.units_per_carton) || 1) * (Number(setup.weight_per_unit) || 1)
  return 1
}

/** Coût d'une unité de stock (pièce, kilo, litre) d'après la façon d'acheter. */
export const setupBaseCost = (setup: PurchaseSetup | null): number => {
  if (!setup || !(Number(setup.unit_price) > 0)) return 0
  return Number(setup.unit_price) / setupContent(setup)
}

/** Unités de vente à créer pour vendre comme on achète (carton de N, sac de W kg…). */
export const setupSaleUnits = (setup: PurchaseSetup | null): Array<{ unit: string; content: number }> => {
  if (!setup) return []
  if (isPackUnit(setup.unit_type) && Number(setup.units_per_carton) > 1) {
    return [{ unit: setup.unit_type, content: Number(setup.units_per_carton) }]
  }
  if (isBulkUnit(setup.unit_type)) {
    const out = [{ unit: setup.unit_type, content: 1 }]
    if (setup.packaging_mode === 'sachet' && Number(setup.weight_per_unit) > 1) out.push({ unit: 'sac', content: Number(setup.weight_per_unit) })
    return out
  }
  return []
}

const missingColumn = (error: any) => {
  const msg = String(error?.message || '')
  return error?.code === '42703' || error?.code === 'PGRST204' || msg.includes('purchase_setup')
}

export async function loadPurchaseSetup(productId: string): Promise<PurchaseSetup | null> {
  const { data, error } = await supabase.from('products').select('purchase_setup').eq('id', productId).maybeSingle()
  if (error) return null
  return readPurchaseSetup((data as any)?.purchase_setup)
}

/** Enregistre la façon d'acheter ; sans effet si la colonne n'existe pas encore. */
export async function savePurchaseSetup(productId: string, setup: PurchaseSetup | null): Promise<void> {
  if (!productId) return
  const { error } = await supabase.from('products').update({ purchase_setup: setup }).eq('id', productId)
  if (error && !missingColumn(error)) throw error
}
