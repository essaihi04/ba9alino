import { useEffect, useMemo, useState } from 'react'
import { supabase } from '../lib/supabase'
import { BarChart3, ChevronDown, ChevronUp, Users, Package, TrendingUp, Wallet, AlertTriangle } from 'lucide-react'

// Résumé des commandes cochées dans la page Commandes (admin) :
// volume, chiffre d'affaires, encaissé / reste, bénéfice estimé, répartitions.
//
// Bénéfice ESTIMÉ : coût d'achat de chaque ligne =
//   prix d'achat de la variante vendue (product_variants.purchase_price),
//   sinon prix de revient du produit (products.cost_price),
//   sinon prix d'achat de la variante par défaut / « unité ».
// Les lignes sans aucun prix d'achat connu sont comptées à part.

interface Props {
  orders: any[]
}

const money = (n: number) =>
  `${(Number(n) || 0).toLocaleString('fr-FR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} MAD`
const num = (v: any) => Number(v) || 0
const shortDate = (d?: string) => (d ? new Date(d).toLocaleDateString('fr-FR') : '—')

const STATUS_LABELS: Record<string, string> = {
  pending: 'في الانتظار',
  confirmed: 'مؤكد',
  processing: 'قيد المعالجة',
  shipped: 'تم الشحن',
  sold: 'مباع - في انتظار التسليم',
  delivered: 'تم التسليم',
  cancelled: 'ملغي',
  rejected: 'مرفوض',
  completed: 'مكتمل',
}

const STATUS_COLORS: Record<string, string> = {
  pending: 'bg-yellow-100 text-yellow-800',
  confirmed: 'bg-blue-100 text-blue-800',
  processing: 'bg-purple-100 text-purple-800',
  shipped: 'bg-indigo-100 text-indigo-800',
  sold: 'bg-orange-100 text-orange-800',
  delivered: 'bg-green-100 text-green-800',
  cancelled: 'bg-gray-200 text-gray-700',
}

const orderItemsOf = (o: any): any[] => (Array.isArray(o?.order_items) ? o.order_items : Array.isArray(o?.items) ? o.items : [])

