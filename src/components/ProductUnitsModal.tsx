// Fenêtre unique « الوحدات والأثمنة » : comment on achète un produit (carton de
// 12, sac de 25 kg…, prix d'achat) et comment on le vend (unités et prix A..E).
// Ouverte depuis la page Produits, la caisse et la fiche produit. Tout tient sur
// un seul écran.
import { useEffect, useState } from 'react'
import { Plus, Save, ShoppingCart, Tag, Trash2, X } from 'lucide-react'
import { supabase } from '../lib/supabase'
import { newSaleUnitRow, validateSaleUnits } from '../lib/saleUnits'
import { groupProductUnits, saveProductUnits } from '../lib/productUnits'
import { readPurchaseSetup, savePurchaseSetup, type PurchaseSetup } from '../lib/purchaseSetup'
import { markProductsChanged } from '../lib/productSync'
import { applyStockMovement } from '../lib/stockMovements'
import { parseSizeFromName } from '../utils/purchaseSuggest'
import SubmitButton from './SubmitButton'
import { SALE_UNIT_ICONS, type SaleUnitRow } from './SaleUnitsEditor'
import { getTierShortLabel } from '../utils/categoryLabels'
import {
  PRICE_TIERS,
  SALE_UNIT_TYPES,
  baseSaleUnit,
  isBulkUnit,
  isPackUnit,
  normalizeUnitType,
  tierPricesOf,
  unitLabel,

  type TierPrices,
  type UnitType,
} from '../utils/units'

interface Props {
  isOpen: boolean
  productId?: string | null
  onClose: () => void
  onSaved?: () => void | Promise<void>
}

type Row = SaleUnitRow & { virtual?: boolean; base_factor?: number | null }

const TIER_LETTERS = ['A', 'B', 'C', 'D', 'E']
const PURCHASE_UNITS: UnitType[] = ['carton', 'paquet', 'sac', 'kilo', 'litre', 'unit']
const money = (n: number) => (Number.isFinite(n) && n > 0 ? n.toFixed(2) : '—')
const num = (v: string) => (v === '' ? 0 : parseFloat(v.replace(',', '.')) || 0)

/** Unité de base qui correspond à une unité d'achat (sac / kilo -> kilo…). */
const baseForPurchase = (unit: UnitType, current: string): string => {
  if (unit === 'sac' || unit === 'kilo') return 'kilo'
  if (unit === 'litre') return 'litre'
  return isBulkUnit(current) ? 'unit' : current
}

