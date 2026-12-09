import { useState } from 'react'
import { Calculator } from 'lucide-react'
import { PRICE_TIERS, type PriceTier } from '../utils/units'
import { getCategoryLabelArabic } from '../utils/categoryLabels'

// Saisie des prix de vente par type de client à partir du prix d'achat :
// on règle une marge (%) par type de client une seule fois (mémorisée sur cet
// appareil), puis un clic calcule les prix A..E de la pièce et des emballages.

const TIER_LETTERS = ['A', 'B', 'C', 'D', 'E'] as const
const STORAGE_KEY = 'ba9alino:tier-margins:v1'
const DEFAULT_MARGINS: Record<PriceTier, number> = { price_a: 3, price_b: 5, price_c: 8, price_d: 12, price_e: 20 }

const readMargins = (): Record<PriceTier, number> => {
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}')
    const out = { ...DEFAULT_MARGINS }
    for (const t of PRICE_TIERS) if (Number.isFinite(Number(saved?.[t]))) out[t] = Number(saved[t])
    return out
  } catch {
    return { ...DEFAULT_MARGINS }
  }
}

/** Arrondi commerçant : au 0,05 au-dessous de 20 DH, au 0,50 au-dessus (toujours vers le haut). */
export const roundSalePrice = (n: number): number => {
  if (!(n > 0)) return 0
  const step = n < 20 ? 0.05 : 0.5
  return Number((Math.ceil(n / step - 1e-9) * step).toFixed(2))
}

export interface PackForPricing {
  key: string
  label: string
  pieces: number
}

interface Props {
  /** Prix d'achat d'UNE unité de base (pièce, ou kilo pour le vrac). */
  cost: number
  /** Libellé de l'unité de base (« الوحدة », « الكيلو »). */
  baseLabel: string
  currentPrices: Record<PriceTier, number>
  packs: PackForPricing[]
  onApply: (base: Record<PriceTier, number>, packs: Record<string, Record<PriceTier, number>>) => void
}

export default function TierMarginPricer({ cost, baseLabel, currentPrices, packs, onApply }: Props) {
  const [margins, setMargins] = useState<Record<PriceTier, number>>(readMargins)

  const setMargin = (tier: PriceTier, value: number) => {
    const next = { ...margins, [tier]: value }
    setMargins(next)
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(next))
    } catch {
      // stockage local indisponible : la marge vaut pour cette saisie seulement
    }
  }

  const priceFor = (tier: PriceTier, pieces = 1) => roundSalePrice(cost * pieces * (1 + (margins[tier] || 0) / 100))

  const apply = () => {
    const base = {} as Record<PriceTier, number>
    for (const t of PRICE_TIERS) base[t] = priceFor(t)
    const packPrices: Record<string, Record<PriceTier, number>> = {}
    for (const p of packs) {
      const prices = {} as Record<PriceTier, number>
      for (const t of PRICE_TIERS) prices[t] = priceFor(t, p.pieces)
      packPrices[p.key] = prices
    }
    onApply(base, packPrices)
  }

  if (!(cost > 0)) {
    return (
      <div className="mt-3 text-xs text-gray-500 bg-white border border-dashed border-gray-300 rounded-lg p-2">
        حساب الأثمنة بالهامش: لا يوجد ثمن شراء لهذا المنتج بعد (يُسجَّل عند أول فاتورة شراء).
      </div>
    )
  }

  return (
    <div className="mt-3 rounded-xl border border-indigo-200 bg-indigo-50 p-3 space-y-2">
      <div className="flex items-center justify-between gap-2">
        <div className="font-bold text-indigo-900 flex items-center gap-2 text-sm">
          <Calculator size={16} />
          حساب الأثمنة بالهامش
        </div>
        <div className="text-xs text-indigo-800">
          ثمن شراء {baseLabel}: <span className="font-bold" dir="ltr">{cost.toFixed(2)} MAD</span>
        </div>
      </div>
      <div className="grid grid-cols-2 md:grid-cols-5 gap-2">
        {PRICE_TIERS.map((tier, i) => {
          const current = Number(currentPrices[tier] || 0)
          const currentMargin = current > 0 ? ((current - cost) / cost) * 100 : null
          return (
            <label key={tier} className="block bg-white rounded-lg border border-indigo-100 p-2">
              <span className="block text-[11px] font-bold text-gray-600 mb-1 truncate">{getCategoryLabelArabic(TIER_LETTERS[i])}</span>
              <div className="flex items-center gap-1" dir="ltr">
                <input
                  type="number"
                  step="0.5"
                  inputMode="decimal"
                  value={margins[tier]}
                  onChange={(e) => setMargin(tier, parseFloat(e.target.value) || 0)}
                  className="w-full p-1.5 border border-gray-300 rounded text-sm text-center"
                />
                <span className="text-xs text-gray-500">%</span>
              </div>
              <span className="block text-[11px] text-indigo-800 mt-1" dir="ltr">→ {priceFor(tier).toFixed(2)}</span>
              {currentMargin !== null && (
                <span className={`block text-[10px] ${currentMargin < 0 ? 'text-red-600 font-bold' : 'text-gray-400'}`}>
                  الحالي: {current.toFixed(2)} ({currentMargin.toFixed(0)}%)
                </span>
              )}
            </label>
          )
        })}
      </div>
      <div className="flex items-center justify-between gap-2">
        <p className="text-[11px] text-indigo-800">
          الهامش يُحفظ لهذا الجهاز. {packs.length > 0 && `يحسب أيضا: ${packs.map(p => `${p.label} (${p.pieces})`).join('، ')}.`}
        </p>
        <button
          type="button"
          onClick={apply}
          className="shrink-0 bg-indigo-600 hover:bg-indigo-700 text-white text-sm font-bold px-3 py-1.5 rounded-lg"
        >
          املأ الأثمنة
        </button>
      </div>
    </div>
  )
}
