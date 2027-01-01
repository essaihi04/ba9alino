import { Fragment, useEffect, useRef, useState } from 'react'
import { useBackHandler } from '../lib/navigation'
import { usePageState, useUpdateEffect } from '../lib/pageState'
import BonSidePanel, { bonNavigation } from '../components/BonSidePanel'
import ReturnFormModal from '../components/ReturnFormModal'
import DeleteSalesModal, { MAX_DELETE } from '../components/DeleteSalesModal'
import { useNavigate } from 'react-router-dom'
import { Search, Eye, Plus, FileText, DollarSign, CheckCircle, Clock, AlertCircle, Package, Barcode, X, Trash2, BarChart3, Undo2 } from 'lucide-react'
import { supabase } from '../lib/supabase'
import { useLiveSync } from '../lib/useLiveSync'
import PhoneFilterToggle from '../components/PhoneFilterToggle'
import { markUnpaid, fetchInvoiceBalance, addToInvoicePaid, invoicePaid, invoiceRemaining, newPaymentNumber, isBillableInvoice } from '../lib/invoiceBalance'
import { useInputPad } from '../components/useInputPad'
import SalesPeriodReport from '../components/SalesPeriodReport'
import ListSearchInput from '../components/ListSearchInput'
import { recordMatches, searchMatches } from '../utils/searchNormalize'
import { getTierShortLabel } from '../utils/categoryLabels'
import { emptyPaymentMeta, insertPaymentRow, paymentMetaColumns } from '../lib/paymentMeta'
import PaymentMetaFields from '../components/PaymentMetaFields'
import GlobalPaymentModal, { GlobalPaymentLink } from '../components/GlobalPaymentModal'
import { PaymentHistoryButton, PaymentHistoryRow } from '../components/PaymentHistory'
import { printPickingTicket, PickingDoc } from '../lib/pickingTicket'

interface Invoice {
  id: string
  invoice_number: string
  invoice_date: string
  client_id: string | null
  client_name: string | null
  client_phone: string | null
  client_address: string | null
  company_name_ar: string | null
  order_id: string | null
  order_number: string | null
  employee_id?: string | null
  employee?: {
    id: string
    name: string
    phone: string
    role: string
    status: string
  }
  warehouse_id?: string | null
  warehouse?: {
    id: string
    name: string
    address?: string
    is_active: boolean
  }
  items?: InvoiceItem[] // JSONB array
  subtotal: number | null
  tax_rate: number | null
  tax_amount: number | null
  discount_amount: number | null
  total_amount: number | null
  paid_amount: number | null
  remaining_amount: number | null
  currency: string | null
  status: string | null
  payment_status: string | null
  payment_method?: string | null
  notes?: string
  created_at: string
  clients?: {
    company_name_ar?: string | null
    company_name_en?: string | null
  }
}

interface InvoiceItem {
  id: string
  product_id: string
  product_name_ar: string
  product_sku: string
  quantity: number
  unit_type: 'unit' | 'kg' | 'carton'
  unit_price: number
  line_total: number
  barcode?: string
  weight?: number
  weight_unit?: string
}

interface Product {
  id: string
  name_ar: string
  name_en?: string
  sku: string
  cost_price?: number
  price_a: number
  price_b: number
  price_c: number
  price_d: number
  price_e: number
  stock: number
  category_id?: string
  image_url?: string
  weight?: number
  weight_unit?: string
  barcode?: string
}