export default function ProductUnitsModal({ isOpen, productId, onClose, onSaved }: Props) {
  const [loading, setLoading] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [name, setName] = useState('')
  const [productCost, setProductCost] = useState(0)
  const [basePrices, setBasePrices] = useState<TierPrices>(tierPricesOf(null))
  const [rows, setRows] = useState<Row[]>([])
  const [otherRows, setOtherRows] = useState<SaleUnitRow[]>([])
  const [duplicates, setDuplicates] = useState(0)
  const [buyUnit, setBuyUnit] = useState<UnitType | null>(null)
  const [buyContent, setBuyContent] = useState(0)
  const [buyPrice, setBuyPrice] = useState(0)
  const [buyWeight, setBuyWeight] = useState<number | null>(null)
  // Quantité achetée à ajouter au stock (facultatif, sans fournisseur)
  const [buyQty, setBuyQty] = useState(0)
  const [stock, setStock] = useState(0)

  useEffect(() => {
    if (!isOpen || !productId) return
    let cancelled = false
    setLoading(true)
    setError(null)
    ;(async () => {
      try {
        let { data: product, error: pErr } = await supabase
          .from('products')
          .select('id, name_ar, stock, cost_price, price_a, price_b, price_c, price_d, price_e, purchase_setup')
          .eq('id', productId)
          .maybeSingle()
        if (pErr) {
          // Colonne purchase_setup absente : on charge sans elle.
          const retry = await supabase
            .from('products')
            .select('id, name_ar, stock, cost_price, price_a, price_b, price_c, price_d, price_e')
            .eq('id', productId)
            .maybeSingle()
          product = retry.data as any
          if (retry.error) throw retry.error
        }
        if (!product) throw new Error('المنتج غير موجود')

        const { data: vData, error: vErr } = await supabase
          .from('product_variants')
          .select('*')
          .eq('product_id', productId)
          .eq('is_active', true)
        if (vErr) throw vErr
        // Toutes les unités du produit, une seule ligne par unité
        const grouped = groupProductUnits((vData || []) as any[])
        const mine = grouped.rows as Row[]
        // Prix enregistrés, niveau par niveau : variante par défaut si renseigné,
        // sinon prix du produit (même règle que la caisse). Avant, dès qu'un seul
        // niveau existait sur la variante, les autres s'affichaient vides.
        const base = baseSaleUnit(mine)
        const pvPrices = tierPricesOf(mine.find(r => normalizeUnitType(r.unit_type) === base) as any)
        const productPrices = tierPricesOf(product as any)
        const prices = {} as TierPrices
        for (const t of PRICE_TIERS) prices[t] = pvPrices[t] > 0 ? pvPrices[t] : productPrices[t]
        const list: Row[] = [...mine]
        if (!list.some(r => normalizeUnitType(r.unit_type) === base)) {
          list.unshift({ ...newSaleUnitRow(base), virtual: true } as Row)
        }

        const setup = readPurchaseSetup((product as any).purchase_setup)
        if (cancelled) return
        setName((product as any).name_ar || '')
        setProductCost(Number((product as any).cost_price) || 0)
        setStock(Number((product as any).stock) || 0)
        setBuyQty(0)
        setBasePrices(prices)
        setRows(sortRows(list))
        setOtherRows(grouped.others as any[])
        setDuplicates(grouped.duplicates.length)
        if (setup) {
          // Ancien format « kilo, sac de 25 kg » -> sac de 25, prix du sac.
          if (isBulkUnit(setup.unit_type) && setup.packaging_mode === 'sachet' && Number(setup.weight_per_unit) > 1) {
            setBuyUnit('sac')
            setBuyContent(Number(setup.weight_per_unit))
            setBuyPrice(Number(((Number(setup.unit_price) || 0) * Number(setup.weight_per_unit)).toFixed(2)))
            setBuyWeight(null)
          } else {
            setBuyUnit(setup.unit_type)
            setBuyContent(Number(setup.units_per_carton) || 0)
            setBuyPrice(Number(setup.unit_price) || 0)
            setBuyWeight(setup.weight_per_unit)
          }
        } else {
          setBuyUnit(null)
          setBuyContent(0)
          setBuyPrice(0)
          setBuyWeight(null)
        }
      } catch (e: any) {
        if (!cancelled) setError(e?.message || 'تعذر تحميل المنتج')
      } finally {
        if (!cancelled) setLoading(false)
      }
    })()
    return () => { cancelled = true }
  }, [isOpen, productId])

  if (!isOpen) return null

  const base = baseSaleUnit(rows)
  const packBuy = Boolean(buyUnit && isPackUnit(buyUnit))
  // Poids (kg / L) d'une pièce : facteur enregistré, sinon taille dans le nom (200غ -> 0,2)
  const baseFactor = Number(rows.find(r => normalizeUnitType(r.unit_type) === base)?.base_factor) || 1
  const stockInBulk = base === 'unit' && baseFactor !== 1
  const nameWeight = parseSizeFromName(name)?.amount || 0
  const pieceWeight = stockInBulk ? baseFactor : nameWeight
  // Acheté en vrac (kilo) et vendu à la pièce
  const bulkForPiece = Boolean(buyUnit && isBulkUnit(buyUnit) && base === 'unit')
  // Coût d'une unité de base (pièce / kilo) : d'après l'achat, sinon le coût du produit.
  const stockCost = productCost * baseFactor
  const baseCost = !buyUnit || !(buyPrice > 0) ? stockCost
    : packBuy ? buyPrice / (Math.max(1, buyContent) * (buyWeight || 1))
    : bulkForPiece ? (pieceWeight ? buyPrice * pieceWeight : stockCost)
    : buyPrice
  // Unités de STOCK dans 1 unité d'achat
  const buyFactor = packBuy ? Math.max(1, buyContent) * (buyWeight || 1) * baseFactor
    : bulkForPiece ? (stockInBulk ? 1 : pieceWeight ? 1 / pieceWeight : 1)
    : baseFactor
  const stockUnit = stockInBulk ? 'kilo' : base
  const costOfRow = (r: Row) => {
    const unit = normalizeUnitType(r.unit_type)
    if (isBulkUnit(unit) && base === 'unit') return bulkForPiece && buyPrice > 0 ? buyPrice : pieceWeight ? baseCost / pieceWeight : 0
    return baseCost * contentOf(r)
  }
  const contentOf = (r: Row) => (isPackUnit(normalizeUnitType(r.unit_type)) ? Math.max(1, Number(r.quantity_contained) || 1) : 1)

  const patchRow = (index: number, patch: Partial<Row>) => setRows(prev => prev.map((r, i) => (i === index ? { ...r, ...patch } : r)))

  const ensurePackRow = (list: Row[], unit: string, content: number): Row[] => {
    if (!isPackUnit(unit)) return list
    if (list.some(r => normalizeUnitType(r.unit_type) === unit)) {
      return list.map(r => (normalizeUnitType(r.unit_type) === unit && content > 0 ? { ...r, quantity_contained: content } : r))
    }
    return sortRows([...list, { ...newSaleUnitRow(unit), quantity_contained: content } as Row])
  }

  const setBaseUnit = (list: Row[], unit: string): Row[] => {
    const current = baseSaleUnit(list)
    if (current === unit) return list
    const idx = list.findIndex(r => normalizeUnitType(r.unit_type) === current)
    if (list.some(r => normalizeUnitType(r.unit_type) === unit)) return sortRows(list.filter((_, i) => i !== idx))
    if (idx < 0) return sortRows([{ ...newSaleUnitRow(unit), virtual: true } as Row, ...list])
    // Nouvelle unité de base = unité de stock (le poids d'une pièce ne vaut plus pour un kilo)
    return sortRows(list.map((r, i) => (i === idx
      ? { ...r, unit_type: unit, variant_name: unitLabel(unit), base_factor: Number(r.base_factor) > 0 ? 1 : r.base_factor }
      : r)))
  }

  const scalePrices = (prices: TierPrices, k: number) => {
    const out = {} as TierPrices
    for (const t of PRICE_TIERS) out[t] = Number((prices[t] * k).toFixed(2))
    return out
  }

  /** Prix et contenus repris pour l'unité qui remplace l'unité de base supprimée. */
  const switchBase = (unit: string, rest: Row[]): Row[] => {
    const own = tierPricesOf(rest.find(r => normalizeUnitType(r.unit_type) === unit) as any)
    const toBulk = base === 'unit' && isBulkUnit(unit) && pieceWeight > 0
    if (PRICE_TIERS.some(t => own[t] > 0)) setBasePrices(own)
    else if (toBulk) setBasePrices(scalePrices(basePrices, 1 / pieceWeight))
    if (!toBulk) return rest
    // Carton de 10 pièces de 200 g -> 2 kilos
    return rest.map(r => isPackUnit(normalizeUnitType(r.unit_type)) && Number(r.quantity_contained) > 0
      ? { ...r, quantity_contained: Number((Number(r.quantity_contained) * pieceWeight).toFixed(3)) }
      : r)
  }

  const changeBase = (unit: string) => {
    const exists = rows.some(r => normalizeUnitType(r.unit_type) === unit)
    const next = setBaseUnit(rows, unit)
    setRows(exists ? switchBase(unit, next) : next)
  }

  const addUnit = (unit: UnitType) => {
    const row = newSaleUnitRow(unit) as Row
    if (unit === 'unit' && base !== 'unit') {
      // La pièce devient l'unité de base : le kilo garde ses prix, la pièce
      // reçoit prix du kilo × poids quand le poids est dans le nom du produit.
      const kiloPrices = basePrices
      if (nameWeight) row.base_factor = Number((nameWeight * baseFactor).toFixed(6))
      setRows(prev => sortRows([...prev.map(r => normalizeUnitType(r.unit_type) === base ? { ...r, ...kiloPrices, virtual: false } : r), row]))
      if (nameWeight) setBasePrices(scalePrices(kiloPrices, nameWeight))
      return
    }
    if (isBulkUnit(unit) && base === 'unit' && pieceWeight) {
      Object.assign(row, scalePrices(basePrices, 1 / pieceWeight), { base_factor: Number((baseFactor / pieceWeight).toFixed(6)) })
    }
    setRows(prev => sortRows([...prev, row]))
  }

  const chooseBuyUnit = (unit: UnitType) => {
    setBuyUnit(unit)
    setBuyWeight(null)
    const existing = rows.find(r => normalizeUnitType(r.unit_type) === unit)
    const content = isPackUnit(unit) ? Number(existing?.quantity_contained) > 1 ? Number(existing!.quantity_contained) : 0 : 0
    setBuyContent(content)
    const target = baseForPurchase(unit, base)
    // Acheté au kilo et vendu à la pièce dont on connaît le poids (200غ…) : la
    // pièce reste et le kilo est ajouté à côté. Sans poids connu, la pièce n'a
    // pas de sens pour un produit acheté au kilo : le kilo devient l'unité de
    // vente (avant, la pièce restait sélectionnée).
    const keepPiece = isBulkUnit(target) && base === 'unit' && pieceWeight > 0
      && rows.some(r => normalizeUnitType(r.unit_type) === 'unit')
    const saleRows = (prev: Row[]): Row[] => {
      // Kilo déjà parmi les unités de vente : on n'y touche pas.
      if (isBulkUnit(target) && prev.some(r => normalizeUnitType(r.unit_type) === target)) return prev
      if (!keepPiece) return setBaseUnit(prev, target)
      const kilo = newSaleUnitRow(target) as Row
      Object.assign(kilo, scalePrices(basePrices, 1 / pieceWeight), { base_factor: Number((baseFactor / pieceWeight).toFixed(6)) })
      return sortRows([...prev, kilo])
    }
    setRows(prev => ensurePackRow(saleRows(prev), unit, content))
  }

  const changeBuyContent = (n: number) => {
    setBuyContent(n)
    if (buyUnit) setRows(prev => ensurePackRow(prev, buyUnit, n))
  }

  const removeRow = (index: number) => {
    const row = rows[index]
    const unit = normalizeUnitType(row.unit_type)
    const rest = rows.filter((_, i) => i !== index)
    if (unit === base && !rest.some(r => ['unit', 'kilo', 'litre'].includes(normalizeUnitType(r.unit_type)))) {
      alert('هذه هي الوحدة الأساسية الوحيدة. يمكنك تغييرها من القائمة، أو إضافة وحدة أخرى (pièce أو كيلو) ثم حذفها.')
      return
    }
    if (row.id && !confirm(`حذف « ${unitLabel(unit)} » من وحدات البيع؟\nالفواتير القديمة تبقى كما هي. يتم الحذف عند الضغط على « حفظ ».`)) return
    if (unit === buyUnit) { setBuyUnit(null); setBuyContent(0); setBuyPrice(0); setBuyWeight(null) }
    setRows(unit === base ? switchBase(baseSaleUnit(rest), rest) : rest)
  }

  const handleSave = async () => {
    if (!productId) return
    setError(null)
    if (packBuy && !(buyContent > 1)) {
      setError(`أدخل عدد ${unitLabel(base)} في ${unitLabel(buyUnit)}`)
      return
    }
    // Une pièce « virtuelle » seule n'a pas besoin d'exister en base ; avec un carton
    // oui : c'est la ligne principale à laquelle il est rattaché.
    const toSave = rows.length > 1 ? rows : rows.filter(r => !(r.virtual && normalizeUnitType(r.unit_type) === 'unit'))
    const invalid = validateSaleUnits(toSave)
    if (invalid) { setError(invalid); return }
    const units = toSave.map(r => normalizeUnitType(r.unit_type))
    if (new Set(units).size !== units.length) { setError('نفس الوحدة مكررة، احذف واحدة'); return }

    if (buyQty > 0 && !buyUnit) { setError('اختر كيف نشتريه (كرتون، كيس…) قبل إدخال الكمية'); return }

    setSaving(true)
    try {
      // Coût par unité de stock
      const cost = Number((baseCost / baseFactor).toFixed(4))
      const addedBase = buyUnit && buyQty > 0 ? buyQty * buyFactor : 0
      const productPatch: Record<string, unknown> = { ...basePrices }
      if (buyUnit && buyPrice > 0) {
        // Avec une entrée en stock : coût moyen pondéré ; sinon dernier prix d'achat.
        if (addedBase > 0) {
          const { data: fresh } = await supabase.from('products').select('stock, cost_price').eq('id', productId).maybeSingle()
          const oldStock = Math.max(0, Number((fresh as any)?.stock) || 0)
          const oldCost = Number((fresh as any)?.cost_price) || 0
          productPatch.cost_price = oldStock > 0 && oldCost > 0
            ? Number(((oldStock * oldCost + addedBase * cost) / (oldStock + addedBase)).toFixed(4))
            : cost
        } else {
          productPatch.cost_price = cost
        }
      }
      const { error: pErr } = await supabase.from('products').update(productPatch).eq('id', productId)
      if (pErr) throw pErr
      await saveProductUnits({
        productId,
        rows: toSave,
        others: otherRows,
        basePrices,
        costOf: r => ((buyUnit && buyPrice > 0) || !r.id) && costOfRow(r as Row) > 0 ? Number(costOfRow(r as Row).toFixed(4)) : null,
      })

      const setup: PurchaseSetup | null = buyUnit
        ? {
            unit_type: buyUnit,
            units_per_carton: packBuy ? buyContent : null,
            weight_per_unit: packBuy ? buyWeight : null,
            packaging_mode: 'none',
            unit_price: buyPrice > 0 ? buyPrice : null,
          }
        : null
      await savePurchaseSetup(productId, setup)

      if (addedBase > 0) {
        await applyStockMovement({
          productId,
          delta: addedBase,
          type: 'purchase',
          referenceType: 'manual',
          note: `شراء من بطاقة المنتج: ${buyQty} ${unitLabel(buyUnit)}${buyPrice > 0 ? ` × ${buyPrice}` : ''}`,
        })
      }

      markProductsChanged()
      await onSaved?.()
      onClose()
    } catch (e: any) {
      setError(e?.message || 'تعذر الحفظ')
    } finally {
      setSaving(false)
    }
  }

  const unusedUnits = SALE_UNIT_TYPES.filter(u => !rows.some(r => normalizeUnitType(r.unit_type) === u))
  const contentLabel = unitLabel(base)

  return (
    <div className="fixed inset-0 z-[80] bg-black/50 flex items-center justify-center p-2" dir="rtl" onClick={onClose}>
      <div
        className="bg-white rounded-2xl shadow-2xl w-full max-w-3xl max-h-[98dvh] flex flex-col overflow-hidden"
        onClick={e => e.stopPropagation()}
      >
        {/* En-tête */}
        <div className="flex items-center gap-2 px-4 py-2.5 border-b bg-gray-50">
          <div className="flex-1 min-w-0">
            <div className="text-xs text-gray-500">الوحدات والأثمنة</div>
            <div className="font-bold text-gray-900 truncate">{name || '...'}</div>
          </div>
          <button type="button" onClick={onClose} className="p-2 rounded-full hover:bg-gray-200" aria-label="إغلاق">
            <X size={20} />
          </button>
        </div>

        {loading ? (
          <div className="p-10 text-center text-gray-500">جاري التحميل...</div>
        ) : (
          <div className="p-3 space-y-3 overflow-y-auto">
            {/* 1. Achat */}
            <section className="rounded-xl border-2 border-amber-200 bg-amber-50/60 p-3 space-y-2">
              <div className="flex items-center gap-2 font-bold text-amber-900">
                <ShoppingCart size={18} /> كيف نشتريه؟
              </div>
              <div className="grid grid-cols-6 gap-1.5">
                {PURCHASE_UNITS.map(u => {
                  const Icon = SALE_UNIT_ICONS[u]
                  const active = buyUnit === u
                  return (
                    <button
                      key={u}
                      type="button"
                      onClick={() => chooseBuyUnit(u)}
                      className={`flex flex-col items-center gap-0.5 rounded-lg border-2 py-1.5 text-xs font-bold ${
                        active ? 'border-amber-500 bg-amber-100 text-amber-900' : 'border-gray-200 bg-white text-gray-600'
                      }`}
                    >
                      <Icon size={18} />
                      {unitLabel(u)}
                    </button>
                  )
                })}
              </div>
              {buyUnit && (
                <div className="grid grid-cols-4 gap-2 items-end">
                  {packBuy ? (
                    <label className="block">
                      <span className="block text-[11px] font-bold text-gray-600 mb-0.5">فيه كم {contentLabel}؟</span>
                      <input
                        type="number" min="1" inputMode="decimal"
                        value={buyContent || ''}
                        onChange={e => changeBuyContent(num(e.target.value))}
                        className={`w-full h-9 px-2 border rounded-lg text-sm ${buyContent > 1 ? 'border-gray-300 bg-white' : 'border-amber-500 bg-white'}`}
                        placeholder={buyUnit === 'sac' ? '25' : '12'}
                      />
                    </label>
                  ) : (
                    <div className="text-xs text-gray-500 pb-2">يشترى بـ{unitLabel(buyUnit)}</div>
                  )}
                  <label className="block">
                    <span className="block text-[11px] font-bold text-gray-600 mb-0.5">ثمن شراء 1 {unitLabel(buyUnit)}</span>
                    <input
                      type="number" min="0" step="0.01" inputMode="decimal"
                      value={buyPrice || ''}
                      onChange={e => setBuyPrice(num(e.target.value))}
                      className="w-full h-9 px-2 border border-gray-300 rounded-lg text-sm bg-white"
                      placeholder="0.00"
                    />
                  </label>
                  <div className="h-9 rounded-lg bg-white border border-amber-200 flex items-center justify-center text-sm">
                    <span className="text-gray-500 ml-1">1 {unitLabel(base)} =</span>
                    <b className="text-amber-800">{money(baseCost)}</b>
                  </div>
                  <label className="block">
                    <span className="block text-[11px] font-bold text-gray-600 mb-0.5">كم اشتريت؟ (اختياري)</span>
                    <input
                      type="number" min="0" inputMode="decimal"
                      value={buyQty || ''}
                      onChange={e => setBuyQty(Math.max(0, num(e.target.value)))}
                      className="w-full h-9 px-2 border border-gray-300 rounded-lg text-sm bg-white"
                      placeholder={`0 ${unitLabel(buyUnit)}`}
                    />
                  </label>
                </div>
              )}
              <div className="flex flex-wrap items-center gap-x-3 text-xs">
                <span className="rounded-full bg-white border border-amber-200 px-2 py-0.5">
                  المخزون الحالي: <b>{Number(stock.toFixed(3))} {unitLabel(stockUnit)}</b>
                </span>
                {buyUnit && buyQty > 0 && (
                  <span className="font-bold text-emerald-700">
                    + {Number((buyQty * buyFactor).toFixed(3))} {unitLabel(stockUnit)} → {Number((stock + buyQty * buyFactor).toFixed(3))} {unitLabel(stockUnit)}
                  </span>
                )}
              </div>
            </section>

            {/* 2. Vente */}
            <section className="rounded-xl border-2 border-emerald-200 p-3 space-y-2">
              <div className="flex items-center gap-2 font-bold text-emerald-900">
                <Tag size={18} /> كيف نبيعه؟
                <span className="text-[11px] font-normal text-gray-500">ثمن فارغ = يحسب تلقائيا (ثمن {unitLabel(base)} × العدد)</span>
              </div>
              {duplicates > 0 && (
                <div className="text-xs font-bold text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-2 py-1.5">
                  كانت هناك {duplicates} وحدة مكررة لهذا المنتج. ستُزال المكررة عند الضغط على « حفظ ».
                </div>
              )}
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="text-[11px] text-gray-500">
                      <th className="text-right font-bold py-1">الوحدة</th>
                      <th className="font-bold w-16">فيها</th>
                      <th className="font-bold w-16">الشراء</th>
                      {TIER_LETTERS.map(l => <th key={l} className="font-bold w-[72px] whitespace-nowrap">{getTierShortLabel(l)}</th>)}
                      <th className="w-10" />
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((row, index) => {
                      const unit = normalizeUnitType(row.unit_type)
                      const Icon = SALE_UNIT_ICONS[unit] || SALE_UNIT_ICONS.unit
                      const isBase = unit === base
                      const pack = isPackUnit(unit)
                      const content = contentOf(row)
                      return (
                        <tr key={row.id || `new-${index}`} className="border-t border-gray-100">
                          <td className="py-1.5">
                            {isBase ? (
                              <select
                                value={unit}
                                onChange={e => changeBase(e.target.value)}
                                className="h-9 rounded-lg border border-emerald-300 bg-emerald-50 px-1 text-sm font-bold"
                                title="الوحدة الأساسية"
                              >
                                {['unit', 'kilo', 'litre'].map(u => <option key={u} value={u}>{unitLabel(u)}</option>)}
                              </select>
                            ) : (
                              <span className="flex items-center gap-1 font-bold text-gray-800"><Icon size={16} className="text-emerald-600" />{unitLabel(unit)}</span>
                            )}
                          </td>
                          <td className="px-1">
                            {pack ? (
                              <input
                                type="number" min="1" inputMode="decimal"
                                value={row.quantity_contained || ''}
                                onChange={e => {
                                  const n = num(e.target.value)
                                  patchRow(index, { quantity_contained: n })
                                  if (unit === buyUnit) setBuyContent(n)
                                }}
                                className={`w-full h-9 px-1 text-center border rounded-lg ${content > 1 ? 'border-gray-300' : 'border-amber-500 bg-amber-50'}`}
                              />
                            ) : (
                              <div className="text-center text-gray-400">1</div>
                            )}
                          </td>
                          <td className="px-1 text-center text-xs text-gray-600">{money(costOfRow(row))}</td>
                          {PRICE_TIERS.map(tier => {
                            const value = isBase ? basePrices[tier] : Number(row[tier]) || 0
                            const proposed = pack ? (basePrices[tier] || 0) * content : 0
                            const rowCost = costOfRow(row)
                            const below = value > 0 && rowCost > 0 && value < rowCost
                            return (
                              <td key={tier} className="px-0.5">
                                <input
                                  type="number" min="0" step="0.01" inputMode="decimal"
                                  value={value || ''}
                                  placeholder={!isBase && proposed > 0 ? proposed.toFixed(2) : ''}
                                  onChange={e => {
                                    const v = num(e.target.value)
                                    if (isBase) setBasePrices(prev => ({ ...prev, [tier]: v }))
                                    else patchRow(index, { [tier]: v } as Partial<Row>)
                                  }}
                                  className={`w-full h-9 px-1 text-center border rounded-lg placeholder:text-gray-300 ${below ? 'border-red-400 bg-red-50' : 'border-gray-300'}`}
                                  title={below ? 'أقل من ثمن الشراء' : undefined}
                                />
                              </td>
                            )
                          })}
                          <td className="text-center">
                            <button type="button" onClick={() => removeRow(index)} className="p-2 rounded-lg bg-red-50 text-red-600 hover:bg-red-100" title={`حذف ${unitLabel(unit)}`} aria-label={`حذف ${unitLabel(unit)}`}>
                              <Trash2 size={16} />
                            </button>
                          </td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              </div>
              {unusedUnits.length > 0 && (
                <div className="flex flex-wrap gap-1.5">
                  {unusedUnits.map(u => {
                    const Icon = SALE_UNIT_ICONS[u]
                    return (
                      <button
                        key={u}
                        type="button"
                        onClick={() => addUnit(u)}
                        className="flex items-center gap-1 rounded-full border border-gray-200 px-2.5 py-1 text-xs font-bold text-gray-600 hover:border-emerald-500"
                      >
                        <Plus size={12} /><Icon size={14} />{unitLabel(u)}
                      </button>
                    )
                  })}
                </div>
              )}
            </section>
          </div>
        )}

        {/* Pied */}
        <div className="flex items-center gap-2 px-3 py-2.5 border-t bg-gray-50">
          {error && <div className="flex-1 text-sm font-bold text-red-600">{error}</div>}
          <div className="flex gap-2 mr-auto">
            <button type="button" onClick={onClose} className="h-11 px-4 rounded-xl bg-gray-200 font-bold text-gray-700">إلغاء</button>
            <SubmitButton
              type="button"
              onClick={handleSave}
              loading={saving}
              disabled={loading || saving}
              className="h-11 px-6 rounded-xl bg-emerald-600 text-white font-bold flex items-center gap-2"
            >
              <Save size={18} /> حفظ
            </SubmitButton>
          </div>
        </div>
      </div>
    </div>
  )
}

/** Unité de base d'abord, puis l'ordre habituel (pièce, carton, paquet, sac…). */
function sortRows<T extends { unit_type: string }>(list: T[]): T[] {
  const base = baseSaleUnit(list)
  const rank = (u: string) => (u === base ? -1 : SALE_UNIT_TYPES.indexOf(u as UnitType))
  return [...list].sort((a, b) => rank(normalizeUnitType(a.unit_type)) - rank(normalizeUnitType(b.unit_type)))
}
