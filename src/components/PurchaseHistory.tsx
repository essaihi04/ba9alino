import { Fragment, useMemo, useState } from 'react'
import { ResponsiveContainer, LineChart, Line, XAxis, YAxis, Tooltip, CartesianGrid } from 'recharts'
import { ChevronDown, ChevronUp, TrendingDown, TrendingUp, Minus } from 'lucide-react'
import ListSearchInput from './ListSearchInput'
import { recordMatches } from '../utils/searchNormalize'
import { unitLabel } from '../utils/units'

// Historique d'achat PAR PRODUIT (onglet « سجل المشتريات » de la page Achats).
// Calculé à partir des factures d'achat déjà chargées (purchases.items) :
// pour chaque produit et chaque unité d'achat (carton, kilo...) : nombre
// d'achats, quantité, montant, dernier prix, prix moyen / min / max et
// l'évolution du prix ; un clic affiche chaque achat et la courbe du prix.

export interface PurchaseHistoryLine {
  key: string // product_id|unit_type
  purchaseId: string
  purchaseNumber: string
  date: string // YYYY-MM-DD
  sortKey: string
  supplier: string
  productId: string
  name: string
  sku: string
  unitType: string
  variant: string
  quantity: number
  unitPrice: number
  lineTotal: number
}

const num = (v: any) => {
  const n = Number(v)
  return Number.isFinite(n) ? n : 0
}

// Lignes d'achat à plat, de la plus ancienne à la plus récente
export function buildPurchaseLines(purchases: any[]): PurchaseHistoryLine[] {
  const out: PurchaseHistoryLine[] = []
  for (const p of purchases || []) {
    if (!p || p.status === 'cancelled') continue
    const date = String(p.purchase_date || p.created_at || '').slice(0, 10)
    const sortKey = `${date}|${String(p.created_at || '')}`
    const items = Array.isArray(p.items) ? p.items : []
    for (const it of items) {
      if (!it?.product_id) continue
      const unitType = String(it.unit_type || 'unit')
      out.push({
        key: `${it.product_id}|${unitType}`,
        purchaseId: String(p.id),
        purchaseNumber: String(p.purchase_number || ''),
        date,
        sortKey,
        supplier: p.supplier?.name_ar || p.supplier?.name_en || '—',
        productId: String(it.product_id),
        name: String(it.product_name_ar || it.product_name || 'منتج'),
        sku: String(it.product_sku || ''),
        unitType,
        variant: String(it.primary_variant_name || ''),
        quantity: num(it.quantity),
        unitPrice: num(it.unit_price),
        lineTotal: num(it.line_total ?? num(it.unit_price) * num(it.quantity)),
      })
    }
  }
  return out.sort((a, b) => a.sortKey.localeCompare(b.sortKey))
}

// Derniers achats d'un produit dans une unité (plus récent d'abord)
export function lastPurchasesOf(lines: PurchaseHistoryLine[], productId: string, unitType?: string | null, limit = 3) {
  const key = `${productId}|${unitType || 'unit'}`
  const res: PurchaseHistoryLine[] = []
  for (let i = lines.length - 1; i >= 0 && res.length < limit; i--) {
    if (lines[i].key === key) res.push(lines[i])
  }
  return res
}

type Period = 'all' | 'month' | '30d' | '3m' | 'year' | 'custom'

