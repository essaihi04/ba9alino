// Fiches qui mélangent deux prix : gros (A..D) au KILO, détail (E) à la PIÈCE.
// Ex. « مفتاحة لوكس25كغ » : D = 3,60 le kilo et E = 92 le sac de 25 kg (3,68 le kilo).
//
// Avant, la caisse vendait ces produits en « pièce » à tous les clients : un client
// de gros avait 7000 « pièce » à 3,50 au lieu de 7000 كيلو à 3,50.
import { isBulkUnit, normalizeUnitType, PRICE_TIERS, tierPricesOf, type PriceTier, type TierPrices } from './units'
import { parseSizeFromName } from './purchaseSuggest'

export interface MixedPricing {
  /** Poids (ou contenance) d'une pièce, en unité de vrac. */
  size: number
  /** Unité de vrac du produit : kilo ou litre. */
  bulk: string
  /** Prix A..E d'un kilo (ou litre). */
  bulkPrices: TierPrices
  /** Prix A..E d'une pièce entière (sac, paquet). */
  piecePrices: TierPrices
  /** Prix de gros d'un kilo, pour reconnaître l'unité d'un ancien prix. */
  reference: number
}

const round2 = (n: number) => Math.round(n * 100) / 100
const gap = (a: number, b: number) => Math.abs(Math.log(a / b))

/** `units` : unités de vente enregistrées. Renvoie null si la fiche n'a qu'une sorte de prix. */
export const mixedPricingOf = (
  name: string | null | undefined,
  units: string[],
  basePrices: Partial<Record<PriceTier, number | null>>,
): MixedPricing | null => {
  const known = units.map(normalizeUnitType)
  const bulk = known.find(isBulkUnit)
  if (!bulk || known.includes('unit')) return null
  const size = parseSizeFromName(name)?.amount || 0
  if (!(size > 0) || size === 1) return null
  const own = tierPricesOf(basePrices)
  const wholesale = [own.price_a, own.price_b, own.price_c, own.price_d].filter(p => p > 0)
  if (!(own.price_e > 0) || !wholesale.length) return null
  const reference = Math.min(...wholesale)
  // Ramené au kilo, le prix détail doit être proche du prix de gros
  const perKilo = own.price_e / size
  if (perKilo < reference * 0.6 || perKilo > reference * 2) return null
  if (gap(perKilo, reference) >= gap(own.price_e, reference)) return null

  const bulkPrices = { ...own, price_e: round2(perKilo) }
  const piecePrices = { ...own }
  for (const t of PRICE_TIERS) if (t !== 'price_e') piecePrices[t] = round2(own[t] * size)
  return { size, bulk, bulkPrices, piecePrices, reference }
}

/**
 * Sac (5kg, 25kg…) enregistré seulement au kilo : toujours vendu au kilo, pour tous
 * les clients. Un sac entier = 25 كيلو à 3,68 = 92, et le stock baisse de 25 kg.
 * Un petit paquet (200g) garde la pièce pour le détail.
 */
export const alwaysBulk = (mix: MixedPricing): boolean => mix.size > 1

/** Un ancien prix enregistré en « pièce » était-il en fait un prix au kilo ? */
export const isBulkPrice = (mix: MixedPricing, price: number): boolean =>
  price > 0 && gap(price, mix.reference) < gap(price, mix.reference * mix.size)

/** Prix à écrire dans la fiche (A..D au kilo, E à la pièce) pour un prix saisi dans `unit`. */
export const toCardPrice = (mix: MixedPricing, unit: string, tier: string, price: number): number => {
  const piece = normalizeUnitType(unit) === 'unit'
  if (tier.toUpperCase() === 'E') return piece ? price : round2(price * mix.size)
  return piece ? round2(price / mix.size) : price
}
