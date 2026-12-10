import { Box, Droplet, Milk, Package, Plus, Scale, ShoppingBag, Sparkles, Trash2, type LucideIcon } from 'lucide-react'
import {
  PRICE_TIERS,
  SALE_UNIT_TYPES,
  isBaseSaleUnit,
  isPackUnit,
  normalizeUnitType,
  unitLabel,
  type PriceTier,
} from '../utils/units'
import { getCategoryLabelArabic, getTierShortLabel } from '../utils/categoryLabels'

/** Ligne de `product_variants` telle que la fiche produit la manipule. */
export interface SaleUnitRow {
  id?: string
  primary_variant_id?: string | null
  variant_name: string
  unit_type: string
  quantity_contained: number
  barcode: string | null
  purchase_price: number
  price_a: number
  price_b: number
  price_c: number
  price_d: number
  price_e: number
  stock: number
  is_active: boolean
}

interface Props {
  rows: SaleUnitRow[]
  /** Prix de la pièce (ou du kilo) : les prix du produit / de son variant principal. */
  basePrices: Record<PriceTier, number>
  /** Coût d'achat d'une pièce (ou d'un kilo). */
  baseCost: number
  onChange: (row: SaleUnitRow, patch: Partial<SaleUnitRow>) => void
  onAdd: (unitType: string) => void
  onRemove: (row: SaleUnitRow) => void
}

export const SALE_UNIT_ICONS: Record<string, LucideIcon> = {
  unit: Milk,
  carton: Box,
  paquet: Package,
  sac: ShoppingBag,
  kilo: Scale,
  litre: Droplet,
}

const TIER_LETTERS = ['A', 'B', 'C', 'D', 'E'] as const

const money = (n: number) => (Number.isFinite(n) ? n : 0).toFixed(2)

