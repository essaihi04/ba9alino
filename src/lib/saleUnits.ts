// Enregistrement des unités de vente d'un produit (table `product_variants`).
// Partagé par la page Produits et la fenêtre produit ouverte depuis la caisse.

import { supabase } from './supabase'
import type { SaleUnitRow } from '../components/SaleUnitsEditor'
import { isBaseSaleUnit, isPackUnit, normalizeUnitType, tierPricesOf, unitLabel, type PriceTier } from '../utils/units'

interface PrimaryPrices extends Partial<Record<PriceTier, number>> {
  id?: string
  is_default?: boolean
}

export interface SaveSaleUnitsInput {
  productId: string
  rows: Array<SaleUnitRow & { alert_threshold?: number | null }>
  primaryVariants: PrimaryPrices[]
  /** Coût d'une pièce (ou d'un kilo), pour le prix d'achat d'une unité créée ici. */
  baseCost: number
}

const cleanBarcode = (value: unknown): string | null => {
  const s = String(value ?? '').trim()
  return s === '' ? null : s
}

/** Message d'erreur à afficher si une unité est incomplète, sinon null. */
export const validateSaleUnits = (rows: SaleUnitRow[]): string | null => {
  const pack = rows.find(r => isPackUnit(normalizeUnitType(r.unit_type)) && !(Number(r.quantity_contained) > 1))
  return pack ? `أدخل عدد الوحدات في ${unitLabel(pack.unit_type)}` : null
}

export async function saveSaleUnits({ productId, rows, primaryVariants, baseCost }: SaveSaleUnitsInput) {
  const defaultPrimary = primaryVariants.find(p => p.is_default) || primaryVariants[0]
  const primaryIds = new Set(primaryVariants.map(p => p.id).filter(Boolean))
  const primaryPricesFor = (primaryId?: string | null) =>
    tierPricesOf(primaryVariants.find(p => p.id && p.id === primaryId) || defaultPrimary)
  // L'unité de base suit le prix de son variant principal ; les autres unités
  // gardent les prix saisis (0 = la caisse calcule pièce × nombre).
  const siblingsOf = (row: SaleUnitRow) => rows.filter(r => (r.primary_variant_id || '') === (row.primary_variant_id || ''))
  const salePricesFor = (row: SaleUnitRow) =>
    isBaseSaleUnit(row.unit_type, siblingsOf(row)) ? primaryPricesFor(row.primary_variant_id) : tierPricesOf(row)

  const { data: existing, error: readError } = await supabase.from('product_variants').select('id').eq('product_id', productId)
  if (readError) throw readError

  // Unités retirées : désactivées, pas supprimées (historique des factures, stock).
  const keptIds = new Set(rows.map(r => r.id).filter(Boolean))
  const removed = (existing || []).map((v: any) => v.id as string).filter(id => !keptIds.has(id))
  if (removed.length > 0) {
    const { error } = await supabase.from('product_variants').update({ is_active: false, is_default: false }).in('id', removed)
    if (error) throw error
  }

  for (const row of rows.filter(r => r.id)) {
    const payload: Record<string, unknown> = {
      unit_type: normalizeUnitType(row.unit_type),
      quantity_contained: row.quantity_contained,
      primary_variant_id: row.primary_variant_id || null,
    }
    if (row.alert_threshold !== undefined) payload.alert_threshold = row.alert_threshold
    // Facteur de stock d'un carton / paquet / sac = nombre de pièces × facteur de
    // la pièce. Recalculé seulement quand un facteur est déjà enregistré pour ce
    // produit, pour ne pas changer le stock des produits qui n'en ont pas.
    const unit = normalizeUnitType(row.unit_type)
    if (isPackUnit(unit)) {
      const pieceRow = siblingsOf(row).find(r => normalizeUnitType(r.unit_type) === 'unit')
      const pieceFactor = Number((pieceRow as any)?.base_factor) > 0 ? Number((pieceRow as any).base_factor) : null
      if (pieceFactor || Number((row as any).base_factor) > 0) {
        payload.base_factor = (Number(row.quantity_contained) || 1) * (pieceFactor || 1)
      }
    }
    // Ancien schéma où les variants principaux sont une vue de cette table : leurs
    // prix sont déjà écrits par la passe « variants principaux ».
    if (!primaryIds.has(row.id)) {
      Object.assign(payload, salePricesFor(row), {
        variant_name: row.variant_name || unitLabel(row.unit_type),
        barcode: cleanBarcode(row.barcode),
        is_active: true,
      })
    }
    const { error } = await supabase.from('product_variants').update(payload).eq('id', row.id)
    if (error) throw new Error(`${unitLabel(row.unit_type)}: ${error.message}`)
  }

  const added = rows.filter(r => !r.id)
  if (added.length > 0) {
    const { error } = await supabase.from('product_variants').insert(
      added.map(row => {
        const unit = normalizeUnitType(row.unit_type)
        return {
          product_id: productId,
          primary_variant_id: row.primary_variant_id || null,
          variant_name: row.variant_name || unitLabel(unit),
          unit_type: unit,
          quantity_contained: row.quantity_contained || 1,
          barcode: cleanBarcode(row.barcode),
          ...salePricesFor(row),
          purchase_price: baseCost * (isPackUnit(unit) ? Number(row.quantity_contained) || 1 : 1),
          stock: 0,
          alert_threshold: row.alert_threshold ?? 10,
          is_active: true,
          is_default: false,
        }
      })
    )
    if (error) throw error
  }
}

/** Ligne vide pour une nouvelle unité de vente. */
export const newSaleUnitRow = (unitType: string, primaryVariantId?: string | null) => ({
  primary_variant_id: primaryVariantId || undefined,
  variant_name: unitLabel(unitType),
  unit_type: unitType,
  quantity_contained: isPackUnit(unitType) ? 0 : 1,
  barcode: null,
  purchase_price: 0,
  price_a: 0,
  price_b: 0,
  price_c: 0,
  price_d: 0,
  price_e: 0,
  stock: 0,
  alert_threshold: 10,
  is_active: true,
  is_default: false,
})
