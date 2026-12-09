import type { ReactNode } from 'react'
import { Box, Coins, Droplet, History, Milk, Minus, Package, Plus, Scale, ShoppingBag, Sparkles, Warehouse, type LucideIcon } from 'lucide-react'
import type { ProductSize } from '../utils/purchaseSuggest'
import {
  UNIT_TYPE_LABELS,
  isBulkUnit,
  isPackUnit,
  purchaseBaseQuantity,
  type PackagingMode,
  type UnitType,
} from '../utils/units'

export interface PurchaseLineFormValue {
  quantity: number
  unit_price: number
  unit_type: UnitType
  units_per_carton: number | null
  weight_per_unit: number | null
  packaging_mode: PackagingMode
}

interface PadOptions {
  title: string
  mode: 'number' | 'decimal'
  dir?: 'rtl' | 'ltr'
  initialValue: string
  min?: number
  onConfirm: (value: string) => void
}

interface Props {
  value: PurchaseLineFormValue
  onChange: (next: PurchaseLineFormValue) => void
  openPad: (options: PadOptions) => void
  /** Pré-remplissage automatique à signaler au commerçant. */
  suggestion?: { source: 'history' | 'auto'; reason: string } | null
  /** Poids ou contenance lu dans le nom du produit, pour pré-remplir les sacs. */
  sizeHint?: ProductSize | null
}

const UNIT_OPTIONS: Array<{ key: UnitType; icon: LucideIcon; hint: string }> = [
  { key: 'unit', icon: Milk, hint: 'قطعة واحدة' },
  { key: 'carton', icon: Box, hint: 'فيه عدة وحدات' },
  { key: 'paquet', icon: Package, hint: 'فيه عدة وحدات' },
  { key: 'sac', icon: ShoppingBag, hint: 'خنشة / كيس' },
  { key: 'kilo', icon: Scale, hint: 'بالميزان' },
  { key: 'litre', icon: Droplet, hint: 'سائل' },
]

const PACKAGING_OPTIONS: Array<{ key: PackagingMode; label: string; icon: LucideIcon }> = [
  { key: 'none', label: 'بدون تعبئة', icon: Scale },
  { key: 'carton', label: 'داخل كرتون', icon: Box },
  { key: 'sachet', label: 'داخل أكياس', icon: ShoppingBag },
]

// Nom de l'emballage avec article, pour les libellés (« في الكرتون »).
const PACK_WORD: Record<string, string> = { carton: 'الكرتون', paquet: 'الباكيت', sac: 'الكيس' }

const fmt = (n: number, digits = 2) => (Number.isFinite(n) ? Number(n.toFixed(digits)).toString() : '0')
const money = (n: number) => `${(Number.isFinite(n) ? n : 0).toFixed(2)} MAD`

function Step({ n, title, children }: { n: number; title: string; children: ReactNode }) {
  return (
    <div>
      <div className="flex items-center gap-2 mb-2">
        <span className="w-6 h-6 rounded-full bg-green-600 text-white text-xs font-bold flex items-center justify-center">{n}</span>
        <span className="text-sm font-bold text-gray-800">{title}</span>
      </div>
      {children}
    </div>
  )
}

function NumberField({ label, display, onClick, missing }: { label: string; display: string; onClick: () => void; missing?: boolean }) {
  return (
    <div>
      <label className="block text-xs font-bold text-gray-700 mb-1">{label}</label>
      <button
        type="button"
        onClick={onClick}
        dir="ltr"
        className={`w-full p-3 border-2 rounded-xl text-center text-lg font-bold hover:border-green-500 ${
          missing ? 'border-amber-400 bg-amber-50 text-amber-700' : 'border-gray-200 bg-white'
        }`}
      >
        {missing ? '؟' : display}
      </button>
    </div>
  )
}

