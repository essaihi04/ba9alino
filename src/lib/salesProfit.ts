// Coût d'achat des lignes vendues — règle commune au rapport des ventes et au
// tableau de bord (avant : le tableau de bord affichait 30 % fixe des ventes).
import { supabase } from './supabase'

const num = (v: any) => {
  const n = Number(v)
  return Number.isFinite(n) ? n : 0
}

export type SalesCosts = { products: Map<string, any>; variants: Map<string, any[]> }

export async function loadSalesCosts(productIds: string[]): Promise<SalesCosts> {
  const products = new Map<string, any>()
  const variants = new Map<string, any[]>()
  const parts: string[][] = []
  for (let i = 0; i < productIds.length; i += 150) parts.push(productIds.slice(i, i + 150))
  const results = await Promise.all(parts.map(part => Promise.all([
    supabase.from('products').select('id, cost_price, name_ar').in('id', part),
    supabase.from('product_variants').select('id, product_id, primary_variant_id, unit_type, quantity_contained, purchase_price, is_default').in('product_id', part),
  ])))
  for (const [pRes, vRes] of results) {
    for (const p of pRes.data || []) products.set(String((p as any).id), p)
    for (const v of vRes.data || []) {
      const k = String((v as any).product_id)
      const list = variants.get(k)
      if (list) list.push(v); else variants.set(k, [v])
    }
  }
  return { products, variants }
}

// Coût unitaire d'une ligne vendue (null si inconnu)
export function unitCostOf(costs: SalesCosts | null, it: any): number | null {
  if (!costs) return null
  const pid = String(it?.product_id || '')
  const unitType = String(it?.unit_type || 'unit')
  const pvid = String(it?.primary_variant_id || '')
  const vlist = costs.variants.get(pid) || []
  const scoped = pvid ? vlist.filter(v => String(v.primary_variant_id || '') === pvid) : vlist
  const sameUnit = (scoped.length ? scoped : vlist).find(v => String(v.unit_type || 'unit') === unitType)
  if (sameUnit && num(sameUnit.purchase_price) > 0) return num(sameUnit.purchase_price)
  const productCost = num(costs.products.get(pid)?.cost_price)
  if (productCost > 0) {
    if (unitType === 'carton') {
      const carton = (scoped.length ? scoped : vlist).find(v => v.unit_type === 'carton')
      const qc = num(carton?.quantity_contained)
      return qc > 0 ? productCost * qc : null
    }
    return productCost
  }
  return null
}

export const lineTotalOf = (it: any) => num(it?.total ?? it?.line_total ?? num(it?.quantity) * num(it?.unit_price))

// Part de chaque ligne réellement facturée : la remise globale de la facture
// réduit le chiffre (et donc la marge) de chaque ligne ; jamais > 1 (la TVA
// n'est pas une marge).
export function invoiceLineFactor(inv: any): number {
  const items = Array.isArray(inv?.items) ? inv.items : []
  const lines = items.reduce((s: number, it: any) => s + lineTotalOf(it), 0)
  const total = num(inv?.total_amount)
  if (lines <= 0 || total <= 0) return 1
  return Math.min(1, total / lines)
}

// Bénéfice d'une liste de factures (lignes au coût connu uniquement)
export function salesProfit(invoices: any[], costs: SalesCosts | null) {
  let profit = 0, linesWithoutCost = 0
  for (const inv of invoices) {
    const f = invoiceLineFactor(inv)
    for (const it of (Array.isArray(inv?.items) ? inv.items : [])) {
      const uc = unitCostOf(costs, it)
      if (uc == null) { linesWithoutCost += 1; continue }
      profit += lineTotalOf(it) * f - uc * num(it.quantity)
    }
  }
  return { profit, linesWithoutCost }
}

// Date locale AAAA-MM-JJ (toISOString() donne la date UTC : décalée d'un jour
// autour de minuit au Maroc)
export const localDay = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