export default function SaleUnitsEditor({ rows, basePrices, baseCost, onChange, onAdd, onRemove }: Props) {
  const usedTypes = new Set(rows.map(r => normalizeUnitType(r.unit_type)))

  return (
    <div className="mt-4 border border-gray-200 rounded-xl bg-white p-3 space-y-3">
      <div>
        <div className="font-bold text-gray-800">وحدات البيع وأثمنتها</div>
        <p className="text-xs text-gray-500 mt-1">
          كل pièce لها ثمنها. ثمن 1 pièce هو ثمن المنتج أعلاه. الكرتون والباكيت والكيس: إذا تركت الثمن فارغًا، يُحسب تلقائيًا (ثمن 1 pièce × العدد).
        </p>
      </div>

      {rows.length === 0 && (
        <div className="text-sm text-gray-500">لا توجد وحدات بيع بعد. أضف وحدة من الأزرار أسفله.</div>
      )}

      {rows.map((row, index) => {
        const unit = normalizeUnitType(row.unit_type)
        const Icon = SALE_UNIT_ICONS[unit] || Package
        // L'unité de base (pièce, sinon kilo/litre) a le prix du produit lui-même.
        const base = isBaseSaleUnit(unit, rows)
        const pack = isPackUnit(unit)
        const pieces = pack ? Math.max(1, Number(row.quantity_contained) || 1) : 1
        const proposed = (tier: PriceTier) => Number(((basePrices[tier] || 0) * pieces).toFixed(2))
        const cost = Number(row.purchase_price) > 0 ? Number(row.purchase_price) : baseCost * pieces
        const priceA = base ? basePrices.price_a : (Number(row.price_a) || proposed('price_a'))
        const margin = priceA > 0 && cost > 0 ? priceA - cost : null

        return (
          <div key={row.id || `new-${index}`} className="rounded-xl border border-gray-200 bg-gray-50 p-3 space-y-3">
            <div className="flex items-center gap-3">
              <span className="w-10 h-10 rounded-lg bg-white border border-gray-200 flex items-center justify-center text-green-700">
                <Icon size={22} />
              </span>
              <div className="flex-1">
                <div className="font-bold text-gray-800">{unitLabel(unit)}</div>
                <div className="text-xs text-gray-500">
                  المخزون: {Number(row.stock || 0)} · ثمن الشراء: {money(cost)} MAD
                  {margin !== null && (
                    <span className={margin >= 0 ? 'text-green-700' : 'text-red-600'}> · الربح (A): {money(margin)}</span>
                  )}
                </div>
              </div>
              {!base && (
                <button
                  type="button"
                  onClick={() => onRemove(row)}
                  className="text-red-500 hover:text-red-700 p-2"
                  aria-label="حذف هذه الوحدة"
                  title="حذف هذه الوحدة"
                >
                  <Trash2 size={18} />
                </button>
              )}
            </div>

            <div className="grid grid-cols-2 gap-2">
              {pack && (
                <label className="block">
                  <span className="block text-xs font-bold text-gray-600 mb-1">كم pièce في {unitLabel(unit)}؟</span>
                  <input
                    type="number"
                    min="1"
                    step="1"
                    inputMode="numeric"
                    value={row.quantity_contained || ''}
                    onChange={(e) => onChange(row, { quantity_contained: Number(e.target.value) || 0 })}
                    className={`w-full p-2 border rounded-lg text-sm ${pieces > 1 ? 'border-gray-300' : 'border-amber-400 bg-amber-50'}`}
                  />
                </label>
              )}
              <label className={`block ${pack ? '' : 'col-span-2'}`}>
                <span className="block text-xs font-bold text-gray-600 mb-1">الباركود (اختياري)</span>
                <input
                  type="text"
                  value={row.barcode ?? ''}
                  onChange={(e) => onChange(row, { barcode: e.target.value })}
                  placeholder="امسح باركود هذه الوحدة"
                  className="w-full p-2 border border-gray-300 rounded-lg text-sm"
                />
              </label>
            </div>

            {base ? (
              <div className="text-xs text-gray-600 bg-white border border-gray-200 rounded-lg p-2">
                هذه هي الوحدة الأساسية: ثمنها هو ثمن المنتج أعلاه:{' '}
                {PRICE_TIERS.map((t, i) => `${getTierShortLabel(TIER_LETTERS[i])} ${money(basePrices[t])}`).join(' · ')}
              </div>
            ) : (
              <>
                <div className="grid grid-cols-2 md:grid-cols-5 gap-2">
                  {PRICE_TIERS.map((tier, i) => {
                    const value = Number(row[tier]) || 0
                    return (
                      <label key={tier} className="block">
                        <span className="block text-xs font-bold text-gray-600 mb-1">سعر {getCategoryLabelArabic(TIER_LETTERS[i])}</span>
                        <input
                          type="number"
                          min="0"
                          step="0.01"
                          inputMode="decimal"
                          value={value === 0 ? '' : value}
                          placeholder={proposed(tier) > 0 ? money(proposed(tier)) : ''}
                          onChange={(e) => onChange(row, { [tier]: e.target.value === '' ? 0 : parseFloat(e.target.value) || 0 } as Partial<SaleUnitRow>)}
                          className="w-full p-2 border border-gray-300 rounded-lg text-sm placeholder:text-gray-400"
                        />
                      </label>
                    )
                  })}
                </div>
                {pack && pieces > 1 && (
                  <button
                    type="button"
                    onClick={() => {
                      const patch: Partial<SaleUnitRow> = {}
                      for (const tier of PRICE_TIERS) (patch as any)[tier] = proposed(tier)
                      onChange(row, patch)
                    }}
                    className="flex items-center gap-1 text-xs font-bold text-amber-700 hover:text-amber-800"
                  >
                    <Sparkles size={14} />
                    املأ الأثمنة تلقائيًا (ثمن 1 pièce × {pieces})
                  </button>
                )}
              </>
            )}
          </div>
        )
      })}

      <div>
        <div className="text-xs font-bold text-gray-600 mb-2">إضافة وحدة بيع</div>
        <div className="grid grid-cols-3 md:grid-cols-6 gap-2">
          {SALE_UNIT_TYPES.map(unit => {
            const Icon = SALE_UNIT_ICONS[unit]
            const used = usedTypes.has(unit)
            return (
              <button
                key={unit}
                type="button"
                disabled={used}
                onClick={() => onAdd(unit)}
                className={`flex flex-col items-center gap-1 rounded-lg border-2 py-2 text-xs font-bold ${
                  used ? 'border-gray-100 text-gray-300 cursor-not-allowed' : 'border-gray-200 text-gray-700 hover:border-green-500'
                }`}
              >
                <Icon size={20} />
                <span className="flex items-center gap-1">{!used && <Plus size={12} />}{unitLabel(unit)}</span>
              </button>
            )
          })}
        </div>
      </div>
    </div>
  )
}
