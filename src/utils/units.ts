// Règles de conversion d'unités — source unique pour les achats et la caisse.
//
// Le stock d'un produit est tenu dans UNE unité de base. Chaque unité d'achat ou
// de vente (carton, sac, pièce…) vaut un certain nombre d'unités de base : son
// « facteur ». Achat : stock += quantité × facteur. Vente : stock -= quantité × facteur.

export type UnitType = 'kilo' | 'litre' | 'carton' | 'paquet' | 'sac' | 'unit'
export type PackagingMode = 'none' | 'carton' | 'sachet'

export const UNIT_TYPE_LABELS: Record<UnitType, string> = {
  kilo: 'كيلو',
  litre: 'لتر',
  carton: 'كرتون',
  paquet: 'باكيت',
  sac: 'كيس',
  unit: 'pièce',
}

/** Unités qui contiennent d'autres unités (carton, paquet, sac). */
export const isPackUnit = (unitType?: string | null): boolean =>
  unitType === 'carton' || unitType === 'paquet' || unitType === 'sac'

/** Unités de vrac, mesurées et non comptées (kilo, litre). */
export const isBulkUnit = (unitType?: string | null): boolean =>
  unitType === 'kilo' || unitType === 'litre'

export interface PurchaseUnitForm {
  quantity: number
  unit_type?: UnitType | null
  units_per_carton?: number | null
  weight_per_unit?: number | null
  packaging_mode?: PackagingMode | null
}

const positiveOr = (value: unknown, fallback: number): number => {
  const n = Number(value)
  return Number.isFinite(n) && n > 0 ? n : fallback
}

/** Quantité ajoutée au stock (en unité de base) par une ligne d'achat. */
export const purchaseBaseQuantity = (form: PurchaseUnitForm): number => {
  const quantity = Number(form.quantity) || 0
  if (isPackUnit(form.unit_type)) {
    return quantity * positiveOr(form.units_per_carton, 1) * positiveOr(form.weight_per_unit, 1)
  }
  return quantity
}

/**
 * Facteurs à enregistrer sur les variantes après un achat, pour que la caisse
 * retire exactement ce que l'achat a ajouté.
 * Ex. carton de 12 × 0,5 kg : carton = 6, unité = 0,5.
 */
export const purchaseVariantFactors = (form: PurchaseUnitForm): Partial<Record<UnitType, number>> => {
  const unitsPerPack = positiveOr(form.units_per_carton, 1)
  const weightPerUnit = positiveOr(form.weight_per_unit, 1)
  const unitType = form.unit_type || 'kilo'

  if (isPackUnit(unitType)) {
    const factors: Partial<Record<UnitType, number>> = { [unitType]: unitsPerPack * weightPerUnit }
    // La variante « unité » n'existe que si l'emballage contient plusieurs unités.
    if (unitsPerPack > 1) factors.unit = weightPerUnit
    return factors
  }

  if (isBulkUnit(unitType)) {
    if (form.packaging_mode === 'carton' && form.units_per_carton && form.weight_per_unit) {
      return { carton: unitsPerPack * weightPerUnit, unit: weightPerUnit }
    }
    return {}
  }

  return { unit: 1 }
}

export interface SaleUnitVariant {
  unit_type?: string | null
  quantity_contained?: number | string | null
  base_factor?: number | string | null
}

/**
 * Nombre d'unités de base retirées du stock pour UNE unité vendue.
 * Utilise le facteur enregistré à l'achat ; à défaut, le contenu de l'emballage.
 */
export const saleBaseFactor = (unitType: string | null | undefined, variants: SaleUnitVariant[]): number => {
  const unit = normalizeUnitType(unitType)
  const sold = variants.find(v => normalizeUnitType(v.unit_type) === unit)
  const recorded = Number(sold?.base_factor)
  if (Number.isFinite(recorded) && recorded > 0) return recorded
  if (isPackUnit(unit)) return positiveOr(sold?.quantity_contained, 1)
  return 1
}

