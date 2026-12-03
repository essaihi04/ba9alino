import { useEffect, useMemo, useState } from 'react'
import { X, TrendingUp, Package, Users, Wallet, AlertTriangle, ShoppingCart, BarChart3 } from 'lucide-react'
import {
  ResponsiveContainer, ComposedChart, Bar, Line, XAxis, YAxis, Tooltip, CartesianGrid, Legend,
} from 'recharts'
import { supabase } from '../lib/supabase'
import { invoicePaid, invoiceRemaining, isBillableInvoice } from '../lib/invoiceBalance'

// Rapport de la période choisie dans la page Ventes : chiffre d'affaires,
// bénéfice estimé, nombre de ventes, produits les plus vendus, évolution.
//
// Bénéfice ESTIMÉ : coût de chaque ligne = prix d'achat de l'emballage vendu
// (product_variants.purchase_price, même unité), sinon prix de revient du
// produit (× contenance pour un carton). Lignes sans prix d'achat signalées.

interface Props {
  invoices: any[]
  from: string
  to: string
  periodName?: string
  onClose: () => void
}

const num = (v: any) => Number(v) || 0
const money = (n: number) =>
  `${(Number(n) || 0).toLocaleString('fr-FR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} MAD`
const dayKey = (d: string) => String(d || '').slice(0, 10)

type Granularity = 'day' | 'week' | 'month' | 'year'
const GRANULARITIES: { key: Granularity; label: string }[] = [
  { key: 'day', label: 'يوم' },
  { key: 'week', label: 'أسبوع' },
  { key: 'month', label: 'شهر' },
  { key: 'year', label: 'سنة' },
]
// Clé de regroupement triable + libellé affiché
const bucketOf = (iso: string, g: Granularity): { key: string; label: string } => {
  const k = dayKey(iso)
  if (!k) return { key: '', label: '—' }
  const d = new Date(k + 'T00:00:00')
  if (g === 'year') return { key: k.slice(0, 4), label: k.slice(0, 4) }
  if (g === 'month') return { key: k.slice(0, 7), label: `${k.slice(5, 7)}/${k.slice(0, 4)}` }
  if (g === 'week') {
    const monday = new Date(d)
    monday.setDate(d.getDate() - ((d.getDay() + 6) % 7))
    const mk = `${monday.getFullYear()}-${String(monday.getMonth() + 1).padStart(2, '0')}-${String(monday.getDate()).padStart(2, '0')}`
    return { key: mk, label: `أسبوع ${monday.toLocaleDateString('fr-FR', { day: '2-digit', month: '2-digit' })}` }
  }
  return { key: k, label: d.toLocaleDateString('fr-FR', { day: '2-digit', month: '2-digit' }) }
}

const unitLabel = (u?: string) => {
  switch (String(u || 'unit')) {
    case 'carton': return 'كرتون'
    case 'kilo': case 'kg': return 'كيلو'
    case 'litre': return 'لتر'
    case 'paquet': case 'pack': return 'باكيت'
    case 'sac': return 'كيس'
    default: return 'وحدة'
  }
}

const methodLabel = (m?: string) => {
  switch (String(m || '')) {
    case 'cash': return 'نقدا'
    case 'check': case 'cheque': return 'شيك'
    case 'card': return 'بطاقة'
    case 'bank_transfer': case 'transfer': return 'تحويل'
    case 'credit': case 'debt': return 'كريدي'
    default: return m || 'غير محدد'
  }
}

