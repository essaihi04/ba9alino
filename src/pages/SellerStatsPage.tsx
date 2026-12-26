// Statistiques et primes des vendeurs (commerciaux).
import { usePageState } from '../lib/pageState'
// - Période : mois en cours par défaut (1er → fin du mois), semaine, année,
//   depuis l'embauche, ou dates libres.
// - Ventes RÉELLES = commandes livrées du vendeur ; produits regroupés
//   (quantité + montant), dette restante des clients.
// - Prime : % saisi par l'admin pour chaque produit et chaque vendeur
//   (table seller_commission_rates), sur le vendu ou sur l'encaissé.
// - Mensualité (page Employés) incluse ou non, avances déduites ou non.
// - Frais de transport (dépenses « transport » de l'employé, page Employés) :
//   affichés pour la période, et au choix ajoutés au net ou déduits du net.
// - Impression A4 avec choix des parties à imprimer.
import { Fragment, useEffect, useMemo, useRef, useState } from 'react'
import { BarChart3, Printer, RefreshCw, Users } from 'lucide-react'
import { supabase } from '../lib/supabase'
import { fetchOrderBalances, isLegacyOrder } from '../lib/invoiceBalance'
import ListSearchInput from '../components/ListSearchInput'
import SellerAdvancesPanel from '../components/SellerAdvancesPanel'
import { computeAdvances, resolveSelection, toEmployeeTx, txLabel, type EmployeeTx } from '../lib/employeeAdvances'
import { searchMatches } from '../utils/searchNormalize'

type Employee = {
  id: string
  name: string
  advance_limit?: number | null
  role?: string | null
  status?: string | null
  phone?: string | null
  hire_date?: string | null
  salary?: number | null
  monthly_salary?: number | null
}
type TransportMode = 'show' | 'add' | 'deduct'
type Preset = 'month' | 'week' | 'year' | 'hire' | 'custom'
type ProductRow = {
  key: string
  product_id: string | null
  name: string
  unit: string
  qty: number
  amount: number
  collected: number
  orders: number
}
type ClientDebt = { client: string; phone: string; orders: number; total: number; paid: number; remaining: number }

const REAL_SALE_STATUSES = ['delivered', 'sold', 'completed']