/**
 * Unités à utiliser pour une ligne vendue : celles de sa ligne principale, sinon
 * toutes celles du produit ; les unités arrêtées ne servent qu'en dernier.
 */
export const variantsForLine = <T extends { primary_variant_id?: string | null; is_active?: boolean | null; unit_type?: string | null }>(
  variants: T[],
  primaryVariantId?: string | null,
): T[] => {
  const ordered = [...variants].sort((a, b) => Number(b.is_active !== false) - Number(a.is_active !== false))
  if (!primaryVariantId) return ordered
  const own = ordered.filter(v => String(v.primary_variant_id || '') === String(primaryVariantId))
  // Les siennes en premier, les autres en repli (unité absente chez elle)
  return [...own.filter(v => v.is_active !== false), ...ordered.filter(v => !own.includes(v) && v.is_active !== false), ...ordered.filter(v => v.is_active === false)]
}

/** Nombre d'unités (pièces) contenues dans un emballage vendu. */
export const packPieces = (unitType: string | null | undefined, variants: SaleUnitVariant[]): number => {
  const unit = normalizeUnitType(unitType)
  if (!isPackUnit(unit)) return 1
  return positiveOr(variants.find(v => normalizeUnitType(v.unit_type) === unit)?.quantity_contained, 1)
}

// --- Mémoire du dernier conditionnement d'achat, par produit (sur cet appareil) ---

export interface RememberedPurchaseUnit {
  unit_type: UnitType
  units_per_carton: number | null
  weight_per_unit: number | null
  packaging_mode: PackagingMode
  /** Dernier prix payé pour une unité de ce conditionnement. */
  unit_price?: number | null
}

const REMEMBER_KEY = 'ba9alino:purchase-units:v1'
const VALID_UNITS: UnitType[] = ['kilo', 'litre', 'carton', 'paquet', 'sac', 'unit']

const readRemembered = (): Record<string, RememberedPurchaseUnit> => {
  try {
    const parsed = JSON.parse(localStorage.getItem(REMEMBER_KEY) || '{}')
    return parsed && typeof parsed === 'object' ? parsed : {}
  } catch {
    return {}
  }
}

export const normalizeRememberedUnit = (raw: any): RememberedPurchaseUnit | null => {
  if (!raw || !VALID_UNITS.includes(raw.unit_type)) return null
  const units = Number(raw.units_per_carton)
  const weight = Number(raw.weight_per_unit)
  const price = Number(raw.unit_price)
  const mode: PackagingMode = raw.packaging_mode === 'carton' || raw.packaging_mode === 'sachet' ? raw.packaging_mode : 'none'
  return {
    unit_type: raw.unit_type,
    units_per_carton: Number.isFinite(units) && units > 0 ? units : null,
    weight_per_unit: Number.isFinite(weight) && weight > 0 ? weight : null,
    packaging_mode: isBulkUnit(raw.unit_type) ? mode : 'none',
    unit_price: Number.isFinite(price) && price > 0 ? price : null,
  }
}

export const getRememberedPurchaseUnit = (productId: string): RememberedPurchaseUnit | null =>
  normalizeRememberedUnit(readRemembered()[productId])

export const rememberPurchaseUnit = (productId: string, form: PurchaseUnitForm & { unit_price?: number | null }): void => {
  const normalized = normalizeRememberedUnit(form)
  if (!productId || !normalized) return
  try {
    const all = readRemembered()
    all[productId] = normalized
    localStorage.setItem(REMEMBER_KEY, JSON.stringify(all))
  } catch {
    // stockage local indisponible : on continue sans mémoire
  }
}

// --- Unités de vente : vocabulaire unique et prix ---

/** Ordre d'affichage des unités de vente. */
export const SALE_UNIT_TYPES: UnitType[] = ['unit', 'carton', 'paquet', 'sac', 'kilo', 'litre']