export default function OrdersSelectionSummary({ orders }: Props) {
  const [open, setOpen] = useState(true)
  const [costs, setCosts] = useState<{ products: Map<string, any>; variants: Map<string, any[]> } | null>(null)
  const [loadingCosts, setLoadingCosts] = useState(false)

  // Prix d'achat des produits présents dans la sélection
  const productIds = useMemo(() => {
    const set = new Set<string>()
    for (const o of orders) for (const it of orderItemsOf(o)) if (it?.product_id) set.add(String(it.product_id))
    return Array.from(set).sort()
  }, [orders])
  const productKey = productIds.join(',')

  useEffect(() => {
    let cancelled = false
    if (productIds.length === 0) { setCosts({ products: new Map(), variants: new Map() }); return }
    const load = async () => {
      setLoadingCosts(true)
      try {
        const products = new Map<string, any>()
        const variants = new Map<string, any[]>()
        for (let i = 0; i < productIds.length; i += 150) {
          const part = productIds.slice(i, i + 150)
          const [pRes, vRes] = await Promise.all([
            supabase.from('products').select('id, cost_price').in('id', part),
            supabase
              .from('product_variants')
              .select('id, product_id, purchase_price, unit_type, quantity_contained, is_default, primary_variant_id')
              .in('product_id', part),
          ])
          for (const p of pRes.data || []) products.set(String((p as any).id), p)
          for (const v of vRes.data || []) {
            const k = String((v as any).product_id)
            variants.set(k, [...(variants.get(k) || []), v])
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
    const vlist = costs.variants.get(pid) || []
    const vid = it?.variant_id ? String(it.variant_id) : ''
    if (vid) {
      const exact = vlist.find(v => String(v.id) === vid)
      if (exact && num(exact.purchase_price) > 0) return num(exact.purchase_price)
      const group = vlist.filter(v => String(v.primary_variant_id || '') === vid)
      const unitInGroup = group.find(v => v.unit_type === 'unit') || group.find(v => v.is_default) || group[0]
      if (unitInGroup && num(unitInGroup.purchase_price) > 0) return num(unitInGroup.purchase_price)
    }
    const productCost = num(costs.products.get(pid)?.cost_price)
    if (productCost > 0) return productCost
    const fallback = vlist.find(v => v.is_default) || vlist.find(v => v.unit_type === 'unit') || vlist[0]
    if (fallback && num(fallback.purchase_price) > 0) return num(fallback.purchase_price)
    return null
  }

  const stats = useMemo(() => {
    const active = orders.filter(o => !['cancelled', 'rejected'].includes(String(o.status)))
    const cancelled = orders.length - active.length
    const revenue = active.reduce((s, o) => s + num(o.final_amount ?? o.total_amount), 0)
    const paid = active.reduce((s, o) => s + num(o.paid_amount), 0)
    const remaining = active.reduce((s, o) => s + num(o.remaining_amount ?? Math.max(0, num(o.total_amount) - num(o.paid_amount))), 0)

    const clients = new Map<string, { name: string; revenue: number; count: number }>()
    const sellers = new Map<string, { name: string; revenue: number; count: number }>()
    const byStatus = new Map<string, number>()
    const productAgg = new Map<string, { name: string; qty: number; revenue: number }>()
    let qty = 0
    let cost = 0
    let revenueWithCost = 0
    let linesWithoutCost = 0
    let lines = 0
    let minDate = ''
    let maxDate = ''

    for (const o of orders) byStatus.set(String(o.status || '—'), (byStatus.get(String(o.status || '—')) || 0) + 1)

    for (const o of active) {
      const total = num(o.final_amount ?? o.total_amount)
      const cid = String(o.client_id || '')
      if (cid) {
        const c = clients.get(cid) || { name: o.client?.company_name_ar || 'عميل', revenue: 0, count: 0 }
        c.revenue += total; c.count += 1; clients.set(cid, c)
      }
      const sid = String(o.employee?.id || o.employee_id || o.created_by || '')
      if (sid) {
        const sl = sellers.get(sid) || { name: o.employee?.name || 'بدون اسم', revenue: 0, count: 0 }
        sl.revenue += total; sl.count += 1; sellers.set(sid, sl)
      }
      const d = String(o.order_date || o.created_at || '')
      if (d) {
        if (!minDate || d < minDate) minDate = d
        if (!maxDate || d > maxDate) maxDate = d
      }
      for (const it of orderItemsOf(o)) {
        const q = num(it.quantity)
        const lineTotal = num(it.line_total ?? q * num(it.unit_price))
        qty += q
        lines += 1
        const pid = String(it.product_id || it.product_name_ar || '')
        const pa = productAgg.get(pid) || { name: it.product_name_ar || it.product?.name_ar || 'منتج', qty: 0, revenue: 0 }
        pa.qty += q; pa.revenue += lineTotal; productAgg.set(pid, pa)
        const uc = unitCostOf(it)
        if (uc == null) { linesWithoutCost += 1; continue }
        cost += uc * q
        revenueWithCost += lineTotal
      }
    }

    const profit = revenueWithCost - cost
    const margin = revenueWithCost > 0 ? (profit / revenueWithCost) * 100 : 0
    const top = <T extends { revenue: number }>(m: Map<string, T>, n = 5) =>
      Array.from(m.values()).sort((a, b) => b.revenue - a.revenue).slice(0, n)

    return {
      count: orders.length,
      activeCount: active.length,
      cancelled,
      revenue,
      avg: active.length ? revenue / active.length : 0,
      paid,
      remaining,
      clientsCount: clients.size,
      sellersCount: sellers.size,
      qty,
      productsCount: productAgg.size,
      cost,
      profit,
      margin,
      lines,
      linesWithoutCost,
      revenueWithCost,
      minDate,
      maxDate,
      byStatus: Array.from(byStatus.entries()).sort((a, b) => b[1] - a[1]),
      topProducts: top(productAgg),
      topClients: top(clients),
      topSellers: top(sellers, 3),
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [orders, costs])

  if (orders.length === 0) return null

  const Card = ({ label, value, sub, tone = 'text-gray-800' }: { label: string; value: string; sub?: string; tone?: string }) => (
    <div className="bg-white rounded-lg border p-2">
      <p className="text-[11px] text-gray-500">{label}</p>
      <p className={`font-bold text-sm ${tone}`}>{value}</p>
      {sub && <p className="text-[10px] text-gray-400">{sub}</p>}
    </div>
  )

  return (
    <div className="bg-slate-50 border border-slate-200 rounded-lg">
      <button
        type="button"
        onClick={() => setOpen(v => !v)}
        className="w-full flex items-center justify-between px-3 py-2 text-right"
      >
        <span className="flex items-center gap-2 font-bold text-slate-800 text-sm">
          <BarChart3 className="w-4 h-4 text-blue-600" />
          ملخص الطلبات المحددة ({stats.count})
          {stats.cancelled > 0 && (
            <span className="text-[11px] font-normal text-gray-500">— الملغاة ({stats.cancelled}) غير محسوبة في المبالغ</span>
          )}
        </span>
        {open ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
      </button>

      {open && (
        <div className="px-3 pb-3 space-y-3">
          {/* Argent */}
          <div className="grid grid-cols-2 md:grid-cols-4 lg:grid-cols-6 gap-2">
            <Card label="رقم المعاملات" value={money(stats.revenue)} tone="text-blue-700" sub={`${stats.activeCount} طلب`} />
            <Card label="متوسط الطلب" value={money(stats.avg)} />
            <Card label="المدفوع" value={money(stats.paid)} tone="text-green-700" />
            <Card label="الباقي للتحصيل" value={money(stats.remaining)} tone={stats.remaining > 0.009 ? 'text-red-600' : 'text-gray-700'} />
            <Card
              label="الربح التقديري"
              value={loadingCosts ? '…' : money(stats.profit)}
              tone={stats.profit >= 0 ? 'text-emerald-700' : 'text-red-600'}
              sub={loadingCosts ? undefined : `هامش ${stats.margin.toFixed(1)}٪ · تكلفة ${money(stats.cost)}`}
            />
            <Card
              label="الفترة"
              value={stats.minDate ? `${shortDate(stats.minDate)} → ${shortDate(stats.maxDate)}` : '—'}
            />
          </div>

          {/* Volume */}
          <div className="grid grid-cols-2 md:grid-cols-4 gap-2">
            <Card label="العملاء" value={String(stats.clientsCount)} />
            <Card label="البائعون" value={String(stats.sellersCount)} />
            <Card label="عدد المواد" value={stats.qty.toLocaleString('fr-FR')} />
            <Card label="منتجات مختلفة" value={String(stats.productsCount)} />
          </div>

          {!loadingCosts && stats.linesWithoutCost > 0 && (
            <p className="flex items-center gap-1 text-[11px] text-amber-700 bg-amber-50 border border-amber-200 rounded px-2 py-1">
              <AlertTriangle className="w-3.5 h-3.5" />
              {stats.linesWithoutCost} سطر من أصل {stats.lines} بدون ثمن شراء : غير محسوبة في الربح
              ({money(stats.revenue - stats.revenueWithCost)} من رقم المعاملات).
            </p>
          )}

          {/* Statuts */}
          <div className="flex flex-wrap gap-1.5">
            {stats.byStatus.map(([st, n]) => (
              <span key={st} className={`text-xs px-2 py-0.5 rounded-full ${STATUS_COLORS[st] || 'bg-gray-100 text-gray-700'}`}>
                {STATUS_LABELS[st] || st} : {n}
              </span>
            ))}
          </div>

          {/* Tops */}
          <div className="grid grid-cols-1 md:grid-cols-3 gap-2">
            <div className="bg-white rounded-lg border p-2">
              <p className="text-xs font-bold text-gray-700 flex items-center gap-1 mb-1"><Package className="w-3.5 h-3.5" /> أكثر المنتجات مبيعا</p>
              {stats.topProducts.map((p, i) => (
                <div key={i} className="flex justify-between text-xs py-0.5">
                  <span className="truncate text-gray-700 max-w-[60%]">{p.name}</span>
                  <span className="text-gray-500">{p.qty.toLocaleString('fr-FR')} · {money(p.revenue)}</span>
                </div>
              ))}
            </div>
            <div className="bg-white rounded-lg border p-2">
              <p className="text-xs font-bold text-gray-700 flex items-center gap-1 mb-1"><Users className="w-3.5 h-3.5" /> أهم العملاء</p>
              {stats.topClients.map((c, i) => (
                <div key={i} className="flex justify-between text-xs py-0.5">
                  <span className="truncate text-gray-700 max-w-[60%]">{c.name}</span>
                  <span className="text-gray-500">{c.count} · {money(c.revenue)}</span>
                </div>
              ))}
            </div>
            <div className="bg-white rounded-lg border p-2">
              <p className="text-xs font-bold text-gray-700 flex items-center gap-1 mb-1"><TrendingUp className="w-3.5 h-3.5" /> البائعون</p>
              {stats.topSellers.length === 0 && <p className="text-xs text-gray-400">—</p>}
              {stats.topSellers.map((s, i) => (
                <div key={i} className="flex justify-between text-xs py-0.5">
                  <span className="truncate text-gray-700 max-w-[60%]">{s.name}</span>
                  <span className="text-gray-500">{s.count} · {money(s.revenue)}</span>
                </div>
              ))}
            </div>
          </div>

          <p className="text-[10px] text-gray-400 flex items-center gap-1">
            <Wallet className="w-3 h-3" />
            الربح تقديري : ثمن الشراء للمنتج أو للعبوة المباعة، بدون المصاريف.
          </p>
        </div>
      )}
    </div>
  )
}