export default function PurchaseLineForm({ value, onChange, openPad, suggestion, sizeHint }: Props) {
  const unitType = value.unit_type
  const unitLabel = UNIT_TYPE_LABELS[unitType]
  const pack = isPackUnit(unitType)
  const bulk = isBulkUnit(unitType)
  const baseWord = unitType === 'litre' ? 'لتر' : 'كغ'
  const bulkInCarton = bulk && value.packaging_mode === 'carton'
  const bulkInSachet = bulk && value.packaging_mode === 'sachet'

  const set = (patch: Partial<PurchaseLineFormValue>) => onChange({ ...value, ...patch })

  const selectUnit = (next: UnitType) =>
    set({ unit_type: next, packaging_mode: isBulkUnit(next) ? value.packaging_mode : 'none' })

  // Vrac en sacs ou en cartons : le poids lu dans le nom du produit sert de départ.
  const selectPackaging = (mode: PackagingMode) => {
    const hintMatches = sizeHint && sizeHint.measure === unitType
    const weightUnset = !value.weight_per_unit || value.weight_per_unit === 1
    set({
      packaging_mode: mode,
      ...(mode !== 'none' && hintMatches && weightUnset ? { weight_per_unit: sizeHint.amount } : {}),
    })
  }

  const unitsMissing = pack && !(value.units_per_carton && value.units_per_carton > 0)

  const stepQuantity = (delta: number) => {
    const next = Number((value.quantity + delta).toFixed(3))
    if (next > 0) set({ quantity: next })
  }

  const unitsPerPack = value.units_per_carton && value.units_per_carton > 0 ? value.units_per_carton : 1
  const weightPerUnit = value.weight_per_unit && value.weight_per_unit > 0 ? value.weight_per_unit : 1
  const total = value.quantity * value.unit_price
  const baseQty = purchaseBaseQuantity(value)

  // Lignes du résumé : ce qui entre en stock et ce que coûte chaque unité.
  const summary: Array<{ icon: LucideIcon; label: string; text: string }> = []
  if (pack) {
    const pieces = value.quantity * unitsPerPack
    summary.push({
      icon: Warehouse,
      label: 'يدخل المخزون',
      text: weightPerUnit !== 1 ? `${fmt(pieces)} وحدة = ${fmt(baseQty, 3)} كغ` : `${fmt(pieces)} وحدة`,
    })
    summary.push({ icon: Coins, label: 'تكلفة الوحدة الواحدة', text: money(value.unit_price / unitsPerPack) })
    if (weightPerUnit !== 1 && baseQty > 0) {
      summary.push({ icon: Scale, label: 'تكلفة الكيلو', text: money(total / baseQty) })
    }
  } else if (bulk) {
    summary.push({ icon: Warehouse, label: 'يدخل المخزون', text: `${fmt(value.quantity, 3)} ${baseWord}` })
    if (bulkInCarton && value.units_per_carton && value.weight_per_unit) {
      const cartonContent = unitsPerPack * weightPerUnit
      summary.push({ icon: Box, label: 'عدد الكراتين', text: fmt(value.quantity / cartonContent) })
      summary.push({ icon: Coins, label: 'تكلفة الكرتون', text: money(value.unit_price * cartonContent) })
      summary.push({ icon: Coins, label: 'تكلفة الوحدة الواحدة', text: money(value.unit_price * weightPerUnit) })
    } else if (bulkInSachet && value.weight_per_unit) {
      summary.push({ icon: ShoppingBag, label: 'عدد الأكياس', text: fmt(value.quantity / weightPerUnit) })
      summary.push({ icon: Coins, label: 'تكلفة الكيس', text: money(value.unit_price * weightPerUnit) })
    }
  } else {
    summary.push({ icon: Warehouse, label: 'يدخل المخزون', text: `${fmt(value.quantity)} وحدة` })
  }

  return (
    <div className="space-y-4 text-sm">
      {suggestion && (
        <div
          className={`flex items-center gap-2 rounded-xl px-3 py-2 text-xs ${
            suggestion.source === 'history' ? 'bg-blue-50 text-blue-800' : 'bg-amber-50 text-amber-800'
          }`}
        >
          {suggestion.source === 'history' ? <History size={16} /> : <Sparkles size={16} />}
          <span>
            <span className="font-bold">{suggestion.source === 'history' ? 'تعبئة تلقائية' : 'اقتراح تلقائي'}: </span>
            {suggestion.reason} — يمكنك تغييره.
          </span>
        </div>
      )}
      <Step n={1} title="كيف اشتريت هذا المنتج؟">
        <div className="grid grid-cols-3 gap-2">
          {UNIT_OPTIONS.map(({ key, icon: Icon, hint }) => {
            const active = key === unitType
            return (
              <button
                key={key}
                type="button"
                onClick={() => selectUnit(key)}
                aria-pressed={active}
                className={`flex flex-col items-center gap-1 rounded-xl border-2 px-1 py-3 transition-colors ${
                  active ? 'border-green-600 bg-green-50 text-green-700' : 'border-gray-200 bg-white text-gray-600 hover:border-green-300'
                }`}
              >
                <Icon size={28} strokeWidth={active ? 2.2 : 1.6} />
                <span className="font-bold text-sm">{UNIT_TYPE_LABELS[key]}</span>
                <span className="text-[10px] leading-tight text-gray-500">{hint}</span>
              </button>
            )
          })}
        </div>
      </Step>

      {pack && (
        <div className="grid grid-cols-2 gap-3 rounded-xl bg-green-50 border border-green-100 p-3">
          <NumberField
            label={`كم وحدة في ${PACK_WORD[unitType]}؟`}
            display={fmt(unitsPerPack, 3)}
            missing={unitsMissing}
            onClick={() =>
              openPad({
                title: `عدد الوحدات في ${PACK_WORD[unitType]}`,
                mode: 'decimal',
                dir: 'ltr',
                initialValue: unitsMissing ? '' : unitsPerPack.toString(),
                min: 0.001,
                onConfirm: (v) => set({ units_per_carton: parseFloat(v) || null }),
              })
            }
          />
          <NumberField
            label="وزن الوحدة (كغ)"
            display={fmt(weightPerUnit, 3)}
            onClick={() =>
              openPad({
                title: 'وزن أو سعة الوحدة الواحدة',
                mode: 'decimal',
                dir: 'ltr',
                initialValue: weightPerUnit.toString(),
                min: 0.001,
                onConfirm: (v) => set({ weight_per_unit: parseFloat(v) || 1 }),
              })
            }
          />
          <p className={`col-span-2 text-[11px] ${unitsMissing ? 'text-amber-700 font-bold' : 'text-gray-500'}`}>
            {unitsMissing
              ? `أدخل عدد الوحدات في ${PACK_WORD[unitType]} مرة واحدة، وسيحفظه النظام للمرات القادمة.`
              : 'اترك الوزن 1 إذا كان المنتج يباع بالعدد فقط.'}
          </p>
        </div>
      )}

      {bulk && (
        <div className="rounded-xl bg-green-50 border border-green-100 p-3 space-y-3">
          <div className="grid grid-cols-3 gap-2">
            {PACKAGING_OPTIONS.map(({ key, label, icon: Icon }) => {
              const active = value.packaging_mode === key
              return (
                <button
                  key={key}
                  type="button"
                  onClick={() => selectPackaging(key)}
                  aria-pressed={active}
                  className={`flex flex-col items-center gap-1 rounded-lg border-2 py-2 text-xs ${
                    active ? 'border-green-600 bg-white text-green-700 font-bold' : 'border-gray-200 bg-white text-gray-600'
                  }`}
                >
                  <Icon size={18} />
                  {label}
                </button>
              )
            })}
          </div>
          {(bulkInCarton || bulkInSachet) && (
            <div className={`grid gap-3 ${bulkInCarton ? 'grid-cols-2' : 'grid-cols-1'}`}>
              {bulkInCarton && (
                <NumberField
                  label="كم وحدة في الكرتون؟"
                  display={fmt(unitsPerPack, 3)}
                  onClick={() =>
                    openPad({
                      title: 'عدد الوحدات في الكرتون',
                      mode: 'number',
                      dir: 'ltr',
                      initialValue: unitsPerPack.toString(),
                      min: 1,
                      onConfirm: (v) => set({ units_per_carton: parseInt(v) || 1 }),
                    })
                  }
                />
              )}
              <NumberField
                label={bulkInCarton ? `${baseWord} في كل وحدة` : `${baseWord} في كل كيس`}
                display={fmt(weightPerUnit, 3)}
                onClick={() =>
                  openPad({
                    title: bulkInCarton ? 'وزن أو سعة كل وحدة داخل الكرتون' : 'وزن أو سعة كل كيس',
                    mode: 'decimal',
                    dir: 'ltr',
                    initialValue: weightPerUnit.toString(),
                    min: 0.001,
                    onConfirm: (v) => set({ weight_per_unit: parseFloat(v) || 1 }),
                  })
                }
              />
            </div>
          )}
        </div>
      )}

      <Step n={2} title={`الكمية (${unitLabel})`}>
        <div className="flex items-center gap-2" dir="ltr">
          <button
            type="button"
            onClick={() => stepQuantity(-1)}
            aria-label="ناقص"
            className="w-14 h-14 rounded-xl border-2 border-gray-200 flex items-center justify-center text-gray-700 hover:border-green-500"
          >
            <Minus size={24} />
          </button>
          <button
            type="button"
            onClick={() =>
              openPad({
                title: `الكمية (${unitLabel})`,
                mode: bulk ? 'decimal' : 'number',
                dir: 'ltr',
                initialValue: value.quantity.toString(),
                min: bulk ? 0.001 : 1,
                onConfirm: (v) => set({ quantity: (bulk ? parseFloat(v) : parseInt(v)) || 1 }),
              })
            }
            className="flex-1 h-14 rounded-xl border-2 border-gray-200 text-2xl font-bold bg-white hover:border-green-500"
          >
            {fmt(value.quantity, 3)}
          </button>
          <button
            type="button"
            onClick={() => stepQuantity(1)}
            aria-label="زائد"
            className="w-14 h-14 rounded-xl border-2 border-gray-200 flex items-center justify-center text-gray-700 hover:border-green-500"
          >
            <Plus size={24} />
          </button>
        </div>
      </Step>

      <Step n={3} title={`ثمن شراء 1 ${unitLabel} (MAD)`}>
        <button
          type="button"
          dir="ltr"
          onClick={() =>
            openPad({
              title: `ثمن شراء 1 ${unitLabel} (MAD)`,
              mode: 'decimal',
              dir: 'ltr',
              initialValue: value.unit_price.toString(),
              min: 0,
              onConfirm: (v) => set({ unit_price: parseFloat(v) || 0 }),
            })
          }
          className="w-full h-14 rounded-xl border-2 border-gray-200 text-2xl font-bold bg-white hover:border-green-500"
        >
          {fmt(value.unit_price, 3)}
        </button>
      </Step>

      <div className="rounded-xl bg-green-50 border border-green-200 p-3 space-y-2">
        {summary.map(({ icon: Icon, label, text }) => (
          <div key={label} className="flex items-center justify-between gap-2 text-green-800">
            <span className="flex items-center gap-2">
              <Icon size={16} />
              {label}
            </span>
            <span className="font-bold" dir="ltr">{text}</span>
          </div>
        ))}
        <div className="flex items-center justify-between pt-2 border-t border-green-200 text-base text-gray-900">
          <span className="font-bold">المجموع</span>
          <span className="font-bold" dir="ltr">{money(total)}</span>
        </div>
      </div>
    </div>
  )
}