const UNIT_ALIASES: Record<string, UnitType> = {
  unit: 'unit', piece: 'unit', 'pièce': 'unit', pc: 'unit', 'وحدة': 'unit', 'unité': 'unit', 'Pièce': 'unit',
  carton: 'carton', 'كرتون': 'carton',
  paquet: 'paquet', pack: 'paquet', 'باكيت': 'paquet',
  sac: 'sac', 'كيس': 'sac',
  kilo: 'kilo', kg: 'kilo', 'كيلو': 'kilo',
  litre: 'litre', l: 'litre', 'لتر': 'litre',
}

/** Ramène les anciens noms ('kg', 'pack'…) au vocabulaire commun. Inconnu -> inchangé. */
export const normalizeUnitType = (unitType?: string | null): string => {
  const raw = String(unitType || 'unit').trim()
  return UNIT_ALIASES[raw.toLowerCase()] || raw
}

export const unitLabel = (unitType?: string | null): string => {
  const normalized = normalizeUnitType(unitType)
  return UNIT_TYPE_LABELS[normalized as UnitType] || normalized
}

/** Les quantités de vrac acceptent les décimales (1,5 kg) ; les autres sont entières. */
export const allowsDecimalQuantity = (unitType?: string | null): boolean => isBulkUnit(normalizeUnitType(unitType))

export const PRICE_TIERS = ['price_a', 'price_b', 'price_c', 'price_d', 'price_e'] as const
export type PriceTier = typeof PRICE_TIERS[number]
export type TierPrices = Record<PriceTier, number>

export interface PricedVariant {
  unit_type?: string | null
  quantity_contained?: number | string | null
  price_a?: number | null
  price_b?: number | null
  price_c?: number | null
  price_d?: number | null
  price_e?: number | null
}

const hasAnyPrice = (v?: Partial<Record<PriceTier, unknown>> | null) =>
  Boolean(v) && PRICE_TIERS.some(t => Number((v as any)[t] || 0) > 0)

/** Nombre de pièces que représente une unité de vente (carton de 12 -> 12, pièce -> 1). */
export const piecesPerSaleUnit = (unitType: string | null | undefined, variants: PricedVariant[]): number => {
  const normalized = normalizeUnitType(unitType)
  if (!isPackUnit(normalized)) return 1
  const match = variants.find(v => normalizeUnitType(v.unit_type) === normalized)
  return positiveOr(match?.quantity_contained, 1)
}

/**
 * Unité dont le prix est celui du produit lui-même : la pièce si le produit se
 * vend à la pièce, sinon son unité de vrac (kilo, litre).
 */
export const baseSaleUnit = (variants: Array<{ unit_type?: string | null }>): string => {
  const units = variants.map(v => normalizeUnitType(v.unit_type))
  if (units.includes('unit')) return 'unit'
  return units.find(isBulkUnit) || 'unit'
}

export const isBaseSaleUnit = (unitType: string | null | undefined, variants: Array<{ unit_type?: string | null }>): boolean =>
  normalizeUnitType(unitType) === baseSaleUnit(variants)

/**
 * Prix A..E d'une unité de vente.
 * 1. L'unité de base (pièce, ou kilo pour le vrac) : les prix du produit ;
 * 2. une autre unité avec des prix saisis (fiche produit) : ces prix ;
 * 3. sinon, pour un carton / paquet / sac : prix de la pièce × nombre de pièces ;
 * 4. sinon le prix du produit.
 * `proposed` indique que le prix n'a pas été saisi mais calculé.
 */