const fmt = (n: number) => n.toLocaleString('fr-MA', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
const fmtDate = (d: string) => (d ? new Date(d + 'T00:00:00').toLocaleDateString('ar-MA') : '—')

export default function PurchaseHistory({ purchases }: { purchases: any[] }) {
  const [search, setSearch] = useState('')
  const [period, setPeriod] = useState<Period>('all')
  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')
  const [openKey, setOpenKey] = useState<string | null>(null)

  const allLines = useMemo(() => buildPurchaseLines(purchases), [purchases])

  const range = useMemo(() => {
    const today = new Date()
    const iso = (d: Date) => d.toISOString().slice(0, 10)
    if (period === 'month') return [iso(new Date(today.getFullYear(), today.getMonth(), 1)), '']
    if (period === '30d') return [iso(new Date(Date.now() - 29 * 86400000)), '']
    if (period === '3m') return [iso(new Date(today.getFullYear(), today.getMonth() - 2, 1)), '']
    if (period === 'year') return [`${today.getFullYear()}-01-01`, '']
    if (period === 'custom') return [from, to]
    return ['', '']
  }, [period, from, to])

  const lines = useMemo(() => allLines.filter(l =>
    (!range[0] || l.date >= range[0]) && (!range[1] || l.date <= range[1]) &&
    recordMatches({ name_ar: l.name, sku: l.sku, name: l.supplier }, search)
  ), [allLines, range, search])

  const products = useMemo(() => {
    const map = new Map<string, PurchaseHistoryLine[]>()
    for (const l of lines) {
      const list = map.get(l.key)
      if (list) list.push(l)
      else map.set(l.key, [l])
    }
    return [...map.entries()].map(([key, list]) => {
      const qty = list.reduce((s, l) => s + l.quantity, 0)
      const spent = list.reduce((s, l) => s + l.lineTotal, 0)
      const prices = list.map(l => l.unitPrice).filter(p => p > 0)
      const last = list[list.length - 1]
      const prev = list.length > 1 ? list[list.length - 2] : null
      return {
        key,
        name: last.name,
        sku: last.sku,
        unitType: last.unitType,
        count: list.length,
        qty,
        spent,
        last,
        prev,
        avg: qty > 0 ? spent / qty : 0,
        min: prices.length ? Math.min(...prices) : 0,
        max: prices.length ? Math.max(...prices) : 0,
        suppliers: new Set(list.map(l => l.supplier)).size,
        list,
      }
    }).sort((a, b) => b.last.sortKey.localeCompare(a.last.sortKey))
  }, [lines])

  const totalSpent = lines.reduce((s, l) => s + l.lineTotal, 0)
  const invoiceCount = new Set(lines.map(l => l.purchaseId)).size
  const supplierCount = new Set(lines.map(l => l.supplier)).size

  return (
    <div className="space-y-4" dir="rtl">
      {/* Filtres */}
      <div className="sticky top-0 z-20 bg-white rounded-xl shadow-lg p-4 space-y-3">
        <ListSearchInput
          value={search}
          onChange={setSearch}
          placeholder="ابحث عن منتج (الاسم، الباركود) أو مورد..."
          count={products.length}
        />
        <div className="flex flex-wrap items-center gap-2 text-sm">
          {([
            ['all', 'كل الفترات'],
            ['month', 'هذا الشهر'],
            ['30d', 'آخر 30 يوما'],
            ['3m', 'آخر 3 أشهر'],
            ['year', 'هذه السنة'],
            ['custom', 'من / إلى'],
          ] as [Period, string][]).map(([k, label]) => (
            <button
              key={k}
              type="button"
              onClick={() => setPeriod(k)}
              className={`px-3 py-1.5 rounded-full border font-medium ${period === k ? 'bg-green-600 text-white border-green-600' : 'bg-white text-gray-700 border-gray-300 hover:bg-gray-50'}`}
            >
              {label}
            </button>
          ))}
          {period === 'custom' && (
            <span className="flex items-center gap-1">
              <input type="date" value={from} onChange={e => setFrom(e.target.value)} className="border rounded px-2 py-1" />
              <span>→</span>
              <input type="date" value={to} onChange={e => setTo(e.target.value)} className="border rounded px-2 py-1" />
            </span>
          )}
        </div>
        <div className="flex flex-wrap gap-4 text-sm text-gray-700">
          <span>إجمالي المشتريات: <b className="text-gray-900">{fmt(totalSpent)} MAD</b></span>
          <span>{invoiceCount} فاتورة</span>
          <span>{products.length} منتج</span>
          <span>{supplierCount} مورد</span>
        </div>
      </div>

      {/* Produits */}
      <div className="bg-white rounded-xl shadow-lg overflow-hidden">
        {products.length === 0 ? (
          <div className="text-center py-12 text-gray-500">لا توجد مشتريات مطابقة</div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-gray-50 text-gray-800 border-b">
                <tr>
                  <th className="px-3 py-3 text-right">المنتج</th>
                  <th className="px-3 py-3 text-right">الوحدة</th>
                  <th className="px-3 py-3 text-center">مرات الشراء</th>
                  <th className="px-3 py-3 text-center">الكمية</th>
                  <th className="px-3 py-3 text-center">المبلغ</th>
                  <th className="px-3 py-3 text-center">آخر ثمن</th>
                  <th className="px-3 py-3 text-center">المتوسط</th>
                  <th className="px-3 py-3 text-center">أدنى / أعلى</th>
                  <th className="px-3 py-3 text-right">آخر شراء</th>
                  <th className="px-2 py-3"></th>
                </tr>
              </thead>
              <tbody>
                {products.map(p => {
                  const diff = p.prev ? p.last.unitPrice - p.prev.unitPrice : 0
                  const open = openKey === p.key
                  return (
                    <Fragment key={p.key}>
                      <tr
                        onClick={() => setOpenKey(open ? null : p.key)}
                        className={`border-b cursor-pointer hover:bg-green-50 ${open ? 'bg-green-50' : ''}`}
                      >
                        <td className="px-3 py-2">
                          <p className="font-bold text-gray-800">{p.name}</p>
                          {p.sku && <p className="text-[11px] text-gray-500">{p.sku}</p>}
                        </td>
                        <td className="px-3 py-2 text-gray-700">{unitLabel(p.unitType)}</td>
                        <td className="px-3 py-2 text-center">{p.count}</td>
                        <td className="px-3 py-2 text-center">{fmt(p.qty)}</td>
                        <td className="px-3 py-2 text-center font-bold">{fmt(p.spent)}</td>
                        <td className="px-3 py-2 text-center">
                          <span className="font-bold">{fmt(p.last.unitPrice)}</span>
                          {p.prev && Math.abs(diff) > 0.005 && (
                            <span className={`mr-1 inline-flex items-center text-[11px] ${diff > 0 ? 'text-red-600' : 'text-green-600'}`}>
                              {diff > 0 ? <TrendingUp size={12} /> : <TrendingDown size={12} />}
                              {diff > 0 ? '+' : ''}{fmt(diff)}
                            </span>
                          )}
                          {p.prev && Math.abs(diff) <= 0.005 && <Minus size={12} className="inline mr-1 text-gray-400" />}
                        </td>
                        <td className="px-3 py-2 text-center">{fmt(p.avg)}</td>
                        <td className="px-3 py-2 text-center text-gray-600">{fmt(p.min)} / {fmt(p.max)}</td>
                        <td className="px-3 py-2 text-gray-700">
                          {fmtDate(p.last.date)}
                          <span className="block text-[11px] text-gray-500">{p.last.supplier}{p.suppliers > 1 ? ` (+${p.suppliers - 1})` : ''}</span>
                        </td>
                        <td className="px-2 py-2 text-gray-400">{open ? <ChevronUp size={16} /> : <ChevronDown size={16} />}</td>
                      </tr>
                      {open && (
                        <tr key={`${p.key}-detail`} className="bg-gray-50 border-b">
                          <td colSpan={10} className="px-3 py-3">
                            {p.list.length > 1 && (
                              <div className="h-48 mb-3 bg-white rounded-lg border p-2" dir="ltr">
                                <ResponsiveContainer width="100%" height="100%">
                                  <LineChart data={p.list.map(l => ({ date: l.date.slice(5), price: l.unitPrice, supplier: l.supplier }))}>
                                    <CartesianGrid strokeDasharray="3 3" stroke="#e5e7eb" />
                                    <XAxis dataKey="date" tick={{ fontSize: 11 }} />
                                    <YAxis tick={{ fontSize: 11 }} domain={['auto', 'auto']} width={50} />
                                    <Tooltip formatter={(v: any) => [`${fmt(Number(v))} MAD`, 'الثمن']} />
                                    <Line type="monotone" dataKey="price" stroke="#16a34a" strokeWidth={2} dot={{ r: 3 }} />
                                  </LineChart>
                                </ResponsiveContainer>
                              </div>
                            )}
                            <table className="w-full text-xs bg-white rounded-lg border">
                              <thead className="bg-gray-100">
                                <tr>
                                  <th className="px-2 py-2 text-right">التاريخ</th>
                                  <th className="px-2 py-2 text-right">الفاتورة</th>
                                  <th className="px-2 py-2 text-right">المورد</th>
                                  <th className="px-2 py-2 text-center">الكمية</th>
                                  <th className="px-2 py-2 text-center">الثمن</th>
                                  <th className="px-2 py-2 text-center">المجموع</th>
                                </tr>
                              </thead>
                              <tbody>
                                {[...p.list].reverse().map((l, i) => (
                                  <tr key={`${l.purchaseId}-${i}`} className="border-t">
                                    <td className="px-2 py-1.5">{fmtDate(l.date)}</td>
                                    <td className="px-2 py-1.5">{l.purchaseNumber}</td>
                                    <td className="px-2 py-1.5">{l.supplier}</td>
                                    <td className="px-2 py-1.5 text-center">{fmt(l.quantity)}</td>
                                    <td className="px-2 py-1.5 text-center font-bold">{fmt(l.unitPrice)}</td>
                                    <td className="px-2 py-1.5 text-center">{fmt(l.lineTotal)}</td>
                                  </tr>
                                ))}
                              </tbody>
                            </table>
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  )
}