export default function SalesPeriodReport({ invoices, from, to, periodName, onClose }: Props) {
  const sales = useMemo(() => invoices.filter(isBillableInvoice), [invoices])
  const [costs, setCosts] = useState<{ products: Map<string, any>; variants: Map<string, any[]> } | null>(null)
  const [loadingCosts, setLoadingCosts] = useState(true)
  // Regroupement du graphique : choisi selon la durée de la période, modifiable
  const [granularity, setGranularity] = useState<Granularity>(() => {
    const keys = invoices.map((i: any) => dayKey(i.invoice_date || i.created_at)).filter(Boolean).sort()
    if (keys.length < 2) return 'day'
    const spanDays = (new Date(keys[keys.length - 1]).getTime() - new Date(keys[0]).getTime()) / 86400000
    return spanDays > 730 ? 'year' : spanDays > 120 ? 'month' : spanDays > 31 ? 'week' : 'day'
  })

  const productIds = useMemo(() => {
    const set = new Set<string>()
    for (const inv of sales) for (const it of (Array.isArray(inv.items) ? inv.items : [])) if (it?.product_id) set.add(String(it.product_id))
    return Array.from(set).sort()
  }, [sales])
  const productKey = productIds.join(',')

  useEffect(() => {
    let cancelled = false
    const load = async () => {
      setLoadingCosts(true)
      try {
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
        if (!cancelled) setCosts({ products, variants })
      } catch (e) {
        console.warn('Costs could not be loaded:', e)
        if (!cancelled) setCosts({ products: new Map(), variants: new Map() })
      } finally {
        if (!cancelled) setLoadingCosts(false)
      }
    }
    load()
    return () => { cancelled = true }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [productKey])

  const unitCostOf = (it: any): number | null => {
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

  const report = useMemo(() => {
    let revenue = 0, paid = 0, remaining = 0, qty = 0, cost = 0, revenueWithCost = 0, lines = 0, linesWithoutCost = 0
    const clients = new Set<string>()
    const products = new Map<string, { name: string; unit: string; qty: number; revenue: number; cost: number; costKnown: boolean; sales: number }>()
    const byDay = new Map<string, { label: string; revenue: number; profit: number; count: number }>()
    const byMethod = new Map<string, { revenue: number; count: number }>()
    const sellers = new Map<string, { name: string; revenue: number; count: number }>()

    for (const inv of sales) {
      const total = num(inv.total_amount)
      revenue += total
      paid += invoicePaid(inv)
      remaining += invoiceRemaining(inv)
      const cid = String(inv.client_id || inv.client_name || '')
      if (cid) clients.add(cid)
      const bucket = bucketOf(inv.invoice_date || inv.created_at, granularity)
      const d = bucket.key
      const day = byDay.get(d) || { label: bucket.label, revenue: 0, profit: 0, count: 0 }
      day.revenue += total; day.count += 1
      const m = methodLabel(inv.payment_method)
      const mm = byMethod.get(m) || { revenue: 0, count: 0 }
      mm.revenue += total; mm.count += 1; byMethod.set(m, mm)
      const sid = String(inv.employee?.id || inv.employee_id || '')
      if (sid) {
        const sl = sellers.get(sid) || { name: inv.employee?.name || 'بدون اسم', revenue: 0, count: 0 }
        sl.revenue += total; sl.count += 1; sellers.set(sid, sl)
      }

      let invProfit = 0
      for (const it of (Array.isArray(inv.items) ? inv.items : [])) {
        const q = num(it.quantity)
        const lineTotal = num(it.total ?? it.line_total ?? q * num(it.unit_price))
        qty += q
        lines += 1
        const key = `${it.product_id || it.product_name || it.product_name_ar}|${it.unit_type || 'unit'}`
        const name = it.product_name_ar || it.product_name || costs?.products.get(String(it.product_id))?.name_ar || 'منتج'
        const p = products.get(key) || { name, unit: unitLabel(it.unit_type), qty: 0, revenue: 0, cost: 0, costKnown: true, sales: 0 }
        p.qty += q; p.revenue += lineTotal; p.sales += 1
        const uc = unitCostOf(it)
        if (uc == null) {
          linesWithoutCost += 1
          p.costKnown = false
        } else {
          cost += uc * q
          revenueWithCost += lineTotal
          p.cost += uc * q
          invProfit += lineTotal - uc * q
        }
        products.set(key, p)
      }
      day.profit += invProfit
      byDay.set(d, day)
    }

    const profit = revenueWithCost - cost
    const productList = Array.from(products.values()).sort((a, b) => b.revenue - a.revenue)
    const days = Array.from(byDay.entries())
      .sort((a, b) => a[0].localeCompare(b[0]))
      .map(([d, v]) => ({
        day: d ? v.label : '—',
        'رقم المعاملات': Math.round(v.revenue * 100) / 100,
        'الربح': Math.round(v.profit * 100) / 100,
        'عدد المبيعات': v.count,
      }))

    return {
      count: sales.length,
      revenue, paid, remaining, qty, cost, profit,
      margin: revenueWithCost > 0 ? (profit / revenueWithCost) * 100 : 0,
      avg: sales.length ? revenue / sales.length : 0,
      clients: clients.size,
      productList,
      days,
      lines, linesWithoutCost, uncovered: revenue - revenueWithCost,
      methods: Array.from(byMethod.entries()).sort((a, b) => b[1].revenue - a[1].revenue),
      sellers: Array.from(sellers.values()).sort((a, b) => b.revenue - a.revenue),
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sales, costs, granularity])

  const periodLabel = from && to
    ? (from === to ? new Date(from).toLocaleDateString('fr-FR') : `${new Date(from).toLocaleDateString('fr-FR')} → ${new Date(to).toLocaleDateString('fr-FR')}`)
    : from ? `منذ ${new Date(from).toLocaleDateString('fr-FR')}` : to ? `حتى ${new Date(to).toLocaleDateString('fr-FR')}` : (periodName || 'كل الفترات')

  const Card = ({ label, value, sub, tone = 'text-gray-800', icon }: { label: string; value: string; sub?: string; tone?: string; icon?: any }) => (
    <div className="bg-white rounded-xl border p-3">
      <p className="text-xs text-gray-500 flex items-center gap-1">{icon}{label}</p>
      <p className={`font-bold text-lg ${tone}`}>{value}</p>
      {sub && <p className="text-[11px] text-gray-400">{sub}</p>}
    </div>
  )

  return (
    <div className="fixed inset-0 bg-black/50 z-50 flex items-center justify-center p-2 md:p-4" dir="rtl" onClick={onClose}>
      <div className="bg-gray-50 rounded-2xl shadow-2xl w-full max-w-6xl max-h-[95vh] flex flex-col overflow-hidden" onClick={e => e.stopPropagation()}>
        <div className="bg-gradient-to-l from-blue-700 to-blue-600 text-white px-4 py-3 flex items-center justify-between">
          <div>
            <h2 className="font-bold text-lg flex items-center gap-2"><BarChart3 size={20} /> تقرير المبيعات</h2>
            <p className="text-xs text-blue-100">{periodLabel} · {report.count} عملية بيع (حسب الفلاتر الحالية)</p>
          </div>
          <button onClick={onClose} className="p-2 rounded-lg bg-white/15 hover:bg-white/25" aria-label="إغلاق"><X size={20} /></button>
        </div>

        <div className="overflow-y-auto p-3 md:p-4 space-y-4">
          {report.count === 0 ? (
            <p className="text-center text-gray-500 py-12">لا توجد مبيعات في هذه الفترة</p>
          ) : (
            <>
              <div className="grid grid-cols-2 md:grid-cols-4 lg:grid-cols-6 gap-2">
                <Card label="رقم المعاملات" value={money(report.revenue)} tone="text-blue-700" icon={<TrendingUp size={13} />} />
                <Card
                  label="الربح التقديري"
                  value={loadingCosts ? '…' : money(report.profit)}
                  tone={report.profit >= 0 ? 'text-emerald-700' : 'text-red-600'}
                  sub={loadingCosts ? undefined : `هامش ${report.margin.toFixed(1)}٪`}
                />
                <Card label="عدد المبيعات" value={String(report.count)} sub={`متوسط ${money(report.avg)}`} icon={<ShoppingCart size={13} />} />
                <Card label="المواد المباعة" value={report.qty.toLocaleString('fr-FR')} sub={`${report.productList.length} منتج مختلف`} icon={<Package size={13} />} />
                <Card label="المدفوع" value={money(report.paid)} tone="text-green-700" icon={<Wallet size={13} />} />
                <Card label="الباقي" value={money(report.remaining)} tone={report.remaining > 0.009 ? 'text-red-600' : 'text-gray-700'} sub={`${report.clients} عميل`} icon={<Users size={13} />} />
              </div>

              {!loadingCosts && report.linesWithoutCost > 0 && (
                <p className="flex items-center gap-1 text-xs text-amber-700 bg-amber-50 border border-amber-200 rounded-lg px-2 py-1.5">
                  <AlertTriangle size={14} />
                  {report.linesWithoutCost} سطر من أصل {report.lines} بدون ثمن شراء ({money(report.uncovered)}) : غير محسوبة في الربح.
                </p>
              )}

              {report.days.length > 0 && (
                <div className="bg-white rounded-xl border p-3">
                  <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
                    <h3 className="font-bold text-sm text-gray-700">تطور المبيعات والربح</h3>
                    <div className="flex gap-1">
                      {GRANULARITIES.map(g => (
                        <button
                          key={g.key}
                          onClick={() => setGranularity(g.key)}
                          className={`px-3 py-1 rounded-full text-xs font-semibold ${granularity === g.key ? 'bg-blue-600 text-white' : 'bg-gray-100 text-gray-600 hover:bg-gray-200'}`}
                        >
                          {g.label}
                        </button>
                      ))}
                    </div>
                  </div>
                  <div className="h-64" dir="ltr">
                    <ResponsiveContainer width="100%" height="100%">
                      <ComposedChart data={report.days} margin={{ top: 5, right: 10, left: 0, bottom: 5 }}>
                        <CartesianGrid strokeDasharray="3 3" stroke="#e5e7eb" />
                        <XAxis dataKey="day" tick={{ fontSize: 11 }} />
                        <YAxis yAxisId="left" tick={{ fontSize: 11 }} width={60} />
                        <YAxis yAxisId="right" orientation="right" tick={{ fontSize: 11 }} width={30} allowDecimals={false} />
                        <Tooltip formatter={(v: any) => (typeof v === 'number' ? v.toLocaleString('fr-FR') : v)} />
                        <Legend wrapperStyle={{ fontSize: 12 }} />
                        <Bar yAxisId="left" dataKey="رقم المعاملات" fill="#3b82f6" radius={[4, 4, 0, 0]} />
                        <Line yAxisId="left" type="monotone" dataKey="الربح" stroke="#059669" strokeWidth={2} dot={false} />
                        <Line yAxisId="right" type="monotone" dataKey="عدد المبيعات" stroke="#f59e0b" strokeWidth={2} dot={false} />
                      </ComposedChart>
                    </ResponsiveContainer>
                  </div>
                </div>
              )}

              <div className="bg-white rounded-xl border p-3">
                <h3 className="font-bold text-sm text-gray-700 mb-2">المنتجات المباعة (الأكثر مبيعا أولا)</h3>
                <div className="overflow-x-auto max-h-80 overflow-y-auto">
                  <table className="w-full text-xs">
                    <thead className="bg-gray-50 sticky top-0">
                      <tr className="text-gray-600">
                        <th className="text-right p-2">#</th>
                        <th className="text-right p-2">المنتج</th>
                        <th className="text-right p-2">الوحدة</th>
                        <th className="text-right p-2">الكمية</th>
                        <th className="text-right p-2">عدد المبيعات</th>
                        <th className="text-right p-2">رقم المعاملات</th>
                        <th className="text-right p-2">الربح التقديري</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y">
                      {report.productList.map((p, i) => (
                        <tr key={i} className="hover:bg-blue-50/40">
                          <td className="p-2 text-gray-400">{i + 1}</td>
                          <td className="p-2 font-semibold text-gray-800">{p.name}</td>
                          <td className="p-2 text-gray-600">{p.unit}</td>
                          <td className="p-2">{p.qty.toLocaleString('fr-FR')}</td>
                          <td className="p-2">{p.sales}</td>
                          <td className="p-2 font-semibold">{money(p.revenue)}</td>
                          <td className={`p-2 ${p.costKnown ? (p.revenue - p.cost >= 0 ? 'text-emerald-700' : 'text-red-600') : 'text-gray-400'}`}>
                            {loadingCosts ? '…' : p.costKnown ? money(p.revenue - p.cost) : 'بدون ثمن شراء'}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                <div className="bg-white rounded-xl border p-3">
                  <h3 className="font-bold text-sm text-gray-700 mb-2">حسب نوع الأداء</h3>
                  {report.methods.map(([m, v]) => (
                    <div key={m} className="flex justify-between text-xs py-1 border-b last:border-0">
                      <span>{m}</span>
                      <span className="text-gray-600">{v.count} · {money(v.revenue)}</span>
                    </div>
                  ))}
                </div>
                <div className="bg-white rounded-xl border p-3">
                  <h3 className="font-bold text-sm text-gray-700 mb-2">حسب البائع</h3>
                  {report.sellers.length === 0 && <p className="text-xs text-gray-400">—</p>}
                  {report.sellers.map((s, i) => (
                    <div key={i} className="flex justify-between text-xs py-1 border-b last:border-0">
                      <span>{s.name}</span>
                      <span className="text-gray-600">{s.count} · {money(s.revenue)}</span>
                    </div>
                  ))}
                </div>
              </div>

              <p className="text-[11px] text-gray-400">
                الربح تقديري : ثمن شراء العبوة المباعة، بدون المصاريف. المبالغ حسب الفواتير (بدون المسودات والملغاة).
              </p>
            </>
          )}
        </div>
      </div>
    </div>
  )
}