export const pricesForSaleUnit = (
  unitType: string | null | undefined,
  variants: PricedVariant[],
  basePrices: Partial<Record<PriceTier, number | null>>
): TierPrices & { proposed: boolean } => {
  const normalized = normalizeUnitType(unitType)
  if (isBaseSaleUnit(normalized, variants)) {
    return { ...tierPricesOf(basePrices), proposed: false }
  }
  const match = variants.find(v => normalizeUnitType(v.unit_type) === normalized)
  const factor = isPackUnit(normalized) ? piecesPerSaleUnit(normalized, variants) : 1
  const base = tierPricesOf(basePrices)
  if (match && hasAnyPrice(match)) {
    const own = tierPricesOf(match)
    // Un carton (de 2 pièces ou plus) ne coûte jamais le prix d'une seule pièce :
    // un tel prix est une erreur de saisie → pièce × nombre de pièces.
    if (factor > 1) {
      let fixed = false
      for (const t of PRICE_TIERS) {
        if (own[t] > 0 && base[t] > 0 && own[t] <= base[t]) {
          own[t] = Number((base[t] * factor).toFixed(2))
          fixed = true
        }
      }
      return { ...own, proposed: fixed }
    }
    return { ...own, proposed: false }
  }
  const out = {} as TierPrices
  for (const t of PRICE_TIERS) out[t] = Number((base[t] * factor).toFixed(2))
  return { ...out, proposed: factor !== 1 }
}

export const tierPricesOf = (source: Partial<Record<PriceTier, unknown>> | null | undefined): TierPrices => {
  const out = {} as TierPrices
  for (const t of PRICE_TIERS) out[t] = Number((source as any)?.[t] || 0) || 0
  return out
}

/** Unités de vente proposées pour un produit : la pièce toujours, puis ses unités actives. */
export const availableSaleUnits = (variants: PricedVariant[]): string[] => {
  const found = new Set(variants.map(v => normalizeUnitType(v.unit_type)))
  const ordered = SALE_UNIT_TYPES.filter(u => found.has(u))
  const others = [...found].filter(u => !SALE_UNIT_TYPES.includes(u as UnitType))
  const list = [...ordered, ...others]
  if (!list.includes('unit') && !list.some(isBulkUnit)) return ['unit', ...list]
  // L'unité de base (pièce, sinon kilo / litre) d'abord : c'est l'unité par défaut.
  const base = baseSaleUnit(variants)
  return [base, ...list.filter(u => u !== base)]
}

/**
 * Exprime une quantité en unité de base avec les emballages du produit, du plus
 * grand au plus petit : 40 pièces avec un carton de 12 -> « 3 كرتون + 4 pièce ».
 */
export const splitInPacks = (
  baseQuantity: number,
  variants: Array<{ unit_type?: string | null; quantity_contained?: number | string | null }>
): Array<{ unit: string; quantity: number }> => {
  const base = baseSaleUnit(variants)
  const packs = variants
    .map(v => ({ unit: normalizeUnitType(v.unit_type), content: Number(v.quantity_contained) || 0 }))
    .filter(p => isPackUnit(p.unit) && p.content > 1)
    .sort((a, b) => b.content - a.content)
    .filter((p, i, all) => all.findIndex(x => x.unit === p.unit) === i)
  const out: Array<{ unit: string; quantity: number }> = []
  let rest = Math.round((Number(baseQuantity) || 0) * 1000) / 1000
  for (const p of packs) {
    const n = Math.floor(rest / p.content + 1e-9)
    if (n > 0) {
      out.push({ unit: p.unit, quantity: n })
      rest = Math.round((rest - n * p.content) * 1000) / 1000
    }
  }
  if (rest > 0 || out.length === 0) out.push({ unit: base, quantity: rest })
  return out
}

/** Nom de variante qui ne dit rien de plus que l'unité (« وحدة », « pièce », « unit », « افتراضي »…). */
export const isPlainUnitName = (name?: string | null): boolean => {
  const raw = String(name ?? '').trim()
  if (!raw || raw === 'افتراضي' || /^\d+$/.test(raw)) return true
  return (SALE_UNIT_TYPES as string[]).includes(normalizeUnitType(raw))
}