export default function InvoicesPage() {
  const navigate = useNavigate()
  const inputPad = useInputPad()
  const [invoices, setInvoices] = useState<Invoice[]>([])
  // Ventes cochées (pour le bon de rassemblement)
  const [selectedIds, setSelectedIds] = useState<string[]>([])
  // Ventes à supprimer (fenêtre de confirmation)
  const [deleteIds, setDeleteIds] = useState<string[] | null>(null)
  const askDelete = (ids: string[]) => {
    const active = ids.filter(id => invoices.some(inv => inv.id === id && inv.payment_status !== 'cancelled'))
    if (active.length === 0) { alert('هذه المبيعات محذوفة من قبل'); return }
    if (active.length > MAX_DELETE) { alert(`يمكن حذف ${MAX_DELETE} كحد أقصى في كل مرة (محدد : ${active.length})`); return }
    setDeleteIds(active)
  }
  const toggleSelected = (id: string) =>
    setSelectedIds(prev => (prev.includes(id) ? prev.filter(x => x !== id) : [...prev, id]))
  const printSelectedPicking = (productsOnly: boolean) => {
    const list = invoices.filter(inv => selectedIds.includes(inv.id) && !['cancelled', 'draft'].includes(String(inv.status)))
    if (list.length === 0) { alert('لا توجد مبيعات صالحة للتجميع'); return }
    printPickingTicket(async () => {
      const missing = list.filter(inv => !Array.isArray(inv.items) && !itemsById[inv.id]).map(inv => inv.id)
      const fetched: Record<string, any[]> = {}
      for (let i = 0; i < missing.length; i += 100) {
        const { data } = await supabase.from('invoices').select('id, items').in('id', missing.slice(i, i + 100))
        for (const r of (data || []) as any[]) fetched[String(r.id)] = Array.isArray(r.items) ? r.items : []
      }
      return list.map((inv): PickingDoc => {
        const items = (Array.isArray(inv.items) ? inv.items : itemsById[inv.id] || fetched[inv.id] || []) as any[]
        return {
          number: inv.invoice_number || inv.id.slice(0, 8),
          clientName: inv.client_name || inv.clients?.company_name_ar || inv.clients?.company_name_en || inv.company_name_ar || 'عميل عام',
          sellerName: inv.employee?.name || '',
          amount: Number(inv.total_amount) || 0,
          phone: inv.client_phone,
          address: inv.client_address,
          items: items.map(it => ({
            product_id: it?.product_id,
            name: it?.product_name_ar || it?.product_name || it?.name_ar || it?.description || 'منتج',
            quantity: Number(it?.quantity) || 0,
            unit_type: it?.unit_type,
          })),
        }
      })
    }, { productsOnly, kindLabel: 'المبيعات' })
  }
  // Détail des produits (items) chargé à la demande, par facture
  const [itemsById, setItemsById] = useState<Record<string, any[]>>({})
  const itemsRequestedRef = useRef<Set<string>>(new Set())
  const loadItemsFor = async (ids: string[]) => {
    const missing = ids.filter(id => !itemsRequestedRef.current.has(id))
    if (missing.length === 0) return
    missing.forEach(id => itemsRequestedRef.current.add(id))
    const found: Record<string, any[]> = {}
    for (let i = 0; i < missing.length; i += 150) {
      const part = missing.slice(i, i + 150)
      const { data, error } = await supabase.from('invoices').select('id, items').in('id', part)
      if (error) { part.forEach(id => itemsRequestedRef.current.delete(id)); continue }
      for (const r of (data || []) as any[]) found[String(r.id)] = Array.isArray(r.items) ? r.items : []
    }
    setItemsById(prev => ({ ...prev, ...found }))
  }
  const PAGE_SIZE = 50
  const [page, setPage] = usePageState('page', 1)
  const [loading, setLoading] = useState(true)
  const [searchTerm, setSearchTerm] = usePageState('searchTerm', '')
  const [filterStatus, setFilterStatus] = usePageState<string>('filterStatus', 'all')
  const [filterPaymentMethod, setFilterPaymentMethod] = usePageState<string>('filterPaymentMethod', 'all')
  const [filterEmployee, setFilterEmployee] = usePageState<string>('filterEmployee', 'all')
  const [filterWarehouse, setFilterWarehouse] = usePageState<string>('filterWarehouse', 'all')
  const [filterClient, setFilterClient] = usePageState<string>('filterClient', 'all')
  const [filterAmountRange, setFilterAmountRange] = usePageState<string>('filterAmountRange', 'all')
  const [filterPeriod, setFilterPeriod] = usePageState<string>('filterPeriod', 'all')
  const [dateFrom, setDateFrom] = usePageState('dateFrom', '')
  const [dateTo, setDateTo] = usePageState('dateTo', '')
  const [phoneFilters, setPhoneFilters] = useState(false)
  // Bon consulté dans le panneau latéral (rouvert au retour sur la page)
  const [panelInvoiceId, setPanelInvoiceId] = usePageState<string | null>('panelInvoiceId', null)
  // Rapport de période : s'ouvre quand on choisit une date ou une période
  const [showPeriodReport, setShowPeriodReport] = useState(false)
  const [returnInvoiceId, setReturnInvoiceId] = useState<string | null>(null)
  const periodTouchedRef = useRef(false)
  useEffect(() => {
    if (!periodTouchedRef.current) { periodTouchedRef.current = true; return }
    if (dateFrom || dateTo || filterPeriod !== 'all') setShowPeriodReport(true)
  }, [dateFrom, dateTo, filterPeriod])

  // Helper function to format date for input fields
  const toInputDateValue = (dateString: string | null | undefined) => {
    if (!dateString) return ''
    const date = new Date(dateString)
    if (isNaN(date.getTime())) return ''
    return date.toISOString().split('T')[0]
  }
  
  // États pour le modal de création de facture
  const [showCreateModal, setShowCreateModal] = useState(false)
  const [products, setProducts] = useState<Product[]>([])
  const [productPickSearch, setProductPickSearch] = useState('')
  const [selectedProducts, setSelectedProducts] = useState<InvoiceItem[]>([])
  const [formData, setFormData] = useState({
    client_name: '',
    client_phone: '',
    client_address: '',
    notes: ''
  })
  const [loadingProducts, setLoadingProducts] = useState(false)

  // États pour le modal d'ajout de paiement
  const [showPaymentModal, setShowPaymentModal] = useState(false)
  useBackHandler(showPaymentModal, () => setShowPaymentModal(false), 5)
  const [paymentInvoice, setPaymentInvoice] = useState<Invoice | null>(null)
  const [paymentAmount, setPaymentAmount] = useState('')
  const [paymentMethod, setPaymentMethod] = useState('cash')
  const [paymentMeta, setPaymentMeta] = useState(emptyPaymentMeta)
  const [globalClient, setGlobalClient] = useState<{ id: string; name: string } | null>(null)
  const [historyInvoiceId, setHistoryInvoiceId] = useState<string | null>(null)
  const [paymentLoading, setPaymentLoading] = useState(false)

  useEffect(() => {
    loadInvoices()
    loadProducts()
  }, [])

  const loadProducts = async () => {
    setLoadingProducts(true)
    try {
      const { data, error } = await supabase
        .from('products')
        .select(`
          id, 
          name_ar, 
          name_en, 
          sku, 
          price_a, 
          price_b, 
          price_c, 
          price_d, 
          price_e, 
          stock, 
          weight, 
          weight_unit,
          product_variants (
            id,
            unit_type,
            quantity_contained,
            price_a,
            price_b,
            price_c,
            stock,
            is_active,
            is_default
          ),
          warehouse_stock (
            quantity
          )
        `)
        .eq('is_active', true)
        .order('name_ar')

      if (error) throw error
      
      // Calculer le stock disponible pour chaque produit
      const productsWithStock = (data || []).map(product => {
        // Utiliser le stock disponible depuis la table stock si disponible
        // Stock unifié : somme des dépôts (warehouse_stock)
        const whRows: any[] = Array.isArray((product as any).warehouse_stock) ? (product as any).warehouse_stock : []
        const availableStock = whRows.length > 0
          ? whRows.reduce((t: number, r: any) => t + (Number(r?.quantity) || 0), 0)
          : (Number((product as any).stock) || 0)

        return {
          ...product,
          availableStock,
          isLowStock: availableStock < 10,
          isOutOfStock: availableStock <= 0
        }
      })
      
      setProducts(productsWithStock)
    } catch (error) {
      console.error('Error loading products:', error)
    } finally {
      setLoadingProducts(false)
    }
  }

  const getInvoiceTotalQuantity = (invoice: Invoice) => {
    const items = Array.isArray(invoice.items) ? invoice.items : itemsById[invoice.id]
    if (!items || !Array.isArray(items)) return null
    return items.reduce((total: number, item: any) => total + (item.quantity || 0), 0)
  }

  // Générer un code-barres aléatoire
  const generateBarcode = () => {
    return Math.floor(Math.random() * 1000000000000).toString().padStart(12, '0')
  }

  // Ajouter un produit à la facture
  const addProductToInvoice = (product: Product, unitType: 'unit' | 'kg' | 'carton', quantity: number) => {
    // Vérifier le stock disponible
    if (product.availableStock <= 0) {
      alert(`❌ المنتج "${product.name_ar}" غير متوفر في المخزون`)
      return
    }
    
    if (quantity > product.availableStock) {
      alert(`❌ الكمية المطلوبة (${quantity}) تتجاوز المخزون المتاح (${product.availableStock}) للمنتج "${product.name_ar}"`)
      return
    }
    
    const price = unitType === 'unit' ? product.price_a : 
                  unitType === 'kg' ? product.price_b : 
                  product.price_c

    const newItem: InvoiceItem = {
      id: `temp-${Date.now()}-${Math.random()}`,
      product_id: product.id,
      product_name_ar: product.name_ar,
      product_sku: product.sku,
      quantity,
      unit_type: unitType,
      unit_price: price,
      line_total: price * quantity,
      barcode: product.barcode || generateBarcode(),
      weight: product.weight,
      weight_unit: product.weight_unit
    }

    setSelectedProducts([...selectedProducts, newItem])
  }

  // Supprimer un produit de la facture
  const removeProductFromInvoice = (itemId: string) => {
    setSelectedProducts(selectedProducts.filter(item => item.id !== itemId))
  }

  // Calculer le total de la facture
  const calculateTotal = () => {
    return selectedProducts.reduce((total, item) => total + item.line_total, 0)
  }

  // Créer la facture
  const createInvoice = async () => {
    try {
      const invoiceData = {
        invoice_number: `INV-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
        invoice_date: new Date().toISOString(),
        client_name: formData.client_name || 'عميل عام',
        client_phone: formData.client_phone,
        client_address: formData.client_address,
        company_name_ar: 'بقالينو',
        subtotal: calculateTotal(),
        total_amount: calculateTotal(),
        paid_amount: 0,
        remaining_amount: calculateTotal(),
        currency: 'MAD',
        status: 'draft',
        payment_status: 'unpaid',
        notes: formData.notes,
        items: selectedProducts.map(item => ({
          product_id: item.product_id,
          product_name_ar: item.product_name_ar,
          product_sku: item.product_sku,
          quantity: item.quantity,
          unit_type: item.unit_type,
          unit_price: item.unit_price,
          line_total: item.line_total,
          barcode: item.barcode
        }))
      }

      const { data, error } = await supabase
        .from('invoices')
        .insert(invoiceData)
        .select()
        .single()

      if (error) throw error

      // Réinitialiser le formulaire
      setShowCreateModal(false)
      setSelectedProducts([])
      setFormData({
        client_name: '',
        client_phone: '',
        client_address: '',
        notes: ''
      })

      // Recharger les factures
      loadInvoices()
    } catch (error) {
      console.error('Error creating invoice:', error)
    }
  }

  // Changement fait ailleurs (autre PC, téléphone) : la liste suit toute seule
  useLiveSync(['invoices', 'payments', 'returns', 'orders'], () => { loadInvoices(true) })

  const loadInvoices = async (silent = false) => {
    if (!silent) setLoading(true)
    try {
      // Récupérer les factures avec les paiements
      const { data: invoicesData, error: invoicesError } = await supabase
        .from('invoices')
        // Sans la colonne « items » (détail des produits, ~80 % du poids) :
        // chargée seulement pour les lignes affichées et pour le rapport.
        .select(`
          id, invoice_number, order_id, client_id, invoice_date, due_date, status, subtotal, tax_amount, discount_amount, total_amount, amount_paid, amount_due, created_at, updated_at, client_name, client_phone, client_address, company_name_ar, order_number, paid_amount, remaining_amount, created_by, cash_session_id, employee_id, warehouse_id, bank_name, check_number, check_date, debt_due_date, payment_method, check_deposit_date, discount_percent, notes,
          clients (
            company_name_ar,
            company_name_en
          ),
          payments (
            amount,
            order_id,
            payment_method,
            status,
            payment_date,
            created_at
          )
        `)
        .order('created_at', { ascending: false })

      if (invoicesError) throw invoicesError
      
      // Récupérer tous les employés et entrepôts en une seule fois
      const [employeesData, warehousesData] = await Promise.all([
        // Pas de filtre statut: cette map sert uniquement à résoudre le nom du
        // vendeur pour l'affichage. Les commerciaux peuvent ne pas avoir le
        // statut 'active', ils seraient alors absents et le vendeur non affiché.
        supabase.from('employees').select('id, name, phone, role, status'),
        supabase.from('warehouses').select('id, name, address, is_active').eq('is_active', true)
      ])
      
      // Créer des maps pour un accès rapide
      const employeeMap = new Map((employeesData.data || []).map(emp => [emp.id, emp]))
      const warehouseMap = new Map((warehousesData.data || []).map(wh => [wh.id, wh]))

      // Résoudre le vendeur comme la page des commandes : pour une facture liée à
      // une commande, le vendeur est celui de la commande (employee_id || created_by),
      // et non le caissier qui a encaissé la vente.
      const orderIds = [...new Set(
        (invoicesData || []).map((inv: any) => inv.order_id).filter(Boolean)
      )]
      const orderVendeurMap = new Map<string, string>()
      // Ventes dont la marchandise n'est pas encore livrée
      const toDeliverOrders = new Set<string>()
      if (orderIds.length > 0) {
        // Toutes les commandes (petites colonnes) : avant, un filtre .in() avec
        // 1 000+ identifiants dans l'URL, lent voire refusé.
        const { data: ordersData } = await supabase
          .from('orders')
          .select('id, employee_id, created_by, status')
        ;(ordersData || []).forEach((o: any) => {
          const vid = o.employee_id || o.created_by
          if (vid) orderVendeurMap.set(o.id, vid)
          if (o.status === 'sold') toDeliverOrders.add(o.id)
        })
      }
      
      // Enrichir les factures avec les données + recompute paid/remaining/status from payments
      const enrichedInvoices = (invoicesData || []).map((invoice: any) => {
        const payments = Array.isArray(invoice.payments) ? invoice.payments : []
        const completedPaymentsTotal = payments
          .filter((p: any) => p?.status === 'completed')
          .reduce((sum: number, p: any) => sum + Number(p?.amount || 0), 0)

        void completedPaymentsTotal
        // Payé / reste selon la règle commune (paid_amount, amount_paid, paiements)
        const computedPaidAmount = invoicePaid(invoice, payments)
        const computedRemaining = invoiceRemaining(invoice, payments)

        const latestPayment = payments
          .slice()
          .sort((a: any, b: any) => {
            const da = new Date(a?.created_at || a?.payment_date || 0).getTime()
            const db = new Date(b?.created_at || b?.payment_date || 0).getTime()
            return db - da
          })[0]

        const computedPaymentStatus = computedRemaining === 0
          ? 'paid'
          : (computedPaidAmount > 0 ? 'partial' : 'unpaid')

        // Une facture soldée est « payée », même si son statut d'origine était
        // « credit » (avant, elle restait affichée en crédit après paiement)
        const st = String(invoice.status || '')
        // Ticket mis « en attente » à la caisse : ni une vente ni une dette (avant,
        // il apparaissait « غير مدفوعة » comme un deuxième bon du client)
        const special = ['cancelled', 'canceled'].includes(st) ? 'cancelled'
          : (st === 'draft' && !invoice.cash_session_id && !invoice.order_id && computedPaidAmount <= 0.009) ? 'held'
          : null
        const finalPaymentStatus = special ? special : (invoice.payment_status === 'credit' && computedRemaining > 0.009)
          ? 'credit'
          : computedPaymentStatus

        return {
          ...invoice,
          to_deliver: Boolean(invoice.order_id) && toDeliverOrders.has(invoice.order_id),
          paid_amount: computedPaidAmount,
          remaining_amount: computedRemaining,
          payment_method: latestPayment?.payment_method || null,
          payment_status: finalPaymentStatus,
          employee: (() => {
            const vendeurId = (invoice.order_id && orderVendeurMap.get(invoice.order_id)) || invoice.employee_id
            return vendeurId ? employeeMap.get(vendeurId) || null : null
          })(),
          warehouse: invoice.warehouse_id ? warehouseMap.get(invoice.warehouse_id) || null : null,
        }
      })
      
      setInvoices(enrichedInvoices)
    } catch (error) {
      console.error('Error loading invoices:', error)
    } finally {
      setLoading(false)
    }
  }

  // Calculer les statistiques
  // Montants : factures réelles seulement (hors brouillons / annulées), comme
  // la page الديون. Avant, une facture annulée non payée gonflait le « reste ».
  const billableInvoices = invoices.filter(isBillableInvoice)
  const stats = {
    totalInvoices: invoices.filter(inv => inv.payment_status !== 'cancelled').length,
    totalAmount: billableInvoices.reduce((sum, inv) => sum + (inv.total_amount || 0), 0),
    paidAmount: billableInvoices.reduce((sum, inv) => sum + (inv.paid_amount || 0), 0),
    remainingAmount: billableInvoices.reduce((sum, inv) => sum + (inv.remaining_amount || 0), 0),
    paidCount: invoices.filter(inv => (inv.payment_status || '') === 'paid').length,
    partialCount: invoices.filter(inv => (inv.payment_status || '') === 'partial').length,
    creditCount: invoices.filter(inv => (inv.payment_status || '') === 'credit').length,
  }

  const employeeOptions = Array.from(
    new Map(
      invoices
        .filter(invoice => invoice.employee?.id)
        .map(invoice => [invoice.employee!.id, invoice.employee!.name])
    ).entries()
  )

  const warehouseOptions = Array.from(
    new Map(
      invoices
        .filter(invoice => invoice.warehouse?.id)
        .map(invoice => [invoice.warehouse!.id, invoice.warehouse!.name])
    ).entries()
  )

  const clientOptions = Array.from(
    new Map(
      invoices
        .map(invoice => {
          const name = invoice.client_name || invoice.clients?.company_name_ar || invoice.company_name_ar || ''
          return name ? [name, name] : null
        })
        .filter((entry): entry is [string, string] => entry !== null)
    ).entries()
  ).sort((a, b) => a[1].localeCompare(b[1]))

  const filteredInvoices = invoices.filter(invoice => {
    const clientDisplayName = invoice.client_name || invoice.clients?.company_name_ar || invoice.clients?.company_name_en || ''
    const matchesSearch = searchMatches(searchTerm, clientDisplayName, invoice.company_name_ar, invoice.invoice_number, (invoice as any).order_number, invoice.employee?.name)
    
    // Supprimées : seulement avec le filtre « ملغاة »
    const matchesStatus = filterStatus === 'all' ? invoice.payment_status !== 'cancelled' : (invoice.payment_status || '') === filterStatus
    const matchesPaymentMethod = filterPaymentMethod === 'all' || (invoice.payment_method || '') === filterPaymentMethod
    const matchesEmployee = filterEmployee === 'all' || (invoice.employee?.id || '') === filterEmployee
    const matchesWarehouse = filterWarehouse === 'all' || (invoice.warehouse?.id || '') === filterWarehouse
    const matchesClient = filterClient === 'all' || clientDisplayName === filterClient

    const totalAmount = Number(invoice.total_amount || 0)
    const matchesAmountRange =
      filterAmountRange === 'all' ||
      (filterAmountRange === 'low' && totalAmount < 1000) ||
      (filterAmountRange === 'medium' && totalAmount >= 1000 && totalAmount < 5000) ||
      (filterAmountRange === 'high' && totalAmount >= 5000)

    const invoiceDateValue = toInputDateValue(invoice.invoice_date || invoice.created_at)
    const invoiceDate = invoiceDateValue ? new Date(invoiceDateValue) : null
    const today = new Date()
    const startOfToday = new Date(today.getFullYear(), today.getMonth(), today.getDate())

    const matchesPeriod = (() => {
      if (filterPeriod === 'all' || !invoiceDate) return true
      const diffDays = Math.floor((startOfToday.getTime() - invoiceDate.getTime()) / (1000 * 60 * 60 * 24))
      const sameMonth = invoiceDate.getFullYear() === today.getFullYear() && invoiceDate.getMonth() === today.getMonth()

      if (filterPeriod === 'today') return diffDays === 0
      if (filterPeriod === 'yesterday') return diffDays === 1
      if (filterPeriod === 'week') {
        // Semaine en cours (lundi -> aujourd'hui)
        const monday = new Date(startOfToday)
        monday.setDate(startOfToday.getDate() - ((startOfToday.getDay() + 6) % 7))
        return invoiceDate >= monday && diffDays >= 0
      }
      if (filterPeriod === '7days') return diffDays >= 0 && diffDays <= 7
      if (filterPeriod === '30days') return diffDays >= 0 && diffDays <= 30
      if (filterPeriod === 'month') return sameMonth
      if (filterPeriod === 'lastMonth') {
        const lm = new Date(today.getFullYear(), today.getMonth() - 1, 1)
        return invoiceDate.getFullYear() === lm.getFullYear() && invoiceDate.getMonth() === lm.getMonth()
      }
      if (filterPeriod === 'year') return invoiceDate.getFullYear() === today.getFullYear()
      return true
    })()

    const matchesDateFrom = !dateFrom || (invoiceDateValue && invoiceDateValue >= dateFrom)
    const matchesDateTo = !dateTo || (invoiceDateValue && invoiceDateValue <= dateTo)

    return matchesSearch && matchesStatus && matchesPaymentMethod && matchesEmployee && matchesWarehouse && matchesClient && matchesAmountRange && matchesPeriod && matchesDateFrom && matchesDateTo
  })

  // Pagination : 50 ventes par page (avant, les 1 100+ lignes étaient
  // affichées d'un coup, lent à l'ouverture et au défilement).
  const pageCount = Math.max(1, Math.ceil(filteredInvoices.length / PAGE_SIZE))
  const currentPage = Math.min(page, pageCount)
  const pagedInvoices = filteredInvoices.slice((currentPage - 1) * PAGE_SIZE, currentPage * PAGE_SIZE)
  const pagedIdsKey = pagedInvoices.map(inv => inv.id).join(',')
  useEffect(() => {
    if (pagedIdsKey) loadItemsFor(pagedIdsKey.split(','))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pagedIdsKey])
  useUpdateEffect(() => { setPage(1) }, [searchTerm, filterStatus, filterPaymentMethod, filterEmployee, filterWarehouse, filterClient, filterAmountRange, filterPeriod, dateFrom, dateTo])

  // Rapport : il a besoin du détail des produits de toutes les ventes filtrées
  const filteredIdsKey = showPeriodReport ? filteredInvoices.map(inv => inv.id).join(',') : ''
  useEffect(() => {
    if (filteredIdsKey) loadItemsFor(filteredIdsKey.split(','))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filteredIdsKey])
  const reportInvoices = showPeriodReport
    ? filteredInvoices.map(inv => (Array.isArray(inv.items) || !itemsById[inv.id] ? inv : { ...inv, items: itemsById[inv.id] }))
    : filteredInvoices
  const reportReady = !showPeriodReport || filteredInvoices.every(inv => Array.isArray(inv.items) || itemsById[inv.id])

  const getStatusBadge = (status: string) => {
    switch (status) {
      case 'paid':
        return (
          <span className="bg-green-100 text-green-700 px-3 py-1 rounded-full font-bold text-sm flex items-center gap-1">
            <CheckCircle size={14} />
            مدفوعة
          </span>
        )
      case 'partial':
        return (
          <span className="bg-yellow-100 text-yellow-700 px-3 py-1 rounded-full font-bold text-sm flex items-center gap-1">
            <Clock size={14} />
            جزئية
          </span>
        )
      case 'unpaid':
        return (
          <span className="bg-red-100 text-red-700 px-3 py-1 rounded-full font-bold text-sm flex items-center gap-1">
            <AlertCircle size={14} />
            غير مدفوعة
          </span>
        )
      case 'held':
        return (
          <span className="bg-amber-100 text-amber-800 px-3 py-1 rounded-full font-bold text-sm flex items-center gap-1" title="تذكرة محفوظة في قائمة الانتظار، ليست بيعًا ولا دينًا">
            <Clock size={14} />
            في الانتظار
          </span>
        )
      case 'cancelled':
        return <span className="bg-gray-200 text-gray-600 px-3 py-1 rounded-full font-bold text-sm">ملغاة</span>
      case 'credit':
        return (
          <span className="bg-red-100 text-red-700 px-3 py-1 rounded-full font-bold text-sm flex items-center gap-1">
            <AlertCircle size={14} />
            دين
          </span>
        )
      default:
        return (
          <span className="bg-gray-100 text-gray-700 px-3 py-1 rounded-full font-bold text-sm">
            {status}
          </span>
        )
    }
  }

  // remaining_amount est recalculé au chargement (règle commune)
  const remaining = (invoice: Invoice) => Number(invoice.remaining_amount ?? Math.max(0, (invoice.total_amount || 0) - (invoice.paid_amount || 0)))

  const getPaymentTypeDisplay = (paymentMethod: string | null | undefined) => {
    if (!paymentMethod) return '-'
    
    switch (paymentMethod) {
      case 'cash':
        return (
          <span className="flex items-center gap-1 text-green-700 font-semibold">
            <DollarSign size={16} />
            نقدي
          </span>
        )
      case 'check':
        return (
          <span className="flex items-center gap-1 text-blue-700 font-semibold">
            <FileText size={16} />
            شيك
          </span>
        )
      case 'debt':
        return (
          <span className="flex items-center gap-1 text-orange-700 font-semibold">
            <Clock size={16} />
            دين
          </span>
        )
      default:
        return paymentMethod
    }
  }

  return (
    <div className="space-y-2" dir="rtl">
      {/* Statistiques compactes */}
      <div className="grid grid-cols-2 md:grid-cols-4 lg:grid-cols-6 gap-2">
        <div className="bg-white rounded-lg shadow p-3 border-l-4 border-blue-600">
          <div className="flex items-center justify-between">
            <div>
              <p className="text-gray-500 text-xs">إجمالي الفواتير</p>
              <p className="text-lg font-bold text-gray-800">{stats.totalInvoices}</p>
            </div>
            <FileText className="text-blue-600" size={20} />
          </div>
        </div>

        <div className="bg-white rounded-lg shadow p-3 border-l-4 border-green-600">
          <div className="flex items-center justify-between">
            <div>
              <p className="text-gray-500 text-xs">إجمالي المبيعات</p>
              <p className="text-lg font-bold text-gray-800">{stats.totalAmount.toFixed(0)} MAD</p>
            </div>
            <DollarSign className="text-green-600" size={20} />
          </div>
        </div>

        <div className="bg-white rounded-lg shadow p-3 border-l-4 border-emerald-600">
          <div className="flex items-center justify-between">
            <div>
              <p className="text-gray-500 text-xs">المدفوع</p>
              <p className="text-lg font-bold text-gray-800">{stats.paidAmount.toFixed(0)} MAD</p>
            </div>
            <CheckCircle className="text-emerald-600" size={20} />
          </div>
        </div>

        <div className="bg-white rounded-lg shadow p-3 border-l-4 border-red-600">
          <div className="flex items-center justify-between">
            <div>
              <p className="text-gray-500 text-xs">المتبقي</p>
              <p className="text-lg font-bold text-gray-800">{stats.remainingAmount.toFixed(0)} MAD</p>
            </div>
            <AlertCircle className="text-red-600" size={20} />
          </div>
        </div>

        <div className="bg-green-50 rounded-lg p-3 border border-green-200">
          <div className="flex items-center justify-between">
            <div>
              <p className="text-green-700 text-xs font-semibold">فواتير مدفوعة</p>
              <p className="text-base font-bold text-green-800">{stats.paidCount}</p>
            </div>
            <CheckCircle className="text-green-600" size={16} />
          </div>
        </div>

        <div className="bg-yellow-50 rounded-lg p-3 border border-yellow-200">
          <div className="flex items-center justify-between">
            <div>
              <p className="text-yellow-700 text-xs font-semibold">فواتير جزئية</p>
              <p className="text-base font-bold text-yellow-800">{stats.partialCount}</p>
            </div>
            <Clock className="text-yellow-600" size={16} />
          </div>
        </div>
      </div>

      {/* Filtres et recherche compactes */}
      <div className="sticky top-0 z-20 bg-white rounded-lg shadow p-3">
        <div className={`grid grid-cols-2 md:grid-cols-4 lg:grid-cols-9 gap-2 ${phoneFilters ? '' : 'phone-folded'}`}>
          <div className="relative col-span-2 phone-keep">
            <Search className="absolute right-2 top-2 text-gray-400" size={16} />
            <input
              type="text"
              placeholder="ابحث عن فاتورة أو عميل..."
              className="w-full pr-8 pl-3 py-2 text-sm border border-gray-200 rounded focus:border-blue-500 focus:outline-none"
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
            />
          </div>
          
          <select
            value={filterStatus}
            onChange={(e) => setFilterStatus(e.target.value)}
            className="px-3 py-2 text-sm border border-gray-200 rounded focus:border-blue-500 focus:outline-none"
          >
            <option value="all">كل الحالات</option>
            <option value="unpaid">غير مدفوعة</option>
            <option value="paid">مدفوعة</option>
            <option value="partial">جزئية</option>
            <option value="credit">دين</option>
            <option value="held">في الانتظار</option>
            <option value="cancelled">ملغاة</option>
          </select>

          <select
            value={filterPaymentMethod}
            onChange={(e) => setFilterPaymentMethod(e.target.value)}
            className="px-3 py-2 text-sm border border-gray-200 rounded focus:border-blue-500 focus:outline-none"
          >
            <option value="all">كل طرق الدفع</option>
            <option value="cash">نقدي</option>
            <option value="check">شيك</option>
            <option value="debt">دين</option>
          </select>

          <select
            value={filterEmployee}
            onChange={(e) => setFilterEmployee(e.target.value)}
            className="px-3 py-2 text-sm border border-gray-200 rounded focus:border-blue-500 focus:outline-none"
          >
            <option value="all">كل البائعين</option>
            {employeeOptions.map(([id, name]) => (
              <option key={id} value={id}>{name}</option>
            ))}
          </select>

          <select
            value={filterWarehouse}
            onChange={(e) => setFilterWarehouse(e.target.value)}
            className="px-3 py-2 text-sm border border-gray-200 rounded focus:border-blue-500 focus:outline-none"
          >
            <option value="all">كل المخازن</option>
            {warehouseOptions.map(([id, name]) => (
              <option key={id} value={id}>{name}</option>
            ))}
          </select>

          <select
            value={filterClient}
            onChange={(e) => setFilterClient(e.target.value)}
            className="px-3 py-2 text-sm border border-gray-200 rounded focus:border-blue-500 focus:outline-none"
          >
            <option value="all">كل العملاء</option>
            {clientOptions.map(([name, display]) => (
              <option key={name} value={name}>{display}</option>
            ))}
          </select>

          <select
            value={filterAmountRange}
            onChange={(e) => setFilterAmountRange(e.target.value)}
            className="px-3 py-2 text-sm border border-gray-200 rounded focus:border-blue-500 focus:outline-none"
          >
            <option value="all">كل المبالغ</option>
            <option value="low">أقل من 1000</option>
            <option value="medium">1000 - 5000</option>
            <option value="high">أكثر من 5000</option>
          </select>

          <select
            value={filterPeriod}
            onChange={(e) => setFilterPeriod(e.target.value)}
            className="px-3 py-2 text-sm border border-gray-200 rounded focus:border-blue-500 focus:outline-none"
          >
            <option value="all">كل الفترات</option>
            <option value="today">اليوم</option>
            <option value="yesterday">أمس</option>
            <option value="week">هذا الأسبوع</option>
            <option value="7days">7 أيام</option>
            <option value="30days">30 يوم</option>
            <option value="month">هذا الشهر</option>
            <option value="lastMonth">الشهر الماضي</option>
            <option value="year">هذه السنة</option>
          </select>

          <input
            type="date"
            className="px-3 py-2 text-sm border border-gray-200 rounded focus:border-blue-500 focus:outline-none"
            value={dateFrom}
            onChange={(e) => setDateFrom(e.target.value)}
          />

          <input
            type="date"
            className="px-3 py-2 text-sm border border-gray-200 rounded focus:border-blue-500 focus:outline-none"
            value={dateTo}
            onChange={(e) => setDateTo(e.target.value)}
          />

          <button
            onClick={() => setShowPeriodReport(true)}
            className="flex items-center justify-center gap-1 text-xs font-bold text-blue-700 bg-blue-50 border border-blue-200 rounded-lg px-2 py-2 hover:bg-blue-100"
            title="تقرير المبيعات للفترة المختارة"
          >
            <BarChart3 size={14} /> تقرير ({filteredInvoices.length} فاتورة)
          </button>

          <button
              onClick={() => navigate('/pos')}
              className="phone-keep bg-green-600 hover:bg-green-700 text-white px-3 py-2 rounded-lg font-bold transition-all duration-200 transform hover:scale-105 flex items-center justify-center gap-1"
            >
              <Plus size={16} />
              بيع جديد
            </button>
          <PhoneFilterToggle
            open={phoneFilters}
            onToggle={() => setPhoneFilters(v => !v)}
            count={[filterStatus, filterPaymentMethod, filterEmployee, filterWarehouse, filterClient, filterAmountRange, filterPeriod].filter(v => v !== 'all').length + (dateFrom ? 1 : 0) + (dateTo ? 1 : 0)}
          />
        </div>
        <div className="flex items-center justify-between mt-2 text-xs text-gray-600">
          <span>نتائج التصفية: {filteredInvoices.length}</span>
          <button
            type="button"
            onClick={() => {
              setSearchTerm('')
              setFilterStatus('all')
              setFilterPaymentMethod('all')
              setFilterEmployee('all')
              setFilterWarehouse('all')
              setFilterClient('all')
              setFilterAmountRange('all')
              setFilterPeriod('all')
              setDateFrom('')
              setDateTo('')
            }}
            className="text-blue-600 hover:text-blue-700 font-semibold"
          >
            إعادة التصفية
          </button>
        </div>
      </div>

      {/* Ventes cochées : bon de rassemblement */}
      {selectedIds.length > 0 && (
        <div className="bg-emerald-50 border border-emerald-200 rounded-xl p-3 mb-3 flex flex-wrap items-center gap-2">
          <span className="font-bold text-emerald-900 ml-2">{selectedIds.length} مبيعات محددة</span>
          <button
            onClick={() => printSelectedPicking(true)}
            className="bg-emerald-700 text-white px-4 py-2 rounded-lg flex items-center gap-2 hover:bg-emerald-800"
            title="بون قصير: التاريخ والمنتجات مجمّعة مع مجموع كل منتج"
          >
            <Package className="w-4 h-4" />
            بون التجميع ({selectedIds.length})
          </button>
          <button
            onClick={() => printSelectedPicking(false)}
            className="bg-white text-emerald-800 border border-emerald-300 px-4 py-2 rounded-lg flex items-center gap-2 hover:bg-emerald-100"
            title="بون مفصّل: كل منتج مع تفاصيل الزبناء ولائحة التوصيل"
          >
            <Package className="w-4 h-4" />
            بون مفصّل
          </button>
          <button
            onClick={() => askDelete(selectedIds)}
            className="bg-red-600 text-white px-4 py-2 rounded-lg flex items-center gap-2 hover:bg-red-700"
          >
            <Trash2 className="w-4 h-4" />
            حذف ({selectedIds.length})
          </button>
          <button
            onClick={() => setSelectedIds([])}
            className="bg-gray-500 text-white px-4 py-2 rounded-lg flex items-center gap-2 hover:bg-gray-600"
          >
            <X className="w-4 h-4" />
            إلغاء التحديد
          </button>
        </div>
      )}

      {/* Tableau des factures */}
      <div className="bg-white rounded-xl shadow-lg">
        {loading ? (
          <div className="text-center py-12 text-gray-500">
            جاري التحميل...
          </div>
        ) : filteredInvoices.length === 0 ? (
          <div className="text-center py-12 text-gray-500">
            لا توجد فواتير
          </div>
        ) : (
          <div className="overflow-x-auto w-full pb-2">
            {/* Tout le tableau tient dans l'écran (plus de défilement horizontal) :
                pas de largeur minimale forcée, colonne « إجراءات » assez large
                pour ses boutons (ils passent à la ligne si besoin). */}
            <table className="phone-cards w-full table-fixed text-xs">
              <colgroup>
                <col style={{ width: '3%' }} />
                <col style={{ width: '10%' }} />
                <col style={{ width: '11%' }} />
                <col style={{ width: '7%' }} />
                <col style={{ width: '9%' }} />
                <col style={{ width: '7%' }} />
                <col style={{ width: '6%' }} />
                <col style={{ width: '8%' }} />
                <col style={{ width: '8%' }} />
                <col style={{ width: '8%' }} />
                <col style={{ width: '6%' }} />
                <col style={{ width: '7%' }} />
                <col style={{ width: '10%' }} />
              </colgroup>
              <thead className="bg-gradient-to-r from-blue-600 to-blue-700" style={{ color: '#000000' }}>
                <tr>
                  <th className="px-1 py-3 text-center">
                    <input
                      type="checkbox"
                      className="w-4 h-4 cursor-pointer"
                      title="تحديد كل مبيعات الصفحة"
                      checked={pagedInvoices.length > 0 && pagedInvoices.every(inv => selectedIds.includes(inv.id))}
                      onChange={(e) => {
                        const ids = pagedInvoices.map(inv => inv.id)
                        setSelectedIds(prev => e.target.checked ? Array.from(new Set([...prev, ...ids])) : prev.filter(id => !ids.includes(id)))
                      }}
                    />
                  </th>
                  <th className="px-2 py-3 text-right font-bold" style={{ color: '#000000' }}>رقم الفاتورة</th>
                  <th className="px-2 py-3 text-right font-bold" style={{ color: '#000000' }}>العميل</th>
                  <th className="px-2 py-3 text-right font-bold" style={{ color: '#000000' }}>التاريخ</th>
                  <th className="px-2 py-3 text-right font-bold" style={{ color: '#000000' }}>البائع</th>
                  <th className="px-2 py-3 text-right font-bold" style={{ color: '#000000' }}>المخزن</th>
                  <th className="px-2 py-3 text-right font-bold" style={{ color: '#000000' }}>الكمية</th>
                  <th className="px-2 py-3 text-right font-bold" style={{ color: '#000000' }}>المجموع</th>
                  <th className="px-2 py-3 text-right font-bold" style={{ color: '#000000' }}>المدفوع</th>
                  <th className="px-2 py-3 text-right font-bold" style={{ color: '#000000' }}>الباقي</th>
                  <th className="px-2 py-3 text-right font-bold" style={{ color: '#000000' }}>نوع الدفع</th>
                  <th className="px-2 py-3 text-right font-bold" style={{ color: '#000000' }}>الحالة</th>
                  <th className="px-2 py-3 text-right font-bold" style={{ color: '#000000' }}>إجراءات</th>
                </tr>
              </thead>
              <tbody>
                {pagedInvoices.map((invoice) => (
                  <Fragment key={invoice.id}>
                  <tr
                    onClick={(e) => {
                      // Clic sur la ligne = consulter le bon (pas sur les boutons)
                      if ((e.target as HTMLElement).closest('button, a, input, select, label')) return
                      setPanelInvoiceId(invoice.id)
                    }}
                    className={`border-b hover:bg-blue-50 transition-colors cursor-pointer ${panelInvoiceId === invoice.id ? 'bg-blue-100' : ''}`}
                  >
                    <td className="px-1 py-3 text-center">
                      <input
                        type="checkbox"
                        className="w-4 h-4 cursor-pointer"
                        checked={selectedIds.includes(invoice.id)}
                        onChange={() => toggleSelected(invoice.id)}
                      />
                    </td>
                    <td className="px-2 py-3">
                      <span className="font-bold text-gray-800 truncate block">
                        #{invoice.invoice_number || invoice.id.slice(0, 8)}
                      </span>
                    </td>
                    <td className="px-2 py-3">
                      <span className="font-semibold text-gray-700 truncate block">
                        {invoice.client_name || invoice.clients?.company_name_ar || invoice.clients?.company_name_en || invoice.company_name_ar || 'عميل عام'}
                      </span>
                    </td>
                    <td className="px-2 py-3 text-gray-600 whitespace-nowrap">
                      {new Date(invoice.invoice_date).toLocaleDateString('ar-DZ')}
                    </td>
                    <td className="px-2 py-3">
                      <div>
                        <p className="font-semibold text-gray-700 truncate">{invoice.employee?.name || 'غير محدد'}</p>
                        <p className="text-[11px] text-gray-500 truncate">{invoice.employee?.role || ''}</p>
                      </div>
                    </td>
                    <td className="px-2 py-3">
                      <div>
                        <p className="font-semibold text-gray-700 truncate">{invoice.warehouse?.name || 'غير محدد'}</p>
                        <p className="text-[11px] text-gray-500 truncate">{invoice.warehouse?.is_active ? 'نشط' : 'غير نشط'}</p>
                      </div>
                    </td>
                    <td className="px-2 py-3 whitespace-nowrap">
                      <div className="flex items-center gap-1">
                        <span className="font-bold text-blue-600">{getInvoiceTotalQuantity(invoice) ?? '…'}</span>
                        <span className="text-xs text-gray-500">منتج</span>
                      </div>
                    </td>
                    <td className="px-2 py-3 whitespace-nowrap">
                      <span className="font-bold text-gray-800">
                        {(invoice.total_amount || 0).toFixed(2)} MAD
                      </span>
                    </td>
                    <td className="px-2 py-3 whitespace-nowrap">
                      <span className="font-bold text-green-600">
                        {(invoice.paid_amount || 0).toFixed(2)} MAD
                      </span>
                    </td>
                    <td className="px-2 py-3 whitespace-nowrap">
                      <span className={`font-bold ${
                        remaining(invoice) > 0 ? 'text-red-600' : 'text-green-600'
                      }`}>
                        {remaining(invoice).toFixed(2)} MAD
                      </span>
                    </td>
                    <td className="px-2 py-3 truncate">
                      <span className="truncate block">{getPaymentTypeDisplay(invoice.payment_method)}</span>
                    </td>
                    <td className="px-2 py-3">
                      {getStatusBadge(invoice.payment_status || '')}
                      {(invoice as any).to_deliver && (
                        <span className="mt-1 inline-block bg-orange-100 text-orange-800 px-2 py-0.5 rounded-full text-xs font-bold">في انتظار التسليم</span>
                      )}
                    </td>
                    <td className="px-1 py-3">
                      <div className="flex flex-wrap gap-1 justify-start">
                        <button
                          onClick={() => setPanelInvoiceId(invoice.id)}
                          className="bg-blue-100 hover:bg-blue-200 text-blue-700 p-1.5 rounded-lg transition-colors"
                          title="عرض الفاتورة"
                        >
                          <Eye size={16} />
                        </button>
                        {invoice.payment_status !== 'cancelled' && remaining(invoice) > 0 && (
                          <button
                            onClick={() => {
                              setPaymentInvoice(invoice)
                              setPaymentMeta(emptyPaymentMeta())
                              setPaymentAmount('')
                              setPaymentMethod('cash')
                              setShowPaymentModal(true)
                            }}
                            className="bg-purple-100 hover:bg-purple-200 text-purple-700 p-1.5 rounded-lg transition-colors"
                            title="إضافة دفعة"
                          >
                            <DollarSign size={16} />
                          </button>
                        )}
                        {Number(invoice.paid_amount || 0) > 0.009 && invoice.status !== 'draft' && (
                          <button
                            onClick={async () => {
                              // Remettre en dette une vente enregistrée payée par erreur
                              if (!window.confirm(
                                `إرجاع الفاتورة ${invoice.invoice_number} إلى « غير مدفوعة (دين) » ؟

` +
                                `• سيتم إلغاء الدفعات المسجلة (${Number(invoice.paid_amount || 0).toFixed(2)} MAD) — تبقى في السجل ولا تحسب في الصندوق.
` +
                                `• يصبح المبلغ ${Number(invoice.total_amount || 0).toFixed(2)} MAD دينا على العميل.`
                              )) return
                              try {
                                await markUnpaid({ invoiceId: invoice.id, orderId: invoice.order_id || null })
                                await loadInvoices()
                                alert('✅ أصبحت الفاتورة غير مدفوعة (دين)')
                              } catch (e: any) {
                                alert(`حدث خطأ: ${e?.message || ''}`)
                              }
                            }}
                            className="bg-orange-100 hover:bg-orange-200 text-orange-700 p-1.5 rounded-lg transition-colors"
                            title="إرجاع إلى دين (غير مدفوعة)"
                          >
                            <Undo2 size={16} />
                          </button>
                        )}
                        <PaymentHistoryButton
                          open={historyInvoiceId === invoice.id}
                          onClick={() => setHistoryInvoiceId(id => id === invoice.id ? null : invoice.id)}
                        />
                      </div>
                    </td>
                  </tr>
                  {historyInvoiceId === invoice.id && (
                    <PaymentHistoryRow colSpan={13} kind="invoice" id={invoice.id} paid={invoice.paid_amount} />
                  )}
                  </Fragment>
                ))}
              </tbody>
            </table>
            {pageCount > 1 && (
              <div className="flex items-center justify-center gap-2 py-3 text-sm" dir="rtl">
                <button
                  type="button"
                  disabled={currentPage <= 1}
                  onClick={() => setPage(currentPage - 1)}
                  className="px-3 py-1.5 rounded-lg border border-gray-300 bg-white disabled:opacity-40 hover:bg-gray-50"
                >
                  السابق
                </button>
                <span className="text-gray-700">
                  صفحة <b>{currentPage}</b> / {pageCount} · {filteredInvoices.length} فاتورة
                </span>
                <button
                  type="button"
                  disabled={currentPage >= pageCount}
                  onClick={() => setPage(currentPage + 1)}
                  className="px-3 py-1.5 rounded-lg border border-gray-300 bg-white disabled:opacity-40 hover:bg-gray-50"
                >
                  التالي
                </button>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Modal de création de facture */}
      {showCreateModal && (
        <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50 p-4">
          <div className="bg-white rounded-xl shadow-2xl w-full max-w-6xl max-h-[90vh] overflow-y-auto">
            <div className="p-6 border-b border-gray-200">
              <div className="flex items-center justify-between">
                <h2 className="text-2xl font-bold text-gray-800">إنشاء فاتورة جديدة</h2>
                <button
                  onClick={() => setShowCreateModal(false)}
                  className="text-gray-400 hover:text-gray-600 transition-colors"
                >
                  <X size={24} />
                </button>
              </div>
            </div>

            <div className="p-6">
              {/* Informations client */}
              <div className="grid grid-cols-1 md:grid-cols-3 gap-4 mb-6">
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-2">اسم العميل</label>
                  <input
                    type="text"
                    value={formData.client_name}
                    onChange={(e) => setFormData({...formData, client_name: e.target.value})}
                    className="w-full px-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent"
                    placeholder="اسم العميل"
                  />
                </div>
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-2">هاتف العميل</label>
                  <button
                    type="button"
                    onClick={() =>
                      inputPad.open({
                        title: 'هاتف العميل',
                        mode: 'alphanumeric',
                        dir: 'ltr',
                        initialValue: formData.client_phone || '',
                        onConfirm: (v) => setFormData({...formData, client_phone: v}),
                      })
                    }
                    className="w-full px-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent text-left"
                  >
                    {formData.client_phone || 'هاتف العميل'}
                  </button>
                </div>
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-2">عنوان العميل</label>
                  <input
                    type="text"
                    value={formData.client_address}
                    onChange={(e) => setFormData({...formData, client_address: e.target.value})}
                    className="w-full px-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent"
                    placeholder="عنوان العميل"
                  />
                </div>
              </div>

              {/* Produits */}
              <div className="mb-6">
                <h3 className="text-lg font-semibold text-gray-800 mb-4">إضافة المنتجات</h3>
                
                {/* Liste des produits disponibles */}
                <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                  <div>
                    <h4 className="text-md font-medium text-gray-700 mb-3">المنتجات المتاحة</h4>
                    <ListSearchInput
                      value={productPickSearch}
                      onChange={setProductPickSearch}
                      placeholder="ابحث عن منتج (الاسم، SKU، الباركود)..."
                      className="mb-2"
                      count={products.filter(p => recordMatches(p, productPickSearch)).length}
                    />
                    <div className="max-h-64 overflow-y-auto border border-gray-200 rounded-lg">
                      {loadingProducts ? (
                        <div className="p-4 text-center text-gray-500">جاري التحميل...</div>
                      ) : (
                        <div className="divide-y divide-gray-200">
                          {products.filter(p => recordMatches(p, productPickSearch)).map((product) => (
                            <div key={product.id} className="p-3 hover:bg-gray-50">
                              <div className="flex items-center justify-between mb-2">
                                <div>
                                  <p className="font-medium text-gray-800">{product.name_ar}</p>
                                  <p className="text-sm text-gray-500">SKU: {product.sku}</p>
                                  <div className="flex items-center gap-2">
                                    <span className={`text-sm font-medium ${
                                      product.isOutOfStock ? 'text-red-600' : 
                                      product.isLowStock ? 'text-orange-600' : 'text-green-600'
                                    }`}>
                                      المخزون: {product.availableStock || 0}
                                    </span>
                                    {product.isOutOfStock && (
                                      <span className="text-xs bg-red-100 text-red-700 px-2 py-1 rounded">نفذ</span>
                                    )}
                                    {product.isLowStock && !product.isOutOfStock && (
                                      <span className="text-xs bg-orange-100 text-orange-700 px-2 py-1 rounded">منخفض</span>
                                    )}
                                  </div>
                                </div>
                                <div className="flex gap-2">
                                  <button
                                    onClick={() => addProductToInvoice(product, 'unit', 1)}
                                    disabled={product.availableStock <= 0}
                                    className={`px-3 py-1 text-sm rounded ${
                                      product.availableStock <= 0 
                                        ? 'bg-gray-300 text-gray-500 cursor-not-allowed' 
                                        : 'bg-blue-500 text-white hover:bg-blue-600'
                                    }`}
                                  >
                                    pièce
                                  </button>
                                  <button
                                    onClick={() => addProductToInvoice(product, 'kg', 1)}
                                    disabled={product.availableStock <= 0}
                                    className={`px-3 py-1 text-sm rounded ${
                                      product.availableStock <= 0 
                                        ? 'bg-gray-300 text-gray-500 cursor-not-allowed' 
                                        : 'bg-green-500 text-white hover:bg-green-600'
                                    }`}
                                  >
                                    كيلو
                                  </button>
                                  <button
                                    onClick={() => addProductToInvoice(product, 'carton', 1)}
                                    disabled={product.availableStock <= 0}
                                    className={`px-3 py-1 text-sm rounded ${
                                      product.availableStock <= 0 
                                        ? 'bg-gray-300 text-gray-500 cursor-not-allowed' 
                                        : 'bg-purple-500 text-white hover:bg-purple-600'
                                    }`}
                                  >
                                    كرتون
                                  </button>
                                </div>
                              </div>
                              <div className="flex flex-wrap gap-x-4 gap-y-1 text-sm text-gray-600">
                                {(['price_a', 'price_b', 'price_c', 'price_d', 'price_e'] as const).map(t => (
                                  <span key={t}>{getTierShortLabel(t)}: {(product as any)[t] || 0} MAD</span>
                                ))}
                              </div>
                              {product.barcode && (
                                <div className="flex items-center gap-2 mt-2">
                                  <Barcode size={16} className="text-gray-400" />
                                  <span className="text-sm text-gray-600">{product.barcode}</span>
                                </div>
                              )}
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  </div>

                  {/* Produits sélectionnés */}
                  <div>
                    <h4 className="text-md font-medium text-gray-700 mb-3">المنتجات المضافة</h4>
                    <div className="max-h-64 overflow-y-auto border border-gray-200 rounded-lg">
                      {selectedProducts.length === 0 ? (
                        <div className="p-4 text-center text-gray-500">لم يتم إضافة أي منتج بعد</div>
                      ) : (
                        <div className="divide-y divide-gray-200">
                          {selectedProducts.map((item) => (
                            <div key={item.id} className="p-3">
                              <div className="flex items-center justify-between">
                                <div>
                                  <p className="font-medium text-gray-800">{item.product_name_ar}</p>
                                  <p className="text-sm text-gray-500">
                                    {item.unit_type === 'unit' ? 'pièce' : 
                                     item.unit_type === 'kg' ? 'كيلو' : 'كرتون'} × {item.quantity}
                                  </p>
                                  <p className="text-sm text-gray-500">{item.unit_price} MAD / {item.unit_type}</p>
                                </div>
                                <div className="flex items-center gap-2">
                                  <span className="font-medium text-gray-800">{item.line_total} MAD</span>
                                  <button
                                    onClick={() => removeProductFromInvoice(item.id)}
                                    className="text-red-500 hover:text-red-700"
                                  >
                                    <Trash2 size={16} />
                                  </button>
                                </div>
                              </div>
                              {item.barcode && (
                                <div className="flex items-center gap-2 mt-2">
                                  <Barcode size={14} className="text-gray-400" />
                                  <span className="text-xs text-gray-600">{item.barcode}</span>
                                </div>
                              )}
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              </div>

              {/* Notes */}
              <div className="mb-6">
                <label className="block text-sm font-medium text-gray-700 mb-2">ملاحظات</label>
                <textarea
                  value={formData.notes}
                  onChange={(e) => setFormData({...formData, notes: e.target.value})}
                  className="w-full px-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent"
                  rows={3}
                  placeholder="ملاحظات إضافية..."
                />
              </div>

              {/* Total et actions */}
              <div className="border-t pt-4">
                <div className="flex items-center justify-between mb-4">
                  <span className="text-lg font-semibold text-gray-800">المجموع:</span>
                  <span className="text-2xl font-bold text-blue-600">{calculateTotal().toFixed(2)} MAD</span>
                </div>
                <div className="flex gap-3">
                  <button
                    onClick={() => setShowCreateModal(false)}
                    className="px-6 py-3 border border-gray-300 text-gray-700 rounded-lg hover:bg-gray-50"
                  >
                    إلغاء
                  </button>
                  <button
                    onClick={createInvoice}
                    disabled={selectedProducts.length === 0}
                    className="px-6 py-3 bg-blue-600 text-white rounded-lg hover:bg-blue-700 disabled:bg-gray-400 disabled:cursor-not-allowed"
                  >
                    إنشاء الفاتورة
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}
      {inputPad.Modal}

      {globalClient && (
        <GlobalPaymentModal
          id={globalClient.id}
          name={globalClient.name}
          onClose={() => setGlobalClient(null)}
          onSaved={() => loadInvoices()}
        />
      )}

      {/* Modal إضافة دفعة */}
      {showPaymentModal && paymentInvoice && (
        <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50 p-4" onClick={() => setShowPaymentModal(false)}>
          <div className="bg-white rounded-xl shadow-xl w-full max-w-md p-5" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between mb-4">
              <h2 className="text-lg font-bold flex items-center gap-2">
                <DollarSign className="text-purple-600" size={20} />
                إضافة دفعة
              </h2>
              <button onClick={() => setShowPaymentModal(false)} className="text-gray-500 hover:text-gray-700">
                <X size={20} />
              </button>
            </div>

            <div className="space-y-3">
              <div className="bg-gray-50 rounded-lg p-3 text-sm">
                <p className="text-gray-600">فاتورة: <span className="font-bold">#{paymentInvoice.invoice_number || paymentInvoice.id.slice(0, 8)}</span></p>
                <p className="text-gray-600">العميل: <span className="font-bold">{paymentInvoice.client_name || paymentInvoice.clients?.company_name_ar || 'عميل عام'}</span></p>
                <p className="text-gray-600">المبلغ الإجمالي: <span className="font-bold">{(paymentInvoice.total_amount || 0).toFixed(2)} MAD</span></p>
                <p className="text-gray-600">المدفوع: <span className="font-bold text-green-600">{(paymentInvoice.paid_amount || 0).toFixed(2)} MAD</span></p>
                <p className="text-red-600 font-bold">المتبقي: {remaining(paymentInvoice).toFixed(2)} MAD</p>
              </div>

              {paymentInvoice.client_id && (
                <GlobalPaymentLink onClick={() => {
                  setShowPaymentModal(false)
                  setGlobalClient({ id: paymentInvoice.client_id!, name: paymentInvoice.client_name || paymentInvoice.clients?.company_name_ar || '' })
                }} />
              )}

              <div>
                <label className="block text-sm font-bold text-gray-700 mb-1">المبلغ المدفوع *</label>
                <input
                  type="number"
                  step="0.01"
                  value={paymentAmount}
                  onChange={(e) => setPaymentAmount(e.target.value)}
                  className="w-full px-3 py-2 border rounded-lg focus:ring-2 focus:ring-purple-500 focus:border-purple-500"
                  placeholder="أدخل المبلغ"
                />
              </div>

              <div>
                <label className="block text-sm font-bold text-gray-700 mb-1">طريقة الدفع</label>
                <select
                  value={paymentMethod}
                  onChange={(e) => setPaymentMethod(e.target.value)}
                  className="w-full px-3 py-2 border rounded-lg focus:ring-2 focus:ring-purple-500 focus:border-purple-500"
                >
                  <option value="cash">نقدي</option>
                  <option value="check">شيك</option>
                  <option value="bank_transfer">تحويل بنكي</option>
                  <option value="card">بطاقة</option>
                </select>
              </div>

              <PaymentMetaFields value={paymentMeta} onChange={setPaymentMeta} />

              <button
                onClick={async () => {
                  if (!paymentAmount || Number(paymentAmount) <= 0) {
                    alert('يرجى إدخال مبلغ صحيح')
                    return
                  }
                  if (!paymentMeta.date) {
                    alert('يرجى تحديد تاريخ الدفع')
                    return
                  }
                  setPaymentLoading(true)
                  try {
                    const invoiceId = paymentInvoice.id
                    const amount = Number(paymentAmount)

                    // Solde de la facture AVANT le paiement (règle commune)
                    const before = await fetchInvoiceBalance(invoiceId)
                    if (!before) throw new Error('Invoice not found')
                    if (amount > before.total - before.paid + 0.01) {
                      alert(`المبلغ أكبر من الباقي (${Math.max(0, before.total - before.paid).toFixed(2)} MAD)`)
                      return
                    }

                    const { error: paymentError } = await insertPaymentRow('payments', {
                        payment_number: newPaymentNumber(),
                        invoice_id: invoiceId,
                        order_id: before.order_id || null,
                        client_id: paymentInvoice.client_id,
                        amount: amount,
                        payment_method: paymentMethod,
                        payment_date: paymentMeta.date,
                        status: 'completed',
                        ...paymentMetaColumns(paymentMeta.payer),
                      })

                    if (paymentError) throw paymentError

                    // Tous les champs de solde + statut de la facture et de sa commande
                    const { error: updateError } = await addToInvoicePaid(before, amount)

                    if (updateError) throw updateError

                    setShowPaymentModal(false)
                    alert('تم إضافة الدفعة بنجاح')
                    loadInvoices()
                  } catch (error) {
                    console.error('Error adding payment:', error)
                    alert('حدث خطأ أثناء إضافة الدفعة')
                  } finally {
                    setPaymentLoading(false)
                  }
                }}
                disabled={paymentLoading}
                className="w-full bg-purple-600 text-white py-2 rounded-lg font-bold hover:bg-purple-700 disabled:opacity-50"
              >
                {paymentLoading ? 'جاري الإضافة...' : 'إضافة الدفعة'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Rapport de la période (dates / période choisies + autres filtres) */}
      {showPeriodReport && !reportReady && (
        <div className="fixed inset-0 z-[90] flex items-center justify-center bg-black/30">
          <div className="bg-white rounded-xl px-6 py-4 font-bold text-gray-700">جاري تحميل تفاصيل المبيعات…</div>
        </div>
      )}
      {showPeriodReport && reportReady && (
        <SalesPeriodReport
          invoices={reportInvoices}
          from={dateFrom}
          to={dateTo}
          periodName={({ today: 'اليوم', yesterday: 'أمس', week: 'هذا الأسبوع', '7days': 'آخر 7 أيام', '30days': 'آخر 30 يوم', month: 'هذا الشهر', lastMonth: 'الشهر الماضي', year: 'هذه السنة' } as Record<string, string>)[filterPeriod]}
          onClose={() => setShowPeriodReport(false)}
        />
      )}
      {panelInvoiceId && (() => {
        const panelInvoice = invoices.find(inv => inv.id === panelInvoiceId) || null
        const nav = bonNavigation(filteredInvoices.map(inv => inv.id), panelInvoiceId, setPanelInvoiceId)
        return (
          <BonSidePanel
            kind="invoice"
            id={panelInvoiceId}
            onClose={() => setPanelInvoiceId(null)}
            {...nav}
            actions={
              <>
                <button
                  onClick={() => navigate(`/invoices/${panelInvoiceId}/edit`)}
                  className="flex items-center gap-1 bg-blue-600 hover:bg-blue-700 text-white px-3 py-2 rounded-lg text-sm font-bold"
                >
                  <Eye size={16} /> الصفحة الكاملة / طباعة
                </button>
                {panelInvoice && !['draft', 'cancelled'].includes(String(panelInvoice.status)) && (
                  <button
                    onClick={() => setReturnInvoiceId(panelInvoiceId)}
                    className="flex items-center gap-1 bg-orange-500 hover:bg-orange-600 text-white px-3 py-2 rounded-lg text-sm font-bold"
                  >
                    <Undo2 size={16} /> إرجاع
                  </button>
                )}
                {panelInvoice && panelInvoice.payment_status !== 'cancelled' && (
                  <button
                    onClick={() => askDelete([panelInvoiceId])}
                    className="flex items-center gap-1 bg-red-600 hover:bg-red-700 text-white px-3 py-2 rounded-lg text-sm font-bold"
                  >
                    <Trash2 size={16} /> حذف
                  </button>
                )}
                {panelInvoice && panelInvoice.payment_status !== 'cancelled' && remaining(panelInvoice) > 0 && (
                  <button
                    onClick={() => {
                      setPaymentInvoice(panelInvoice)
                      setPaymentMeta(emptyPaymentMeta())
                      setPaymentAmount('')
                      setPaymentMethod('cash')
                      setPanelInvoiceId(null)
                      setShowPaymentModal(true)
                    }}
                    className="flex items-center gap-1 bg-purple-600 hover:bg-purple-700 text-white px-3 py-2 rounded-lg text-sm font-bold"
                  >
                    <DollarSign size={16} /> إضافة دفعة
                  </button>
                )}
              </>
            }
          />
        )
      })()}
      {deleteIds && (
        <DeleteSalesModal
          kind="sale"
          ids={deleteIds}
          onClose={() => setDeleteIds(null)}
          onDone={(done) => {
            setDeleteIds(null)
            setSelectedIds(prev => prev.filter(id => !done.includes(id)))
            if (panelInvoiceId && done.includes(panelInvoiceId)) setPanelInvoiceId(null)
            loadInvoices()
            alert(`✅ تم حذف ${done.length} مبيعات`)
          }}
        />
      )}
      {returnInvoiceId && (
        <ReturnFormModal
          invoiceId={returnInvoiceId}
          source="admin"
          onClose={() => setReturnInvoiceId(null)}
          onDone={(res) => {
            setReturnInvoiceId(null)
            alert(`✅ تم تسجيل الإرجاع ${res.returnNumber}`)
            loadInvoices()
          }}
        />
      )}
    </div>
  )
}