const pad = (n: number) => String(n).padStart(2, '0')
const ymd = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
const money = (n: number) => (Number(n) || 0).toLocaleString('fr-MA', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
const qtyFmt = (n: number) => String(Math.round((Number(n) || 0) * 1000) / 1000)
const unitLabel = (u?: string) => {
  switch (String(u || 'unit')) {
    case 'carton': return 'كرتون'
    case 'kilo': case 'kg': return 'كيلو'
    case 'litre': return 'لتر'
    case 'paquet': case 'pack': return 'باكيت'
    case 'sac': return 'كيس'
    default: return 'pièce'
  }
}

function presetRange(preset: Preset, hireDate?: string | null): { from: string; to: string } {
  const now = new Date()
  if (preset === 'week') {
    const d = new Date(now)
    const day = (d.getDay() + 6) % 7 // lundi = 0
    d.setDate(d.getDate() - day)
    const end = new Date(d); end.setDate(d.getDate() + 6)
    return { from: ymd(d), to: ymd(end) }
  }
  if (preset === 'year') return { from: `${now.getFullYear()}-01-01`, to: `${now.getFullYear()}-12-31` }
  if (preset === 'hire') return { from: hireDate ? String(hireDate).slice(0, 10) : '2020-01-01', to: ymd(now) }
  const first = new Date(now.getFullYear(), now.getMonth(), 1)
  const last = new Date(now.getFullYear(), now.getMonth() + 1, 0)
  return { from: ymd(first), to: ymd(last) }
}

async function fetchAll<T = any>(build: (from: number, to: number) => any, size = 1000): Promise<T[]> {
  const out: T[] = []
  for (let from = 0; ; from += size) {
    const { data, error } = await build(from, from + size - 1)
    if (error) throw error
    out.push(...((data || []) as T[]))
    if (!data || data.length < size) break
  }
  return out
}

export default function SellerStatsPage() {
  const [advanceTx, setAdvanceTx] = useState<EmployeeTx[]>([])
  // Avances cochées → montant à retirer du net (rien de coché au départ)
  const [advanceDraft, setAdvanceDraft] = useState<Record<string, string>>({})
  const employeeIdRef = useRef('')
  const [employees, setEmployees] = useState<Employee[]>([])
  const [showAllEmployees, setShowAllEmployees] = usePageState('showAllEmployees', false)
  const [employeeId, setEmployeeId] = useState('')
  const [preset, setPreset] = useState<Preset>('month')
  const [range, setRange] = useState(() => presetRange('month'))
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')

  const [orders, setOrders] = useState<any[]>([])
  const [items, setItems] = useState<any[]>([])
  const [balances, setBalances] = useState<Map<string, { total: number; paid: number; remaining: number }>>(new Map())
  const [rates, setRates] = useState<Record<string, number>>({})
  const [rateDrafts, setRateDrafts] = useState<Record<string, string>>({})
  const [ratesTableMissing, setRatesTableMissing] = useState(false)
  const [bulkRate, setBulkRate] = useState('')

  const [transport, setTransport] = useState<{ date: string; amount: number; description: string }[]>([])
  // Sans choix de l'admin, le net du vendeur ne change pas
  const [transportMode, setTransportMode] = usePageState<TransportMode>('transportMode', 'show')

  const [commissionBase, setCommissionBase] = useState<'sold' | 'collected'>('sold')
  const [includeSalary, setIncludeSalary] = useState(true)
  const [productSearch, setProductSearch] = useState('')
  // Tous les produits sont sélectionnés par défaut ; on mémorise ceux qu'on décoche
  const [excluded, setExcluded] = useState<Set<string>>(new Set())
  const [printParts, setPrintParts] = useState({ summary: true, products: true, debts: true, payout: true, orders: false })

  const employee = employees.find(e => e.id === employeeId) || null

  // Vendeurs
  useEffect(() => {
    ;(async () => {
      const { data } = await supabase
        .from('employees')
        .select('id, name, role, status, phone, hire_date, salary, monthly_salary, advance_limit')
        .order('name')
      const list = (data || []) as Employee[]
      setEmployees(list)
      const firstCommercial = list.find(e => e.role === 'commercial' && e.status !== 'inactive') || list[0]
      if (firstCommercial) setEmployeeId(firstCommercial.id)
    })()
  }, [])

  const visibleEmployees = useMemo(
    () => employees.filter(e => showAllEmployees || (e.role === 'commercial' && e.status !== 'inactive') || e.id === employeeId),
    [employees, showAllEmployees, employeeId]
  )

  const applyPreset = (p: Preset) => {
    setPreset(p)
    if (p !== 'custom') setRange(presetRange(p, employee?.hire_date))
  }

  // Recalculer « depuis l'embauche » quand on change de vendeur
  useEffect(() => {
    if (preset === 'hire') setRange(presetRange('hire', employee?.hire_date))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [employeeId])

  // Autre vendeur : ne jamais garder ses avances ni ses cases cochées
  employeeIdRef.current = employeeId
  useEffect(() => { setAdvanceTx([]); setAdvanceDraft({}) }, [employeeId])

  // Avances, crédits et règlements, toutes dates : une dette ancienne reste due
  const loadAdvances = async (): Promise<EmployeeTx[]> => {
    const tx = await supabase.from('employee_transactions').select('*').eq('employee_id', employeeId)
    if (tx.error) throw tx.error
    const list = toEmployeeTx(tx.data || [])
    if (employeeIdRef.current === employeeId) setAdvanceTx(list)
    return list
  }

  const load = async () => {
    if (!employeeId) return
    setLoading(true)
    setError('')
    try {
      const fromIso = `${range.from}T00:00:00`
      const toIso = `${range.to}T23:59:59.999`
      const ords = await fetchAll((a, b) => supabase
        .from('orders')
        .select('id, order_number, order_date, created_at, status, total_amount, payment_status, client_id, client:clients(company_name_ar, company_name_en, contact_person_phone)')
        .eq('employee_id', employeeId)
        .gte('order_date', fromIso)
        .lte('order_date', toIso)
        .order('order_date', { ascending: false })
        .order('id')
        .range(a, b))
      setOrders(ords)

      const real = ords.filter(o => REAL_SALE_STATUSES.includes(String(o.status)))
      const ids = real.map(o => o.id)
      const its: any[] = []
      for (let i = 0; i < ids.length; i += 150) {
        const chunk = ids.slice(i, i + 150)
        const part = await fetchAll((a, b) => supabase
          .from('order_items')
          .select('order_id, product_id, product_name_ar, quantity, unit_price, line_total, total_price, unit_type, products(name_ar)')
          .in('order_id', chunk)
          .order('id')
          .range(a, b))
        its.push(...part)
      }
      setItems(its)

      const bal = real.length ? await fetchOrderBalances(real) : new Map()
      const simple = new Map<string, { total: number; paid: number; remaining: number }>()
      for (const o of real) {
        const b: any = bal.get(o.id)
        // Total de la facture quand elle existe (même règle que la page
        // Commandes) : une commande vendue plus cher en caisse gardait sinon
        // un faux reste à 0
        const total = b && Number(b.total) > 0 ? Number(b.total) : (Number(o.total_amount) || 0)
        let paid = b ? Number(b.paid) || 0 : 0
        // Anciennes commandes : l'état saisi à la main fait foi (comme la page Commandes)
        if (isLegacyOrder(o)) {
          if (o.payment_status === 'paid') paid = total
          else if (o.payment_status === 'unpaid' && !b?.paid) paid = 0
        }
        paid = Math.min(Math.max(paid, 0), total)
        simple.set(o.id, { total, paid, remaining: Math.max(0, total - paid) })
      }
      setBalances(simple)

      const rr = await supabase.from('seller_commission_rates').select('product_id, percent').eq('employee_id', employeeId)
      if (rr.error) {
        setRatesTableMissing(true)
        setRates({})
      } else {
        setRatesTableMissing(false)
        const map: Record<string, number> = {}
        for (const r of rr.data || []) map[(r as any).product_id] = Number((r as any).percent) || 0
        setRates(map)
      }
      setRateDrafts({})
      setExcluded(new Set())

      await loadAdvances()

      const tr = await supabase
        .from('expenses')
        .select('date, amount, description')
        .eq('category', 'transport')
        .eq('employee_id', employeeId)
        .gte('date', range.from)
        .lte('date', range.to)
        .order('date', { ascending: false })
      if (tr.error) throw tr.error
      setTransport((tr.data || []).map((t: any) => ({
        date: String(t.date || '').slice(0, 10), amount: Number(t.amount) || 0, description: String(t.description || ''),
      })))
    } catch (e: any) {
      console.error('seller stats load error', e)
      setError(e?.message || String(e))
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => { load() /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [employeeId, range.from, range.to])

  // ---------- Calculs ----------
  const realOrders = useMemo(() => orders.filter(o => REAL_SALE_STATUSES.includes(String(o.status))), [orders])
  const otherOrders = useMemo(() => orders.filter(o => !REAL_SALE_STATUSES.includes(String(o.status)) && o.status !== 'cancelled'), [orders])

  const productRows = useMemo<ProductRow[]>(() => {
    const ratioByOrder = new Map<string, number>()
    for (const [id, b] of balances) ratioByOrder.set(id, b.total > 0 ? b.paid / b.total : 0)
    const map = new Map<string, ProductRow & { orderIds: Set<string> }>()
    for (const it of items) {
      const qty = Number(it.quantity) || 0
      if (!qty) continue
      const unit = String(it.unit_type || 'unit')
      const name = String(it.product_name_ar || it.products?.name_ar || 'منتج')
      const key = `${it.product_id || name}|${unit}`
      const amount = Number(it.line_total ?? it.total_price) || qty * (Number(it.unit_price) || 0)
      const row = map.get(key) || { key, product_id: it.product_id || null, name, unit, qty: 0, amount: 0, collected: 0, orders: 0, orderIds: new Set<string>() }
      row.qty += qty
      row.amount += amount
      row.collected += amount * (ratioByOrder.get(it.order_id) ?? 0)
      row.orderIds.add(it.order_id)
      map.set(key, row)
    }
    return Array.from(map.values())
      .map(({ orderIds, ...r }) => ({ ...r, orders: orderIds.size }))
      .sort((a, b) => b.amount - a.amount)
  }, [items, balances])

  const rateOf = (pid: string | null) => (pid ? rates[pid] || 0 : 0)
  const isSelected = (r: ProductRow) => !excluded.has(r.key)
  const commissionOf = (r: ProductRow) => (isSelected(r) ? ((commissionBase === 'sold' ? r.amount : r.collected) * rateOf(r.product_id)) / 100 : 0)
  const toggleProduct = (key: string) => setExcluded(prev => { const n = new Set(prev); if (n.has(key)) n.delete(key); else n.add(key); return n })

  const totals = useMemo(() => {
    let sold = 0, paid = 0, remaining = 0
    for (const b of balances.values()) { sold += b.total; paid += b.paid; remaining += b.remaining }
    const commission = productRows.reduce((s, r) => s + commissionOf(r), 0)
    const selectedRows = productRows.filter(r => !excluded.has(r.key))
    const selectedAmount = selectedRows.reduce((s, r) => s + r.amount, 0)
    const selectedCollected = selectedRows.reduce((s, r) => s + r.collected, 0)
    return { sold, paid, remaining, commission, selectedCount: selectedRows.length, selectedAmount, selectedCollected }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [balances, productRows, rates, commissionBase, excluded])

  const salary = Number(employee?.monthly_salary || employee?.salary || 0)
  const transportTotal = transport.reduce((s, t) => s + t.amount, 0)
  const transportShare = totals.sold > 0 ? `${(transportTotal / totals.sold * 100).toFixed(1)}% من المبيعات` : 'د.م'
  const advances = useMemo(() => computeAdvances(advanceTx), [advanceTx])
  const advanceSelection = resolveSelection(advances.lines, advanceDraft)
  // Retenues déjà enregistrées dans la période : le net reste juste après confirmation
  const recordedDeductions = advanceTx
    .filter(t => t.type === 'salary_deduction' && t.date >= range.from && t.date <= range.to)
    .reduce((s, t) => s + t.amount, 0)
  const netBeforeSelection = totals.commission + (includeSalary ? salary : 0) - recordedDeductions
    + (transportMode === 'add' ? transportTotal : transportMode === 'deduct' ? -transportTotal : 0)
  const payout = netBeforeSelection - advanceSelection.total

  const clientDebts = useMemo<ClientDebt[]>(() => {
    const map = new Map<string, ClientDebt>()
    for (const o of realOrders) {
      const b = balances.get(o.id)
      if (!b) continue
      const key = o.client_id || o.id
      const row = map.get(key) || { client: o.client?.company_name_ar || o.client?.company_name_en || 'زبون', phone: o.client?.contact_person_phone || '', orders: 0, total: 0, paid: 0, remaining: 0 }
      row.orders += 1; row.total += b.total; row.paid += b.paid; row.remaining += b.remaining
      map.set(key, row)
    }
    return Array.from(map.values()).filter(r => r.remaining > 0.009).sort((a, b) => b.remaining - a.remaining)
  }, [realOrders, balances])

  const shownProducts = productRows.filter(r => searchMatches(productSearch, r.name))
  const allShownSelected = shownProducts.length > 0 && shownProducts.every(r => !excluded.has(r.key))
  const toggleAllShown = () => setExcluded(prev => {
    const n = new Set(prev)
    if (allShownSelected) shownProducts.forEach(r => n.add(r.key))
    else shownProducts.forEach(r => n.delete(r.key))
    return n
  })

  // ---------- Pourcentages ----------
  const saveRate = async (productId: string | null, raw: string) => {
    if (!productId || !employeeId) return
    const pct = Math.min(100, Math.max(0, Number(String(raw).replace(',', '.')) || 0))
    const { error: err } = await supabase
      .from('seller_commission_rates')
      .upsert({ employee_id: employeeId, product_id: productId, percent: pct, updated_at: new Date().toISOString() }, { onConflict: 'employee_id,product_id' })
    if (err) { alert(`❌ تعذّر حفظ النسبة: ${err.message}`); return }
    setRates(prev => ({ ...prev, [productId]: pct }))
    setRateDrafts(prev => { const n = { ...prev }; delete n[productId]; return n })
  }

  const applyBulkRate = async () => {
    const pct = Number(String(bulkRate).replace(',', '.'))
    if (!Number.isFinite(pct) || pct < 0 || pct > 100) { alert('أدخل نسبة بين 0 و 100'); return }
    const ids = Array.from(new Set(shownProducts.map(r => r.product_id).filter(Boolean))) as string[]
    if (!ids.length) return
    if (!confirm(`تطبيق ${pct}% على ${ids.length} منتج لهذا البائع؟`)) return
    const rows = ids.map(pid => ({ employee_id: employeeId, product_id: pid, percent: pct, updated_at: new Date().toISOString() }))
    const { error: err } = await supabase.from('seller_commission_rates').upsert(rows, { onConflict: 'employee_id,product_id' })
    if (err) { alert(`❌ ${err.message}`); return }
    setRates(prev => { const n = { ...prev }; ids.forEach(id => { n[id] = pct }); return n })
    setBulkRate('')
  }

  // ---------- Impression ----------
  const printReport = () => {
    const esc = (v: any) => String(v ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' } as Record<string, string>)[c])
    const th = 'border:1px solid #000;padding:4px;background:#eee;'
    const td = 'border:1px solid #000;padding:4px;'
    const sec = (title: string, body: string) => `<h3 style="margin:14px 0 6px;border-bottom:2px solid #000;">${title}</h3>${body}`
    const parts: string[] = []
    if (printParts.summary) parts.push(sec('ملخص', `
      <table style="width:100%;border-collapse:collapse;">
        <tr><td style="${td}">طلبات مسلّمة</td><td style="${td}">${realOrders.length}</td><td style="${td}">طلبات غير مسلّمة</td><td style="${td}">${otherOrders.length}</td></tr>
        <tr><td style="${td}">المبيعات</td><td style="${td}">${money(totals.sold)} د.م</td><td style="${td}">المحصّل</td><td style="${td}">${money(totals.paid)} د.م</td></tr>
        <tr><td style="${td}">الديون المتبقية</td><td style="${td}">${money(totals.remaining)} د.م</td><td style="${td}">العمولة</td><td style="${td}">${money(totals.commission)} د.م</td></tr>
        <tr><td style="${td}">مصاريف النقل</td><td style="${td}" colspan="3">${money(transportTotal)} د.م</td></tr>
      </table>`))
    if (printParts.products) parts.push(sec('المنتجات المباعة', `
      <table style="width:100%;border-collapse:collapse;font-size:12px;">
        <tr><th style="${th}">المنتج</th><th style="${th}">الكمية</th><th style="${th}">المبلغ</th><th style="${th}">المحصّل</th><th style="${th}">%</th><th style="${th}">العمولة</th></tr>
        ${shownProducts.filter(isSelected).map(r => `<tr><td style="${td}">${esc(r.name)}</td><td style="${td}">${qtyFmt(r.qty)} ${unitLabel(r.unit)}</td><td style="${td}">${money(r.amount)}</td><td style="${td}">${money(r.collected)}</td><td style="${td}">${rateOf(r.product_id)}</td><td style="${td}">${money(commissionOf(r))}</td></tr>`).join('')}
        <tr><td style="${td}" colspan="2"><b>المجموع</b></td><td style="${td}"><b>${money(shownProducts.filter(isSelected).reduce((s, r) => s + r.amount, 0))}</b></td><td style="${td}"><b>${money(shownProducts.filter(isSelected).reduce((s, r) => s + r.collected, 0))}</b></td><td style="${td}"></td><td style="${td}"><b>${money(shownProducts.reduce((s, r) => s + commissionOf(r), 0))}</b></td></tr>
      </table>`))
    if (printParts.debts) parts.push(sec('الديون المتبقية عند الزبناء', clientDebts.length ? `
      <table style="width:100%;border-collapse:collapse;font-size:12px;">
        <tr><th style="${th}">الزبون</th><th style="${th}">الهاتف</th><th style="${th}">طلبات</th><th style="${th}">المجموع</th><th style="${th}">المدفوع</th><th style="${th}">الباقي</th></tr>
        ${clientDebts.map(c => `<tr><td style="${td}">${esc(c.client)}</td><td style="${td}">${esc(c.phone)}</td><td style="${td}">${c.orders}</td><td style="${td}">${money(c.total)}</td><td style="${td}">${money(c.paid)}</td><td style="${td}"><b>${money(c.remaining)}</b></td></tr>`).join('')}
        <tr><td style="${td}" colspan="5"><b>المجموع</b></td><td style="${td}"><b>${money(totals.remaining)}</b></td></tr>
      </table>` : '<p>لا توجد ديون.</p>'))
    if (printParts.orders) parts.push(sec('الطلبات', `
      <table style="width:100%;border-collapse:collapse;font-size:11px;">
        <tr><th style="${th}">الرقم</th><th style="${th}">التاريخ</th><th style="${th}">الزبون</th><th style="${th}">الحالة</th><th style="${th}">المجموع</th><th style="${th}">الباقي</th></tr>
        ${orders.filter(o => o.status !== 'cancelled').map(o => { const b = balances.get(o.id); return `<tr><td style="${td}">${esc(o.order_number)}</td><td style="${td}">${String(o.order_date || '').slice(0, 10)}</td><td style="${td}">${esc(o.client?.company_name_ar || '')}</td><td style="${td}">${esc(o.status)}</td><td style="${td}">${money(b ? b.total : (Number(o.total_amount) || 0))}</td><td style="${td}">${b ? money(b.remaining) : '-'}</td></tr>` }).join('')}
      </table>`))
    if (printParts.payout) parts.push(sec('المستحقات', `
      <table style="width:60%;border-collapse:collapse;">
        <tr><td style="${td}">العمولة (${commissionBase === 'sold' ? 'على المبيعات' : 'على المحصّل'})</td><td style="${td}">${money(totals.commission)} د.م</td></tr>
        ${includeSalary ? `<tr><td style="${td}">الأجرة الثابتة</td><td style="${td}">${money(salary)} د.م</td></tr>` : ''}
        ${recordedDeductions > 0 ? `<tr><td style="${td}">اقتطاعات مسجلة في الفترة</td><td style="${td}">- ${money(recordedDeductions)} د.م</td></tr>` : ''}
        ${advanceSelection.picked.map(x => `<tr><td style="${td}">خصم ${txLabel(x.line)} ${x.line.date}${x.amount < x.line.remaining ? ' (جزئي)' : ''}</td><td style="${td}">- ${money(x.amount)} د.م</td></tr>`).join('')}
        ${transportMode !== 'show' ? `<tr><td style="${td}">${transportMode === 'add' ? 'إضافة' : 'خصم'} مصاريف النقل</td><td style="${td}">${transportMode === 'add' ? '+' : '-'} ${money(transportTotal)} د.م</td></tr>` : ''}
        <tr><td style="${td}"><b>الصافي</b></td><td style="${td}"><b>${money(payout)} د.م</b></td></tr>
        ${advances.owed > 0 ? `<tr><td style="${td}">الباقي من التسبيقات والكريدي</td><td style="${td}">${money(advances.owed - advanceSelection.total)} د.م</td></tr>` : ''}
      </table>
      <div style="margin-top:30px;display:flex;justify-content:space-between;"><div>توقيع البائع: ..............</div><div>توقيع الإدارة: ..............</div></div>`))

    const w = window.open('', '_blank', 'width=900,height=1000')
    if (!w) { alert('يرجى السماح بالنوافذ المنبثقة للطباعة'); return }
    w.document.write(`<html><head><title>إحصائيات ${esc(employee?.name || '')}</title>
      <style>@page{size:A4;margin:12mm;} body{font-family:Arial,Tahoma,sans-serif;direction:rtl;color:#000;font-size:13px;} tr{page-break-inside:avoid;}</style></head>
      <body>
        <h2 style="text-align:center;margin:0;">إحصائيات و عمولة البائع</h2>
        <div style="text-align:center;margin:6px 0 10px;"><b>${esc(employee?.name || '')}</b> — من ${range.from} إلى ${range.to}</div>
        ${parts.join('')}
        <script>window.onload=function(){window.print();}</script>
      </body></html>`)
    w.document.close()
  }

  const presets: { key: Preset; label: string }[] = [
    { key: 'month', label: 'هذا الشهر' },
    { key: 'week', label: 'هذا الأسبوع' },
    { key: 'year', label: 'هذه السنة' },
    { key: 'hire', label: 'منذ بداية العمل' },
    { key: 'custom', label: 'فترة مخصصة' },
  ]

  return (
    <div className="space-y-4" dir="rtl">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl md:text-3xl font-bold text-white flex items-center gap-3">
          <BarChart3 size={32} /> إحصائيات و عمولات البائعين
        </h1>
        <div className="flex gap-2">
          <button onClick={load} className="bg-white/20 text-white px-3 py-2 rounded-lg flex items-center gap-2 hover:bg-white/30">
            <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} /> تحديث
          </button>
        </div>
      </div>

      {/* Vendeur + période */}
      <div className="bg-white rounded-xl shadow p-4 space-y-3">
        <div className="flex flex-wrap items-center gap-3">
          <Users className="w-5 h-5 text-indigo-600" />
          <select value={employeeId} onChange={e => setEmployeeId(e.target.value)} className="border rounded-lg px-3 py-2 min-w-[220px]">
            {visibleEmployees.map(e => (
              <option key={e.id} value={e.id}>{e.name}{e.role && e.role !== 'commercial' ? ` (${e.role})` : ''}{e.status === 'inactive' ? ' — غير نشط' : ''}</option>
            ))}
          </select>
          <label className="flex items-center gap-1 text-sm text-gray-600">
            <input type="checkbox" checked={showAllEmployees} onChange={e => setShowAllEmployees(e.target.checked)} /> كل الموظفين
          </label>
          {employee?.hire_date && <span className="text-sm text-gray-500">بداية العمل: {String(employee.hire_date).slice(0, 10)}</span>}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {presets.map(p => (
            <button key={p.key} onClick={() => applyPreset(p.key)}
              className={`px-3 py-1.5 rounded-full text-sm border ${preset === p.key ? 'bg-indigo-600 text-white border-indigo-600' : 'bg-white text-gray-700 hover:bg-gray-50'}`}>
              {p.label}
            </button>
          ))}
          <span className="mx-2 text-gray-400">|</span>
          <label className="text-sm">من</label>
          <input type="date" value={range.from} onChange={e => { setPreset('custom'); setRange(r => ({ ...r, from: e.target.value })) }} className="border rounded px-2 py-1" />
          <label className="text-sm">إلى</label>
          <input type="date" value={range.to} onChange={e => { setPreset('custom'); setRange(r => ({ ...r, to: e.target.value })) }} className="border rounded px-2 py-1" />
        </div>
      </div>

      {error && <div className="bg-red-50 border border-red-200 text-red-700 rounded-lg p-3">{error}</div>}
      {ratesTableMissing && (
        <div className="bg-amber-50 border border-amber-300 text-amber-800 rounded-lg p-3 text-sm">
          جدول نسب العمولة غير موجود بعد في قاعدة البيانات (migration 2026-12-09_seller_commissions.sql). الإحصائيات تعمل، لكن لا يمكن حفظ النسب.
        </div>
      )}

      {/* Résumé */}
      <div className="grid grid-cols-2 md:grid-cols-4 lg:grid-cols-7 gap-3">
        {[
          { label: 'طلبات مسلّمة', value: String(realOrders.length), sub: otherOrders.length ? `+${otherOrders.length} غير مسلّمة` : '', color: 'text-indigo-700' },
          { label: 'المبيعات', value: `${money(totals.sold)}`, sub: 'د.م', color: 'text-blue-700' },
          { label: 'المحصّل', value: `${money(totals.paid)}`, sub: 'د.م', color: 'text-green-700' },
          { label: 'الديون المتبقية', value: `${money(totals.remaining)}`, sub: `${clientDebts.length} زبون`, color: 'text-red-700' },
          { label: 'العمولة', value: `${money(totals.commission)}`, sub: commissionBase === 'sold' ? 'على المبيعات' : 'على المحصّل', color: 'text-purple-700' },
          { label: 'مصاريف النقل', value: `${money(transportTotal)}`, sub: transportShare, color: 'text-teal-700' },
          { label: 'الصافي للبائع', value: `${money(payout)}`, sub: 'د.م', color: 'text-emerald-700' },
        ].map(c => (
          <div key={c.label} className="bg-white rounded-xl shadow p-3">
            <div className="text-xs text-gray-500">{c.label}</div>
            <div className={`text-xl font-bold ${c.color}`}>{c.value}</div>
            <div className="text-xs text-gray-400">{c.sub}</div>
          </div>
        ))}
      </div>

      {/* Calcul de la prime */}
      <div className="bg-white rounded-xl shadow p-4 grid md:grid-cols-2 gap-4">
        <div className="space-y-2">
          <div className="font-bold text-gray-800">حساب العمولة</div>
          <label className="flex items-center gap-2 text-sm">
            <input type="radio" checked={commissionBase === 'sold'} onChange={() => setCommissionBase('sold')} /> على مبلغ المبيعات المسلّمة
          </label>
          <label className="flex items-center gap-2 text-sm">
            <input type="radio" checked={commissionBase === 'collected'} onChange={() => setCommissionBase('collected')} /> على المبلغ المحصّل فقط (بدون الديون)
          </label>
        </div>
        <div className="space-y-2 text-sm">
          <label className="flex items-center justify-between gap-2">
            <span className="flex items-center gap-2"><input type="checkbox" checked={includeSalary} onChange={e => setIncludeSalary(e.target.checked)} /> الأجرة الثابتة (صفحة الموظفين)</span>
            <span className="font-bold">{money(salary)} د.م</span>
          </label>
          <SellerAdvancesPanel
            key={employeeId}
            employeeId={employeeId}
            employeeName={employee?.name || ''}
            limit={Number(employee?.advance_limit) || 0}
            txs={advanceTx}
            draft={advanceDraft}
            setDraft={setAdvanceDraft}
            netBeforeSelection={netBeforeSelection}
            range={range}
            today={ymd(new Date())}
            reload={loadAdvances}
          />
          {recordedDeductions > 0 && (
            <div className="flex items-center justify-between gap-2">
              <span>اقتطاعات مسجلة في هذه الفترة</span>
              <span className="font-bold text-red-600">- {money(recordedDeductions)} د.م</span>
            </div>
          )}
          {advanceSelection.total > 0 && (
            <div className="flex items-center justify-between gap-2">
              <span>المحدد للخصم (غير مؤكد بعد)</span>
              <span className="font-bold text-red-600">- {money(advanceSelection.total)} د.م</span>
            </div>
          )}
          <div className="flex items-center justify-between gap-2">
            <label className="flex items-center gap-2">
              مصاريف النقل
              <select value={transportMode} onChange={e => setTransportMode(e.target.value as TransportMode)} className="border rounded px-2 py-1">
                <option value="show">عرض فقط</option>
                <option value="add">إضافة للصافي</option>
                <option value="deduct">خصم من الصافي</option>
              </select>
            </label>
            <span className="font-bold text-teal-700">{money(transportTotal)} د.م</span>
          </div>
          {transport.length > 0 && (
            <details className="text-xs text-gray-600">
              <summary className="cursor-pointer">تفاصيل النقل ({transport.length})</summary>
              {transport.map((t, i) => (
                <div key={i} className="flex justify-between gap-2 border-t py-1">
                  <span>{t.date} — {t.description}</span><span className="font-bold">{money(t.amount)}</span>
                </div>
              ))}
            </details>
          )}
          <div className="flex items-center justify-between border-t pt-2 text-base">
            <span className="font-bold">الصافي</span>
            <span className="font-bold text-emerald-700">{money(payout)} د.م</span>
          </div>
        </div>
      </div>

      {/* Produits */}
      <div className="bg-white rounded-xl shadow p-4 space-y-3">
        <div className="flex flex-wrap items-center gap-3 justify-between">
          <div className="font-bold text-gray-800">المنتجات المباعة فعلياً ({productRows.length})</div>
          <div className="flex flex-wrap items-center gap-2">
            <ListSearchInput value={productSearch} onChange={setProductSearch} placeholder="بحث عن منتج..." className="w-56" />
            <input value={bulkRate} onChange={e => setBulkRate(e.target.value)} placeholder="%" inputMode="decimal" className="border rounded px-2 py-1 w-16 text-center" />
            <button onClick={applyBulkRate} disabled={ratesTableMissing} className="bg-purple-600 text-white px-3 py-1.5 rounded-lg text-sm disabled:opacity-50">تطبيق على المنتجات المعروضة</button>
          </div>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-gray-50 text-gray-600">
              <tr>
                <th className="p-2 w-8"><input type="checkbox" checked={allShownSelected} onChange={toggleAllShown} title="تحديد / إلغاء الكل" /></th>
                <th className="p-2 text-right">المنتج</th>
                <th className="p-2 text-right">الكمية</th>
                <th className="p-2 text-right">طلبات</th>
                <th className="p-2 text-right">المبلغ</th>
                <th className="p-2 text-right">المحصّل</th>
                <th className="p-2 text-right w-24">النسبة %</th>
                <th className="p-2 text-right">العمولة</th>
              </tr>
            </thead>
            <tbody>
              {loading && <tr><td colSpan={8} className="p-4 text-center text-gray-500">جاري التحميل...</td></tr>}
              {!loading && shownProducts.length === 0 && <tr><td colSpan={8} className="p-4 text-center text-gray-500">لا توجد مبيعات مسلّمة في هذه الفترة</td></tr>}
              {!loading && shownProducts.map(r => {
                const pid = r.product_id
                const draft = pid ? rateDrafts[pid] : undefined
                return (
                  <Fragment key={r.key}>
                    <tr className={`border-t hover:bg-gray-50 ${isSelected(r) ? '' : 'opacity-40'}`}>
                      <td className="p-2"><input type="checkbox" checked={isSelected(r)} onChange={() => toggleProduct(r.key)} /></td>
                      <td className="p-2 font-medium">{r.name}</td>
                      <td className="p-2">{qtyFmt(r.qty)} {unitLabel(r.unit)}</td>
                      <td className="p-2">{r.orders}</td>
                      <td className="p-2">{money(r.amount)}</td>
                      <td className="p-2 text-green-700">{money(r.collected)}</td>
                      <td className="p-2">
                        <input
                          value={draft ?? (pid ? String(rates[pid] ?? '') : '')}
                          disabled={!pid || ratesTableMissing}
                          inputMode="decimal"
                          placeholder="0"
                          onChange={e => pid && setRateDrafts(prev => ({ ...prev, [pid]: e.target.value }))}
                          onBlur={e => { if (pid && draft !== undefined) saveRate(pid, e.target.value) }}
                          onKeyDown={e => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur() }}
                          className="border rounded px-2 py-1 w-20 text-center"
                        />
                      </td>
                      <td className="p-2 font-bold text-purple-700">{money(commissionOf(r))}</td>
                    </tr>
                  </Fragment>
                )
              })}
            </tbody>
            {shownProducts.length > 0 && (
              <tfoot className="bg-gray-50 font-bold">
                <tr>
                  <td className="p-2" colSpan={4}>المجموع ({shownProducts.filter(isSelected).length} محدد)</td>
                  <td className="p-2">{money(shownProducts.filter(isSelected).reduce((s, r) => s + r.amount, 0))}</td>
                  <td className="p-2 text-green-700">{money(shownProducts.filter(isSelected).reduce((s, r) => s + r.collected, 0))}</td>
                  <td className="p-2"></td>
                  <td className="p-2 text-purple-700">{money(shownProducts.reduce((s, r) => s + commissionOf(r), 0))}</td>
                </tr>
              </tfoot>
            )}
          </table>
        </div>
      </div>

      {/* Dettes */}
      <div className="bg-white rounded-xl shadow p-4">
        <div className="font-bold text-gray-800 mb-2">الديون المتبقية عند الزبناء ({clientDebts.length}) — {money(totals.remaining)} د.م</div>
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-gray-50 text-gray-600">
              <tr><th className="p-2 text-right">الزبون</th><th className="p-2 text-right">الهاتف</th><th className="p-2 text-right">طلبات</th><th className="p-2 text-right">المجموع</th><th className="p-2 text-right">المدفوع</th><th className="p-2 text-right">الباقي</th></tr>
            </thead>
            <tbody>
              {clientDebts.length === 0 && <tr><td colSpan={6} className="p-3 text-center text-gray-500">لا توجد ديون</td></tr>}
              {clientDebts.map((c, i) => (
                <tr key={i} className="border-t">
                  <td className="p-2">{c.client}</td><td className="p-2">{c.phone}</td><td className="p-2">{c.orders}</td>
                  <td className="p-2">{money(c.total)}</td><td className="p-2 text-green-700">{money(c.paid)}</td><td className="p-2 font-bold text-red-700">{money(c.remaining)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {/* Total final */}
      <div className="bg-gradient-to-l from-emerald-600 to-emerald-700 text-white rounded-xl shadow p-4">
        <div className="grid grid-cols-2 md:grid-cols-5 gap-3 text-sm">
          <div><div className="opacity-80">المنتجات المحددة</div><div className="text-lg font-bold">{totals.selectedCount} / {productRows.length}</div></div>
          <div><div className="opacity-80">{commissionBase === 'sold' ? 'مبلغ المبيعات المحددة' : 'المحصّل من المنتجات المحددة'}</div><div className="text-lg font-bold">{money(commissionBase === 'sold' ? totals.selectedAmount : totals.selectedCollected)} د.م</div></div>
          <div><div className="opacity-80">العمولة</div><div className="text-lg font-bold">{money(totals.commission)} د.م</div></div>
          <div><div className="opacity-80">الأجرة الثابتة</div><div className="text-lg font-bold">{includeSalary ? money(salary) : '—'}{includeSalary ? ' د.م' : ''}</div>{recordedDeductions + advanceSelection.total > 0 && <div className="text-xs">- تسبيقات وكريدي {money(recordedDeductions + advanceSelection.total)}</div>}{transportMode !== 'show' && <div className="text-xs">{transportMode === 'add' ? '+' : '-'} نقل {money(transportTotal)}</div>}</div>
          <div className="border-r border-white/40 pr-3"><div className="opacity-80">المجموع النهائي</div><div className="text-2xl font-extrabold">{money(payout)} د.م</div></div>
        </div>
      </div>

      {/* Impression */}
      <div className="bg-white rounded-xl shadow p-4 flex flex-wrap items-center gap-4">
        <span className="font-bold text-gray-800">طباعة:</span>
        {([
          ['summary', 'الملخص'],
          ['products', 'المنتجات'],
          ['debts', 'الديون'],
          ['orders', 'لائحة الطلبات'],
          ['payout', 'المستحقات'],
        ] as const).map(([k, label]) => (
          <label key={k} className="flex items-center gap-1 text-sm">
            <input type="checkbox" checked={printParts[k]} onChange={e => setPrintParts(p => ({ ...p, [k]: e.target.checked }))} /> {label}
          </label>
        ))}
        <button onClick={printReport} disabled={!employee || loading} className="bg-gray-800 text-white px-4 py-2 rounded-lg flex items-center gap-2 hover:bg-gray-900 disabled:opacity-50 mr-auto">
          <Printer className="w-4 h-4" /> طباعة
        </button>
      </div>
    </div>
  )
}
