// Stock unifié : UNE seule source (warehouse_stock, quantité par dépôt en unité
// de base). products.stock = total de tous les dépôts, recalculé par la base.
// Toute modification passe par les fonctions SQL de
// database-migrations/2026-12-09_unified_stock.sql (addition atomique +
// journal stock_movements). Ne plus écrire products.stock / stock /
// product_variants.stock à la main.
import { supabase } from './supabase'

export type StockLine = { product_id: string; warehouse_id?: string | null; quantity: number }

const isUuid = (v: any) => typeof v === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v)

function clean(lines: StockLine[]): StockLine[] {
  return (lines || [])
    .filter(l => isUuid(l?.product_id) && Number.isFinite(Number(l.quantity)))
    .map(l => ({ product_id: l.product_id, warehouse_id: isUuid(l.warehouse_id) ? l.warehouse_id : null, quantity: Number(l.quantity) }))
}

function explain(error: any): Error {
  const code = String(error?.code || '')
  const msg = String(error?.message || error || '')
  if (code === 'PGRST202' || code === '42883' || /could not find the function/i.test(msg)) {
    return new Error('Mise à jour du stock impossible : la migration 2026-12-09_unified_stock.sql n\'est pas encore installée sur la base.')
  }
  return new Error(`Mise à jour du stock impossible : ${msg}`)
}

/**
 * Aligne le stock sur un document (achat, facture...). Idempotent : on donne ce
 * que le document DOIT avoir apporté au stock maintenant (entrée +, sortie -),
 * la base applique seulement la différence avec ce qu'il a déjà apporté.
 * - création / modification / changement de statut : targets = lignes actuelles
 * - suppression / annulation : targets = []
 * - baseline : apport d'origine d'un document créé AVANT le journal (ses
 *   anciennes lignes) ; ignoré si le journal connaît déjà le document.
 */
export async function syncReferenceStock(params: {
  referenceType: 'purchase' | 'invoice' | string
  referenceId: string
  type: 'purchase' | 'sale' | 'adjustment' | 'return' | string
  targets: StockLine[]
  baseline?: StockLine[]
  note?: string
}) {
  const { data, error } = await supabase.rpc('sync_reference_stock', {
    p_reference_type: params.referenceType,
    p_reference_id: String(params.referenceId),
    p_type: params.type,
    p_targets: clean(params.targets),
    p_baseline: clean(params.baseline || []),
    p_note: params.note ?? null,
  })
  if (error) throw explain(error)
  return data
}

/** Ajoute (delta > 0) ou retire (delta < 0) du stock d'un dépôt. */
export async function applyStockMovement(params: {
  productId: string
  warehouseId?: string | null
  delta: number
  type?: string
  referenceType?: string
  referenceId?: string
  note?: string
}): Promise<number> {
  const { data, error } = await supabase.rpc('apply_stock_movement', {
    p_product_id: params.productId,
    p_warehouse_id: params.warehouseId || null,
    p_delta: Number(params.delta) || 0,
    p_type: params.type || 'adjustment',
    p_reference_type: params.referenceType ?? 'manual',
    p_reference_id: params.referenceId ?? null,
    p_note: params.note ?? null,
  })
  if (error) throw explain(error)
  return Number(data) || 0
}

/** Inventaire : fixe le stock d'un dépôt à une valeur (calcul fait en base). */
export async function setStockLevel(productId: string, warehouseId: string | null | undefined, quantity: number, note?: string): Promise<number> {
  const { data, error } = await supabase.rpc('set_stock_level', {
    p_product_id: productId,
    p_warehouse_id: warehouseId || null,
    p_quantity: Number(quantity) || 0,
    p_note: note ?? null,
  })
  if (error) throw explain(error)
  return Number(data) || 0
}

/** Quantité en unité de base d'une ligne d'achat. */
export const purchaseLineBaseQty = (item: any) => Number(item?.base_quantity ?? item?.quantity ?? 0) || 0

/** Apport au stock d'un achat : seulement s'il est « reçu ». */
export function purchaseStockLines(items: any[], status: string | null | undefined, warehouseId: string | null | undefined): StockLine[] {
  if (status !== 'received') return []
  return (items || []).map(it => ({ product_id: it?.product_id, warehouse_id: warehouseId || null, quantity: purchaseLineBaseQty(it) }))
}

/** Total en stock par produit (tous dépôts, ou un dépôt). */
export async function fetchStockTotals(productIds?: string[], warehouseId?: string | null): Promise<Record<string, number>> {
  const out: Record<string, number> = {}
  const ids = (productIds || []).filter(isUuid)
  const chunks: (string[] | null)[] = ids.length ? [] : [null]
  for (let i = 0; i < ids.length; i += 200) chunks.push(ids.slice(i, i + 200))
  for (const chunk of chunks) {
    let from = 0
    for (;;) {
      let q = supabase.from('warehouse_stock').select('product_id, quantity').range(from, from + 999)
      if (chunk) q = q.in('product_id', chunk)
      if (warehouseId) q = q.eq('warehouse_id', warehouseId)
      const { data, error } = await q
      if (error) throw error
      for (const r of data || []) out[(r as any).product_id] = (out[(r as any).product_id] || 0) + (Number((r as any).quantity) || 0)
      if (!data || data.length < 1000) break
      from += 1000
    }
  }
  return out
}

/**
 * Création / réactivation d'un produit avec un stock saisi : amène le TOTAL
 * (tous dépôts) à `quantity` en ajustant le dépôt par défaut.
 */
export async function setProductTotalStock(productId: string, quantity: number, note = 'stock initial (fiche produit)') {
  const target = Number(quantity) || 0
  if (!isUuid(productId)) return
  const current = (await fetchStockTotals([productId]))[productId] || 0
  const delta = target - current
  if (Math.abs(delta) < 1e-9) return
  await applyStockMovement({ productId, delta, type: 'adjustment', referenceType: 'manual', note })
}
