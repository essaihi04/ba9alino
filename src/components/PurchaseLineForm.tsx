import { useState, type ReactNode } from 'react'
import { AlertTriangle, Box, Coins, Droplet, History, Milk, Minus, Package, Plus, Scale, ShoppingBag, Sparkles, Warehouse, type LucideIcon } from 'lucide-react'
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

// Sous-unités de saisie du poids / de la contenance d'une unité. La valeur
// enregistrée reste en kilo ou en litre (unité de stock) : on convertit à la saisie.
type MeasureUnit = 'kg' | 'g' | 'l' | 'cl' | 'ml'
const MEASURE_UNITS: Record<MeasureUnit, { label: string; toBase: number; base: 'kilo' | 'litre' }> = {
  kg: { label: 'كغ', toBase: 1, base: 'kilo' },
  g: { label: 'غ', toBase: 0.001, base: 'kilo' },
  l: { label: 'لتر', toBase: 1, base: 'litre' },
  cl: { label: 'سل', toBase: 0.01, base: 'litre' },
  ml: { label: 'مل', toBase: 0.001, base: 'litre' },
}

/** Sous-unité la plus lisible pour afficher une valeur déjà en kilo / litre. */
const bestMeasureUnit = (value: number, allowed: MeasureUnit[]): MeasureUnit => {
  if (!(value > 0) || value >= 1) return allowed[0]
  const small = allowed.filter(u => MEASURE_UNITS[u].toBase < 1)
  // la plus grande sous-unité qui donne un nombre entier (0,25 L -> 25 cl, 0,1 kg -> 100 g)
  const exact = small.find(u => Math.abs(value / MEASURE_UNITS[u].toBase - Math.round(value / MEASURE_UNITS[u].toBase)) < 1e-6)
  return exact || small[small.length - 1] || allowed[0]
}

// Au-delà, un poids « par unité » est presque toujours des grammes / ml saisis comme des kg / L.
const SUSPICIOUS_WEIGHT = 10

export function WeightField({
  label,
  title,
  value,
  allowed,
  onChange,
  openPad,
}: {
  label: string
  title: string
  value: number
  allowed: MeasureUnit[]
  onChange: (baseValue: number) => void
  openPad: (options: PadOptions) => void
}) {
  const [unit, setUnit] = useState<MeasureUnit>(() => bestMeasureUnit(value, allowed))
  const current = allowed.includes(unit) ? unit : allowed[0]
  const factor = MEASURE_UNITS[current].toBase
  const shown = value / factor
  const baseLabel = MEASURE_UNITS[allowed[0]].label
  const suspicious = value >= SUSPICIOUS_WEIGHT
  const smallest = allowed[allowed.length - 1]

  return (
    <div className="space-y-1">
      <NumberField
        label={`${label} (${MEASURE_UNITS[current].label})`}
        display={fmt(shown, 3)}
        onClick={() =>
          openPad({
            title: `${title} — ${MEASURE_UNITS[current].label}`,
            mode: 'decimal',
            dir: 'ltr',
            initialValue: Number(shown.toFixed(3)).toString(),
            min: 0.001,
            onConfirm: (v) => onChange((parseFloat(v) || 0) > 0 ? Number(((parseFloat(v) || 0) * factor).toFixed(6)) : 1),
          })
        }
      />
      <div className="flex gap-1" dir="rtl">
        {allowed.map(u => (
          <button
            key={u}
            type="button"
            onClick={() => setUnit(u)}
            aria-pressed={u === current}
            className={`flex-1 rounded-lg border py-1 text-xs font-bold ${
              u === current ? 'border-green-600 bg-green-600 text-white' : 'border-gray-200 bg-white text-gray-600'
            }`}
          >
            {MEASURE_UNITS[u].label}
          </button>
        ))}
      </div>
      {suspicious && (
        <div className="flex items-start gap-1.5 rounded-lg bg-red-50 border border-red-200 p-2 text-[11px] text-red-700">
          <AlertTriangle size={14} className="shrink-0 mt-0.5" />
          <span>
            {fmt(value, 3)} {baseLabel} لكل وحدة؟ إذا كان المقصود {fmt(value, 3)} {MEASURE_UNITS[smallest].label}
            {' '}
            <button
              type="button"
              className="font-bold underline"
              onClick={() => {
                onChange(Number((value * MEASURE_UNITS[smallest].toBase).toFixed(6)))
                setUnit(smallest)
              }}
            >
              صحح إلى {fmt(value * MEASURE_UNITS[smallest].toBase, 3)} {baseLabel}
            </button>
          </span>
        </div>
      )}
    </div>
  )
}

export default function PurchaseLineForm({ value, onChange, openPad, suggestion, sizeHint, wide }: Props & { wide?: boolean }) {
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
      text: weightPerUnit !== 1 ? `${fmt(pieces)} وحدة = ${fmt(baseQty, 3)} كغ/لتر` : `${fmt(pieces)} وحدة`,
    })
    summary.push({ icon: Coins, label: 'تكلفة الوحدة الواحدة', text: money(value.unit_price / unitsPerPack) })
    if (weightPerUnit !== 1 && baseQty > 0) {
      summary.push({ icon: Scale, label: 'تكلفة الكيلو / اللتر', text: money(total / baseQty) })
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
    <div className={wide ? 'grid md:grid-cols-2 gap-4 md:gap-6 text-sm items-start' : 'space-y-4 text-sm'}>
      <div className="space-y-4">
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
          <WeightField
            label="وزن الوحدة"
            title="وزن أو سعة الوحدة الواحدة"
            value={weightPerUnit}
            allowed={['kg', 'g', 'l', 'cl', 'ml']}
            onChange={(w) => set({ weight_per_unit: w })}
            openPad={openPad}
          />
          <p className={`col-span-2 text-[11px] ${unitsMissing ? 'text-amber-700 font-bold' : 'text-gray-500'}`}>
            {unitsMissing
              ? `أدخل عدد الوحدات في ${PACK_WORD[unitType]} مرة واحدة، وسيحفظه النظام للمرات القادمة.`
              : 'اترك الوزن 1 إذا كان المنتج يباع بالعدد فقط. لمنتج 100غ اختر «غ» واكتب 100.'}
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
              <WeightField
                key={unitType}
                label={bulkInCarton ? 'الوزن في كل وحدة' : 'الوزن في كل كيس'}
                title={bulkInCarton ? 'وزن أو سعة كل وحدة داخل الكرتون' : 'وزن أو سعة كل كيس'}
                value={weightPerUnit}
                allowed={unitType === 'litre' ? ['l', 'cl', 'ml'] : ['kg', 'g']}
                onChange={(w) => set({ weight_per_unit: w })}
                openPad={openPad}
              />
            </div>
          )}
        </div>
      )}

      </div>
      <div className="space-y-4">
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
    </div>
  )
}
