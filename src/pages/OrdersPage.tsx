import { useEffect, useState, useCallback, useRef, useMemo } from 'react'
import { useBackHandler } from '../lib/navigation'
import { usePageState, useUpdateEffect } from '../lib/pageState'
import BonSidePanel, { bonNavigation } from '../components/BonSidePanel'
import { getCategoryLabelArabic } from '../utils/categoryLabels'
import { Search, Plus, Eye, Edit2, Truck, Package, CheckCircle, XCircle, Clock, Download, FileText, Receipt, Barcode, Save, Trash2, X, DollarSign, Printer, User } from 'lucide-react'
import { supabase } from '../lib/supabase'
import { fetchStockTotals } from '../lib/stockMovements'
import { useNavigate } from 'react-router-dom'
import { useInputPad } from '../components/useInputPad'
import SubmitButton from '../components/SubmitButton'
import { normalizeSearch, recordMatches, searchMatches } from '../utils/searchNormalize'
import ClientSummaryCard, { SummaryClient } from '../components/ClientSummaryCard'
import OrdersSelectionSummary from '../components/OrdersSelectionSummary'
import { baseSaleUnit, isPackUnit, normalizeUnitType, piecesPerSaleUnit, splitInPacks } from '../utils/units'
import { markUnpaid, isLegacyOrder, fetchOrderBalance, fetchOrderBalances, invoicePaid, invoiceRemaining, invoiceTotal, isBillableInvoice, newPaymentNumber, paymentStateOf, saveInvoicePaid, syncOrderPaymentStatus } from '../lib/invoiceBalance'

interface Order {
  id: string
  order_number: string
  client_id: string
  client: {
    id: string
    company_name_ar: string
    company_name_en?: string
    contact_person_email: string
    contact_person_phone: string
    address?: string
    city?: string
  }
  employee_id?: string
  created_by?: string
  employee?: {
    id: string
    name: string
    phone: string
    role: string
    status: string
  }
  warehouse_id?: string
  warehouse?: {
    id: string
    name: string
    address?: string
    is_active: boolean
  }
  status: 'pending' | 'confirmed' | 'processing' | 'shipped' | 'delivered' | 'cancelled'
  order_date: string
  delivery_date?: string
  total_amount: number
  discount_amount: number
  tax_amount: number
  final_amount?: number
  payment_status: 'unpaid' | 'partial' | 'paid' | 'refunded'
  payment_method?: string
  shipping_address: {
    street: string
    city: string
    postal_code: string
    country: string
  }
  notes?: string
  items: OrderItem[]
  order_items?: OrderItem[]
}

interface OrderItem {
  id: string
  product_id: string
  product_name_ar: string
  product_sku: string
  quantity: number
  unit_price: number
  line_total: number
  product?: {
    id: string
    sku: string
    name_ar: string
    price: number
    cost_price?: number
    image_url?: string
  }
}

interface Category {
  id: string
  name_ar: string
  name_en?: string
}

interface ProductVariant {
  id: string
  product_id: string
  variant_name: string
  unit_type: string
  quantity_contained: number
  barcode: string
  purchase_price: number
  price_a: number
  price_b: number
  price_c: number
  price_d: number
  price_e: number
  stock: number
  alert_threshold: number
  is_active: boolean
  is_default: boolean
}

export default function OrdersPage() {
  const navigate = useNavigate()
  const inputPad = useInputPad()
  const ORDERS_PER_PAGE = 30
  const ORDERS_CACHE_KEY = 'orders_page_cache'
  const ORDERS_CACHE_TTL_MS = 2 * 60 * 1000
  const [orders, setOrders] = useState<Order[]>([])
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [currentPage, setCurrentPage] = usePageState('currentPage', 1)
  const [searchTerm, setSearchTerm] = usePageState('searchTerm', '')
  const [filterStatus, setFilterStatus] = usePageState<string>('filterStatus', 'all')
  const [filterPayment, setFilterPayment] = usePageState<string>('filterPayment', 'all')
  const [dateRange, setDateRange] = usePageState('dateRange', { start: '', end: '' })
  // Commande consultée dans le panneau latéral (rouverte au retour sur la page)
  const [panelOrderId, setPanelOrderId] = usePageState<string | null>('panelOrderId', null)
  const [selectedOrder, setSelectedOrder] = useState<Order | null>(null)
  const [showDetailsModal, setShowDetailsModal] = useState(false)
  const [showStatusModal, setShowStatusModal] = useState(false)
  const [showDocumentModal, setShowDocumentModal] = useState(false)
  const [showPaymentModal, setShowPaymentModal] = useState(false)
  const [newStatus, setNewStatus] = useState<Order['status'] | ''>('')
  const [manualPayStatus, setManualPayStatus] = useState<'paid' | 'partial' | 'unpaid'>('unpaid')
  const [paymentData, setPaymentData] = useState({
    amount: '',
    payment_method: 'cash',
    payment_date: new Date().toISOString().split('T')[0]
  })
  const [chequeData, setChequeData] = useState({
    bank_name: '',
    cheque_number: '',
    deposit_date: ''
  })
  const [remainingAmount, setRemainingAmount] = useState(0)
  const [showCreateModal, setShowCreateModal] = useState(false)
  const [showCreateClientModal, setShowCreateClientModal] = useState(false)
  const [createClientSearch, setCreateClientSearch] = useState('')
  const [clients, setClients] = useState<any[]>([])
  // Client choisi dans la recherche : affiche sa fiche et filtre ses commandes
  const [selectedClient, setSelectedClient] = usePageState<SummaryClient | null>('selectedClient', null)
  const [categories, setCategories] = useState<Category[]>([])
  const [selectedCategoryId, setSelectedCategoryId] = useState<string>('')
  const [productSearchTerm, setProductSearchTerm] = useState('')
  const [variantsByProductId, setVariantsByProductId] = useState<Record<string, ProductVariant[]>>({})
  const [products, setProducts] = useState<any[]>([])
  const [orderItems, setOrderItems] = useState<any[]>([])
  const [coupons, setCoupons] = useState<any[]>([])
  const [orderData, setOrderData] = useState({
    client_id: '',
    phone: '',
    delivery_address: '',
    order_date: new Date().toISOString().split('T')[0],
    delivery_date: '',
    coupon_id: '',
    notes: '',
    tva_rate: 0,
    warehouse_id: ''
  })
  const [allowAddressEdit, setAllowAddressEdit] = useState(false)
  const [allowPhoneEdit, setAllowPhoneEdit] = useState(false)
  const [showAutoFillNotification, setShowAutoFillNotification] = useState(false)
  const [newProductQuantity, setNewProductQuantity] = useState(1)
  const [stockData, setStockData] = useState<any[]>([])
  const [newClient, setNewClient] = useState({
    company_name_ar: '',
    address: '',
    city: '',
    contact_person_phone: '',
    subscription_tier: 'A'
  })
  const [warehouses, setWarehouses] = useState<any[]>([])
  const [drafts, setDrafts] = useState<any[]>([])
  const [showDraftsModal, setShowDraftsModal] = useState(false)
  const [selectedOrders, setSelectedOrders] = useState<string[]>([])
  const [showBulkActions, setShowBulkActions] = useState(false)

  const getOrderItemKey = (productId: string, variantId?: string | null) => `${productId}`

  const getOrderItemDisplayName = (item: any) =>
    String(
      item?.product_name_ar ??
      item?.name_ar ??
      item?.product?.name_ar ??
      item?.products?.name_ar ??
      ''
    ) || 'Produit sans nom'

  // Fonctions pour la sélection multiple
  const handleSelectOrder = (orderId: string) => {
    setSelectedOrders(prev => {
      const newSelection = prev.includes(orderId)
        ? prev.filter(id => id !== orderId)
        : [...prev, orderId]
      
      setShowBulkActions(newSelection.length > 0)
      return newSelection
    })
  }

  const handleSelectAllOrders = () => {
    if (selectedOrders.length === filteredOrders.length) {
      setSelectedOrders([])
      setShowBulkActions(false)
    } else {
      setSelectedOrders(filteredOrders.map(order => order.id))
      setShowBulkActions(true)
    }
  }

  const clearSelection = () => {
    setSelectedOrders([])
    setShowBulkActions(false)
  }

  const getBulkActionButtons = () => {
    const selectedOrdersData = orders.filter(order => selectedOrders.includes(order.id))

    // Si une seule commande est sélectionnée, afficher les boutons individuels
    if (selectedOrders.length === 1) {
      const order = selectedOrdersData[0]
      
      return (
        <>
          <button
            onClick={() => {
              setSelectedOrder(order)
              setNewStatus(order.status)
              setManualPayStatus(((order as any).payment_status === 'paid' || (order as any).payment_status === 'partial') ? (order as any).payment_status : 'unpaid')
              setShowStatusModal(true)
            }}
            className="bg-green-600 text-white px-4 py-2 rounded-lg flex items-center gap-2 hover:bg-green-700"
            title="تغيير الحالة"
          >
            <Edit2 className="w-4 h-4" />
            تغيير الحالة
          </button>
          <button
            onClick={async () => {
              setSelectedOrder(order)
              const orderTotal = order.final_amount || order.total_amount
              const remaining = await getOrderRemainingAmount(order.id, orderTotal)
              setRemainingAmount(remaining)
              setPaymentData({
                amount: '',
                payment_method: 'cash',
                payment_date: new Date().toISOString().split('T')[0]
              })
              setShowPaymentModal(true)
            }}
            className={`bg-purple-600 text-white px-4 py-2 rounded-lg flex items-center gap-2 hover:bg-purple-700 ${
              order.payment_status === 'paid' 
                ? 'opacity-50 cursor-not-allowed' 
                : ''
            }`}
            title={
              order.payment_status === 'paid' 
                ? 'الطلب مدفوع بالكامل' 
                : 'إضافة دفعة للطلب'
            }
            disabled={order.payment_status === 'paid'}
          >
            <DollarSign className="w-4 h-4" />
            إضافة دفعة
          </button>
          {order.status !== 'cancelled' && (
            <button
              onClick={() => editOrderInPOS(order)}
              className="bg-orange-600 text-white px-4 py-2 rounded-lg flex items-center gap-2 hover:bg-orange-700"
              title="تعديل في الكايس"
            >
              <Receipt className="w-4 h-4" />
              تعديل في الكايس
            </button>
          )}
          <button
            onClick={() => printOrderTicket(order)}
            className="bg-gray-700 text-white px-4 py-2 rounded-lg flex items-center gap-2 hover:bg-gray-800"
            title="طباعة ticket"
          >
            <Printer className="w-4 h-4" />
            طباعة
          </button>
          <button
            onClick={() => openOrderInvoice(order)}
            className="bg-red-600 text-white px-4 py-2 rounded-lg flex items-center gap-2 hover:bg-red-700"
            title="فتح / طباعة facture"
          >
            <FileText className="w-4 h-4" />
            فتح الفاتورة
          </button>
          {order.status !== 'cancelled' && (
            <button
              onClick={() => cancelOrder(order)}
              className="bg-rose-700 text-white px-4 py-2 rounded-lg flex items-center gap-2 hover:bg-rose-800"
              title="إلغاء الطلب"
            >
              <X className="w-4 h-4" />
              إلغاء الطلب
            </button>
          )}
          <button
            onClick={clearSelection}
            className="bg-gray-500 text-white px-4 py-2 rounded-lg flex items-center gap-2 hover:bg-gray-600"
          >
            <X className="w-4 h-4" />
            إلغاء التحديد
          </button>
        </>
      )
    }

    // Si plusieurs commandes sont sélectionnées, afficher seulement les actions de masse
    return (
      <>
        <button
          onClick={() => {
            selectedOrdersData.forEach(order => {
              printOrderTicket(order)
            })
          }}
          className="bg-gray-700 text-white px-4 py-2 rounded-lg flex items-center gap-2 hover:bg-gray-800"
        >
          <Printer className="w-4 h-4" />
          طباعة ({selectedOrders.length})
        </button>
        <button
          onClick={() => printPickingTicket(selectedOrdersData, { productsOnly: true })}
          className="bg-emerald-700 text-white px-4 py-2 rounded-lg flex items-center gap-2 hover:bg-emerald-800"
          title="بون قصير: التاريخ والمنتجات مجمّعة مع مجموع كل منتج"
        >
          <Package className="w-4 h-4" />
          بون التجميع ({selectedOrders.length})
        </button>
        <button
          onClick={() => printPickingTicket(selectedOrdersData)}
          className="bg-emerald-50 text-emerald-800 border border-emerald-300 px-4 py-2 rounded-lg flex items-center gap-2 hover:bg-emerald-100"
          title="بون مفصّل: كل منتج مع تفاصيل الزبناء ولائحة التوصيل"
        >
          <Package className="w-4 h-4" />
          بون مفصّل
        </button>
        <button
          onClick={() => {
            selectedOrdersData.forEach(order => {
              openOrderInvoice(order)
            })
          }}
          className="bg-red-600 text-white px-4 py-2 rounded-lg flex items-center gap-2 hover:bg-red-700"
        >
          <FileText className="w-4 h-4" />
          فتح الفواتير ({selectedOrders.length})
        </button>
        <button
          onClick={clearSelection}
          className="bg-gray-500 text-white px-4 py-2 rounded-lg flex items-center gap-2 hover:bg-gray-600"
        >
          <X className="w-4 h-4" />
          إلغاء التحديد
        </button>
      </>
    )
  }

  useEffect(() => {
    fetchOrders()
    fetchDrafts()
    // Listen for payment updates from invoices page
    const handlePaymentUpdate = (event: CustomEvent) => {
      // Refresh orders to get updated payment status
      fetchOrders(true)
    }
    
    window.addEventListener('payment-updated', handlePaymentUpdate as EventListener)
    
    return () => {
      window.removeEventListener('payment-updated', handlePaymentUpdate as EventListener)
    }
  }, [])

  // Pas au premier rendu : on garde la page restaurée au retour sur la liste
  useUpdateEffect(() => {
    setCurrentPage(1)
  }, [searchTerm, filterStatus, filterPayment, dateRange.start, dateRange.end])

  useEffect(() => {
    fetchClients()
    fetchWarehouses()
  }, [])

  // Performance : le catalogue (11 000 produits + variantes, stock, commandes
  // réservées, coupons) ne sert qu'au formulaire « nouvelle commande ». Avant,
  // il était chargé à chaque ouverture de la page Commandes.
  const catalogLoadedRef = useRef(false)
  useEffect(() => {
    if (!showCreateModal || catalogLoadedRef.current) return
    catalogLoadedRef.current = true
    fetchCategories()
    fetchProducts()
    fetchProductVariants()
    fetchCoupons()
    fetchStockData()
  }, [showCreateModal])

  useEffect(() => {
    if (!showCreateModal) return

    const draftRaw = localStorage.getItem('order_create_draft')
    if (!draftRaw) return

    try {
      const draft = JSON.parse(draftRaw)
      const shouldLoad = window.confirm('يوجد مسودة طلب محفوظة. هل تريد تحميلها؟')
      if (!shouldLoad) return

      if (draft?.orderData) {
        setOrderData((prev) => ({
          ...prev,
          ...draft.orderData,
          order_date: draft.orderData.order_date || prev.order_date,
          delivery_date: draft.orderData.delivery_date || ''
        }))
      }
      if (Array.isArray(draft?.orderItems)) {
        setOrderItems(draft.orderItems)
      }
      if (draft?.selectedCategoryId !== undefined) {
        setSelectedCategoryId(draft.selectedCategoryId || '')
      }
      if (typeof draft?.productSearchTerm === 'string') {
        setProductSearchTerm(draft.productSearchTerm)
      }
    } catch {
    }
  }, [showCreateModal])

  const isAbortError = (error: unknown) => {
    const err = error as { name?: string; message?: string; details?: string }
    const name = String(err?.name || '')
    const message = String(err?.message || '')
    const details = String(err?.details || '')
    return (
      name === 'AbortError' ||
      message.includes('AbortError') ||
      message.includes('signal is aborted') ||
      details.includes('signal is aborted')
    )
  }

  const fetchOrders = async (forceRefresh = false) => {
    try {
      setLoading(true)

      if (!forceRefresh) {
        try {
          const rawCache = sessionStorage.getItem(ORDERS_CACHE_KEY)
          if (rawCache) {
            const parsed = JSON.parse(rawCache) as { ts?: number; orders?: Order[] }
            const isValid =
              typeof parsed?.ts === 'number' &&
              Date.now() - parsed.ts < ORDERS_CACHE_TTL_MS &&
              Array.isArray(parsed?.orders)

            if (isValid) {
              setOrders(parsed.orders || [])
              return
            }
          }
        } catch (cacheError) {
          console.warn('Orders cache parse error, ignoring cache:', cacheError)
        }
      }

      const baseSelect = `
        *,
        client:client_id (
          id,
          company_name_ar,
          company_name_en,
          address,
          city,
          contact_person_phone,
          subscription_tier
        ),
        warehouse:warehouse_id (
          id,
          name,
          address,
          is_active
        ),
        order_items:order_items (quantity)
      `
      // Performance : la liste n'utilise des lignes que la quantité totale.
      // Avant, toutes les colonnes de toutes les lignes (11 000+) étaient
      // téléchargées à chaque ouverture (~1 Mo compressé). Les actions
      // (POS, impression, facture) rechargent les lignes complètes.

      // Fetch orders without employee join (we'll enrich manually)
      let { data, error } = await supabase
        .from('orders')
        .select(baseSelect)
        // Les plus récentes EN HAUT, selon la date affichée (order_date, avec
        // heure) ; created_at départage. created_at seul ne suit pas toujours
        // l'ordre réel des commandes dans les données.
        .order('order_date', { ascending: false, nullsFirst: false })
        .order('created_at', { ascending: false })

      if (error) throw error
      
      // Manually fetch employee data for orders with employee_id OR created_by
      if (data && data.length > 0) {
        const employeeIds = [...new Set(
          data.map(o => o.employee_id || o.created_by).filter(Boolean)
        )]
        
        if (employeeIds.length > 0) {
          const { data: employees, error: empError } = await supabase
            .from('employees')
            .select('id, name, phone, role, status')
            .in('id', employeeIds)
          
          if (!empError && employees) {
            // Create a map of employee data
            const employeeMap = new Map(employees.map(emp => [emp.id, emp]))
            
            // Enrich orders with employee data (prefer employee_id, fallback to created_by)
            data = data.map(order => ({
              ...order,
              employee: employeeMap.get(order.employee_id || order.created_by)
            }))
          }
        }
      }
      
      // Statut de paiement RÉEL de chaque commande, calculé depuis ses factures
      // et acomptes (règle commune). La colonne orders.payment_status n'était
      // pas mise à jour quand une dette était payée ailleurs (crédits, suivi
      // client, factures, commercial...).
      if (data && data.length > 0) {
        try {
          const balances = await fetchOrderBalances(data as any)
          data = data.map((order: any) => {
            const b = balances.get(order.id)
            if (!b) return order
            // Anciennes commandes (avant le 2026-12-02) : statut ENREGISTRÉ
            // conservé tel quel (corrections manuelles visibles).
            if (isLegacyOrder(order)) {
              const storedPaid = order.payment_status === 'paid'
              return {
                ...order,
                paid_amount: storedPaid ? b.total : b.paid,
                remaining_amount: storedPaid ? 0 : b.remaining,
              }
            }
            return { ...order, payment_status: b.state, paid_amount: b.paid, remaining_amount: b.remaining }
          })
        } catch (balanceError) {
          console.warn('Order balances could not be computed:', balanceError)
        }
      }

      setOrders(data || [])
      try {
        sessionStorage.setItem(
          ORDERS_CACHE_KEY,
          JSON.stringify({ ts: Date.now(), orders: data || [] })
        )
      } catch (cacheWriteError) {
        console.warn('Orders cache write error:', cacheWriteError)
      }
    } catch (error) {
      if (!isAbortError(error)) {
        console.error('Error fetching orders:', error)
      }
    } finally {
      setLoading(false)
    }
  }

  const fetchCategories = async () => {
    try {
      let data: any[] | null = null
      let error: any = null

      const attempt = await supabase
        .from('product_categories')
        .select('id, name_ar, name_en')
        .eq('is_active', true)
        .order('name_ar')

      data = attempt.data as any[]
      error = attempt.error

      if (error) {
        const msg = String((error as any)?.message || '')
        const code = String((error as any)?.code || '')
        const missingIsActive = code === '42703' || msg.toLowerCase().includes('is_active')
        if (!missingIsActive) throw error

        const fallback = await supabase
          .from('product_categories')
          .select('id, name_ar, name_en')
          .order('name_ar')

        data = fallback.data as any[]
        error = fallback.error
      }

      if (error) throw error
      setCategories((data || []) as Category[])
    } catch (error) {
      if (!isAbortError(error)) {
        console.error('Error fetching categories:', error)
      }
      setCategories([])
    }
  }

  const fetchProductVariants = async () => {
    try {
      const { data, error } = await supabase
        .from('product_variants')
        .select('id, product_id, variant_name, unit_type, quantity_contained, barcode, purchase_price, price_a, price_b, price_c, price_d, price_e, stock, alert_threshold, is_active, is_default')
        .eq('is_active', true)
        .order('product_id')

      if (error) throw error

      const map: Record<string, ProductVariant[]> = {}
      ;(data || []).forEach((v: any) => {
        const pid = String(v.product_id)
        if (!map[pid]) map[pid] = []
        map[pid].push(v as ProductVariant)
      })
      setVariantsByProductId(map)
    } catch (error) {
      console.error('Error fetching variants:', error)
      setVariantsByProductId({})
    }
  }

  const filteredProducts = useMemo(() => {
    const search = normalizeSearch(productSearchTerm)
    return (products || []).filter((p) => {
      const matchesCategory = !selectedCategoryId || p.category_id === selectedCategoryId
      if (!matchesCategory) return false
      if (!search) return true

      return searchMatches(search, p.name_ar, (p as any).name_en, p.sku, (p as any).barcode)
    })
  }, [products, productSearchTerm, selectedCategoryId])

  const fetchClients = async () => {
    try {
      const { data, error } = await supabase
        .from('clients')
        .select('id, company_name_ar, company_name_en, address, city, contact_person_phone, subscription_tier')
        // is_active est NULL pour beaucoup de clients : ne pas les exclure
        .or('is_active.is.null,is_active.eq.true')
        .order('company_name_ar')
      
      if (error) throw error
      setClients(data || [])
    } catch (error) {
      console.error('Error fetching clients:', error)
    }
  }

  const fetchProducts = async () => {
    try {
      const { data, error } = await supabase
        .from('products')
        .select(`
          id, 
          sku, 
          name_ar, 
          price, 
          price_a, 
          price_b, 
          price_c, 
          price_d, 
          price_e, 
          image_url, 
          category_id,
          product_variants (
            id,
            price_a,
            price_b,
            price_c,
            price_d,
            price_e,
            stock,
            is_active,
            is_default
          )
        `)
        .eq('is_active', true)
        .order('name_ar')
      
      if (error) throw error
      
      console.log('Products loaded with variants:', data?.length || 0)
      setProducts(data || [])
    } catch (error) {
      console.error('Error fetching products:', error)
    }
  }

  const fetchCoupons = async () => {
    try {
      const { data, error } = await supabase
        .from('coupons')
        .select('*')
        .eq('is_active', true)
        .order('code')
      
      if (error) throw error
      setCoupons(data || [])
    } catch (error) {
      console.error('Error fetching coupons:', error)
      // Silently continue if coupons table doesn't exist
      setCoupons([])
    }
  }

  const fetchWarehouses = async () => {
    try {
      const { data, error } = await supabase
        .from('warehouses')
        .select('id, name, is_active')
        .eq('is_active', true)
        .order('name')

      if (error) throw error
      setWarehouses(data || [])
      
      // Auto-select first warehouse if none selected
      if (data && data.length > 0 && !orderData.warehouse_id) {
        setOrderData(prev => ({ ...prev, warehouse_id: data[0].id }))
      }
    } catch (error) {
      console.error('Error fetching warehouses:', error)
      setWarehouses([])
    }
  }

  const fetchStockData = async () => {
    try {
      // Fetch stock data
      // Stock unifié : somme des dépôts par produit (warehouse_stock)
      const totals = await fetchStockTotals()
      const stockData = Object.entries(totals).map(([product_id, q]) => ({
        product_id, quantity_in_stock: q, quantity_available: q, quantity_reserved: 0,
      }))
      
      // Fetch orders that should be considered as reserved stock
      let ordersData = null
      try {
        // First try to get order items directly
        const { data: orderItems, error: itemsError } = await supabase
          .from('order_items')
          .select('product_id, quantity, orders!inner(status)')
          .in('orders.status', ['confirmed', 'processing', 'shipped'])
        
        if (!itemsError) {
          ordersData = orderItems
        } else {
          // Fallback: try orders table with items
          const { data: orders, error: ordersError } = await supabase
            .from('orders')
            .select('status')
            .or('status.eq.confirmed,status.eq.processing,status.eq.shipped')
          
          if (!ordersError) {
            ordersData = orders
          }
        }
      } catch (ordersError) {
        console.warn('Could not fetch orders data, using stock data only:', ordersError)
        ordersData = null
      }
      
      // Calculate reserved quantities from orders
      const reservedFromOrders: { [key: string]: number } = {}
      
      if (ordersData) {
        ordersData.forEach((item: any) => {
          // Handle order_items structure (direct from order_items table)
          if (item.product_id && item.quantity) {
            const productId = item.product_id
            const quantity = item.quantity || 0
            reservedFromOrders[productId] = (reservedFromOrders[productId] || 0) + quantity
          }
          // Handle fallback orders structure (from orders table with items array)
          else if (item.items && Array.isArray(item.items)) {
            item.items.forEach((orderItem: any) => {
              const productId = orderItem.product_id || orderItem.product?.id
              const quantity = orderItem.quantity || 0
              if (productId) {
                reservedFromOrders[productId] = (reservedFromOrders[productId] || 0) + quantity
              }
            })
          }
        })
      }
      
      // Merge stock data with order reservations
      const mergedStockData = (stockData || []).map(stockItem => {
        const orderReserved = reservedFromOrders[stockItem.product_id] || 0
        const originalReserved = stockItem.quantity_reserved || 0
        const totalReserved = originalReserved + orderReserved
        
        return {
          ...stockItem,
          quantity_reserved: totalReserved,
          quantity_available: Math.max(0, (stockItem.quantity_in_stock || 0) - totalReserved)
        }
      })
      
      setStockData(mergedStockData)
    } catch (error) {
      console.error('Error fetching stock data:', error)
      setStockData([])
    }
  }

  const handleCreateClient = async () => {
    if (!newClient.company_name_ar || !newClient.address || !newClient.city || !newClient.contact_person_phone) {
      alert('يرجى ملء اسم العميل والعنوان والمدينة ورقم الهاتف')
      return
    }

    if (saving) return
    setSaving(true)
    try {
      // Create client with updated fields
      const { data: clientData, error: clientError } = await supabase
        .from('clients')
        .insert([{
          company_name_ar: newClient.company_name_ar,
          address: newClient.address,
          city: newClient.city,
          contact_person_phone: newClient.contact_person_phone,
          subscription_tier: newClient.subscription_tier,
          is_active: true
        }])
        .select()
        .single()

      if (clientError) throw clientError

      // Add to clients list and select it
      setClients([...clients, clientData])
      setOrderData({ ...orderData, client_id: clientData.id })
      
      // Reset form and close modal
      setNewClient({
        company_name_ar: '',
        address: '',
        city: '',
        contact_person_phone: '',
        subscription_tier: 'A'
      })
      setShowCreateClientModal(false)
      
      alert('تم إنشاء العميل بنجاح')
    } catch (error) {
      console.error('Error creating client:', error)
      alert('حدث خطأ أثناء إنشاء العميل')
    } finally {
      setSaving(false)
    }
  }

  const handleClientChange = (clientId: string) => {
    setOrderData({ ...orderData, client_id: clientId })
    setAllowAddressEdit(false) // Reset edit state when client changes
    setAllowPhoneEdit(false) // Reset edit state when client changes
    
    // Auto-fill phone and address when client is selected
    if (clientId) {
      const selectedClient = clients.find(client => client.id === clientId)
      
      if (selectedClient) {
        const hasPhone = selectedClient.contact_person_phone
        const hasAddress = selectedClient.address
        
        setOrderData(prev => ({
          ...prev,
          phone: hasPhone || '',
          delivery_address: hasAddress ? `${selectedClient.address}, ${selectedClient.city || ''}` : ''
        }))
        
        // Show notification if auto-fill occurred
        if (hasPhone || hasAddress) {
          setShowAutoFillNotification(true)
          setTimeout(() => setShowAutoFillNotification(false), 3000)
        }
        
        // Update existing order items with new pricing based on client category
        updateOrderItemsPricing(selectedClient.subscription_tier)
      }
    } else {
      // Clear fields when no client is selected
      setOrderData(prev => ({
        ...prev,
        phone: '',
        delivery_address: ''
      }))
      
      // Reset pricing to default for existing items
      updateOrderItemsPricing(null)
    }
  }
  const updateOrderItemsPricing = (clientTier: string | null) => {
    setOrderItems(prevItems => 
      prevItems.map(item => {
        const product = products.find(p => p.id === item.product_id)
        if (!product) return item
        
        let newUnitPrice = getProductPriceForClient(product)
        
        return {
          ...item,
          unit_price: newUnitPrice,
          line_total: item.quantity * newUnitPrice
        }
      })
    )
  }

  const getProductPriceForClient = (product: any) => {
    // Debug: Afficher les prix du produit
    console.log(`Price debug for ${product.name_ar}:`, {
      price_a: product.price_a,
      price_b: product.price_b,
      price_c: product.price_c,
      price_d: product.price_d,
      price_e: product.price_e,
      price: product.price,
      variants: product.product_variants,
      client_id: orderData.client_id,
      client_tier: clients.find(c => c.id === orderData.client_id)?.subscription_tier
    })
    
    // Priorité 1: Utiliser les prix du variant par défaut
    const defaultVariant = product.product_variants?.find((v: any) => v.is_default)
    const activeVariant = product.product_variants?.find((v: any) => v.is_active)
    const variantToUse = defaultVariant || activeVariant || product.product_variants?.[0]
    
    if (variantToUse) {
      const variantPrice = getVariantPriceForClient(variantToUse)
      if (variantPrice > 0) {
        console.log(`Using variant price for ${product.name_ar}: ${variantPrice}`)
        return variantPrice
      }
    }
    
    // Priorité 2: Utiliser les prix du produit de base
    const basePrice =
      (product.price_e ?? product.price ?? product.price_a ?? product.price_b ?? product.price_c ?? product.price_d ?? 0)
    
    if (!orderData.client_id) {
      return Number(basePrice) || 0
    }
    
    const selectedClient = clients.find(client => client.id === orderData.client_id)
    
    if (!selectedClient) {
      return Number(basePrice) || 0
    }
    
    let finalPrice = 0
    switch (selectedClient.subscription_tier) {
      case 'A':
        finalPrice = product.price_a || basePrice || 0
        break
      case 'B':
        finalPrice = product.price_b || basePrice || 0
        break
      case 'C':
        finalPrice = product.price_c || basePrice || 0
        break
      case 'D':
        finalPrice = product.price_d || basePrice || 0
        break
      case 'E':
        finalPrice = product.price_e || basePrice || 0
        break
      default:
        finalPrice = basePrice || 0
    }
    
    // Additional fallback - if still 0, try other price fields
    if (finalPrice === 0) {
      const prices = [product.price_a, product.price_b, product.price_c, product.price_d, product.price_e, product.price]
      const nonZeroPrice = prices.find(p => p && p > 0)
      if (nonZeroPrice) {
        finalPrice = nonZeroPrice
      } else {
        console.warn('All prices are 0 for product:', product.name_ar)
      }
    }
    
    console.log(`Final price for ${product.name_ar}: ${finalPrice}`)
    return finalPrice
  }

  const calculateOrderTotal = () => {
    let subtotal = orderItems.reduce((total, item) => total + item.line_total, 0)
    
    // Apply coupon discount if selected
    if (orderData.coupon_id) {
      const coupon = coupons.find(c => c.id === orderData.coupon_id)
      if (coupon) {
        if (coupon.discount_type === 'percentage') {
          subtotal = subtotal * (1 - coupon.discount_value / 100)
        } else {
          subtotal = subtotal - coupon.discount_value
        }
      }
    }
    
    // Apply TVA
    const tvaAmount = subtotal * (orderData.tva_rate / 100)
    const totalWithTVA = subtotal + tvaAmount
    
    return Math.max(0, totalWithTVA)
  }

  const calculateSubtotal = () => {
    let subtotal = orderItems.reduce((total, item) => total + item.line_total, 0)
    
    // Apply coupon discount if selected
    if (orderData.coupon_id) {
      const coupon = coupons.find(c => c.id === orderData.coupon_id)
      if (coupon) {
        if (coupon.discount_type === 'percentage') {
          subtotal = subtotal * (1 - coupon.discount_value / 100)
        } else {
          subtotal = subtotal - coupon.discount_value
        }
      }
    }
    
    return Math.max(0, subtotal)
  }

  const calculateTVA = () => {
    const subtotal = calculateSubtotal()
    return subtotal * (orderData.tva_rate / 100)
  }

  const getVariantPriceForClient = (variant: ProductVariant) => {
    const selectedClient = clients.find((c) => c.id === orderData.client_id)
    const tier = selectedClient?.subscription_tier
    switch (tier) {
      case 'A':
        return variant.price_a
      case 'B':
        return variant.price_b
      case 'C':
        return variant.price_c
      case 'D':
        return variant.price_d
      case 'E':
        return variant.price_e
      default:
        return variant.price_e
    }
  }

  const getStockQuantity = (productId: string, warehouseId?: string) => {
    const product = products.find(p => p.id === productId)

    // 1) Stock table (preferred when present)
    // If warehouseId is provided, prefer the matching warehouse row when the field exists.
    if (warehouseId) {
      const warehouseStock = stockData.find(item =>
        item.product_id === productId && (item as any).warehouse_id === warehouseId
      )
      const qty = Number(warehouseStock?.quantity_available || 0)
      if (qty > 0) return qty
    }

    // Otherwise get total stock across all warehouses
    const stockItem = stockData.find(item => item.product_id === productId)
    const qtyAvailable = Number(stockItem?.quantity_available || 0)
    if (qtyAvailable > 0) return qtyAvailable

    // 2) Variants stock (sum)
    const variantsTotal = (variantsByProductId[productId] || []).reduce((sum, v) => sum + Number(v.stock || 0), 0)
    if (variantsTotal > 0) return variantsTotal

    // 3) Base product stock (fallback)
    const baseStock = Number((product as any)?.stock || 0)
    return baseStock > 0 ? baseStock : 0
  }

  const getVariantStock = (productId: string, variantId: string) => {
    const v = (variantsByProductId[productId] || []).find(x => x.id === variantId)
    if (!v) return 0
    return Math.max(0, Number(v.stock || 0))
  }

  const validateStockForProduct = (productId: string, requestedQuantity: number, existingQuantity: number = 0) => {
    const availableStock = getStockQuantity(productId)
    const totalRequested = existingQuantity + requestedQuantity
    
    if (totalRequested > availableStock) {
      const product = products.find(p => p.id === productId)
      const productName = product ? product.name_ar : 'المنتج'
      
      alert(`⚠️ كمية غير متوفرة في المخزون!\n\n${productName}:\n- الكمية المتوفرة: ${availableStock}\n- الكمية المطلوبة: ${totalRequested}\n- الكمية الزائدة: ${totalRequested - availableStock}\n\nيرجى تعديل الكمية أو اختيار منتج آخر.`)
      return false
    }
    
    return true
  }

  const addOrderItem = (productId: string, quantity: number = 1) => {
    const itemKey = getOrderItemKey(productId)

    const existingItem = orderItems.find((item) => getOrderItemKey(item.product_id) === itemKey)
    const existingQuantity = existingItem ? existingItem.quantity : 0

    if (!validateStockForProduct(productId, quantity, existingQuantity)) {
      return
    }

    if (existingItem) {
      setOrderItems(orderItems.map(item =>
        getOrderItemKey(item.product_id) === itemKey
          ? { ...item, quantity: item.quantity + quantity, line_total: (item.quantity + quantity) * item.unit_price }
          : item
      ))
      return
    }

    const product = products.find(p => p.id === productId)
    if (!product) {
      console.error('Product not found:', productId)
      return
    }

    const unitPrice = getProductPriceForClient(product)

    setOrderItems([...orderItems, {
      product_id: productId,
      quantity,
      unit_price: unitPrice,
      line_total: quantity * unitPrice,
      product: {
        ...product,
        name_ar: product.name_ar,
        sku: product.sku
      }
    }])
  }

  const removeOrderItem = (productId: string) => {
    const key = getOrderItemKey(productId)
    setOrderItems(orderItems.filter(item => getOrderItemKey(item.product_id) !== key))
  }

  const updateOrderItemQuantity = (productId: string, quantity: number) => {
    if (quantity <= 0) {
      removeOrderItem(productId)
    } else {
      // Validate stock before updating quantity
      if (!validateStockForProduct(productId, 0, quantity)) {
        return // Stop if stock validation fails
      }
      
      setOrderItems(orderItems.map(item =>
        getOrderItemKey(item.product_id) === getOrderItemKey(productId)
          ? { ...item, quantity: quantity, line_total: quantity * item.unit_price }
          : item
      ))
    }
  }

  const saveOrderDraft = async () => {
    try {
      const draftData = {
        orderData,
        orderItems,
        selectedCategoryId,
        productSearchTerm,
        created_at: new Date().toISOString(),
        status: 'draft'
      }

      // Générer un ID unique pour le brouillon
      const draftId = `draft_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`
      
      // Sauvegarder dans localStorage avec un ID unique
      const draftWithId = { ...draftData, id: draftId }
      localStorage.setItem(`order_draft_${draftId}`, JSON.stringify(draftWithId))
      
      // Mettre à jour la liste des brouillons depuis localStorage
      fetchDraftsFromLocalStorage()
      
      alert('تم حفظ المسودة بنجاح')
    } catch (error) {
      console.error('Error saving draft:', error)
      alert('خطأ في حفظ المسودة')
    }
  }

  const fetchDraftsFromLocalStorage = () => {
    try {
      const drafts = []
      for (let i = 0; i < localStorage.length; i++) {
        const key = localStorage.key(i)
        if (key && key.startsWith('order_draft_')) {
          const draftData = localStorage.getItem(key)
          if (draftData) {
            drafts.push(JSON.parse(draftData))
          }
        }
      }
      // Trier par date de création (plus récent en premier)
      drafts.sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime())
      setDrafts(drafts)
    } catch (error) {
      console.error('Error fetching drafts from localStorage:', error)
      setDrafts([])
    }
  }

  const fetchDrafts = async () => {
    // Utiliser localStorage au lieu de la base de données
    fetchDraftsFromLocalStorage()
  }

  const loadDraft = (draft: any) => {
    if (draft?.orderData) {
      setOrderData((prev) => ({
        ...prev,
        ...draft.orderData,
        order_date: draft.orderData.order_date || prev.order_date,
        delivery_date: draft.orderData.delivery_date || ''
      }))
    }
    if (Array.isArray(draft?.orderItems)) {
      setOrderItems(draft.orderItems)
    }
    if (draft?.selectedCategoryId) {
      setSelectedCategoryId(draft.selectedCategoryId)
    }
    if (draft?.productSearchTerm) {
      setProductSearchTerm(draft.productSearchTerm)
    }
    setShowDraftsModal(false)
    setShowCreateModal(true)
  }

  const deleteDraft = (draftId: string) => {
    try {
      localStorage.removeItem(`order_draft_${draftId}`)
      fetchDraftsFromLocalStorage()
      alert('تم حذف المسودة بنجاح')
    } catch (error) {
      console.error('Error deleting draft:', error)
      alert('خطأ في حذف المسودة')
    }
  }

  const createInvoiceForOrder = async (order: any, items: any[]) => {
    try {
      let selectedClient = clients.find((c) => c.id === order.client_id)
      
      // If client not found in local state, fetch directly from database
      if (!selectedClient) {
        const { data: clientData, error: clientError } = await supabase
          .from('clients')
          .select('*')
          .eq('id', order.client_id)
          .single()
          
        if (clientError) {
          console.error('🔍 Error fetching client from database:', clientError)
        } else if (clientData) {
          selectedClient = clientData
        }
      }
      
      const clientName = selectedClient?.company_name_ar || 'عميل عام'
      const clientPhone = order.phone || selectedClient?.contact_person_phone || null
      const clientAddress = selectedClient?.address ? 
        `${selectedClient.address}${selectedClient.city ? `, ${selectedClient.city}` : ''}` : null

      const subtotal = order.subtotal || 0
      const taxRate = Number(order.tax_rate || orderData.tva_rate || 0)
      const taxAmount = order.tax_amount || (subtotal * (taxRate / 100))
      const totalAmount = order.total_amount || order.final_amount || (subtotal + taxAmount)

      const invoiceItems = (items || []).map((item: any) => ({
        product_id: item.product_id,
        product_name_ar: item.product_name_ar,
        product_sku: item.product_sku,
        quantity: item.quantity,
        unit_price: item.unit_price,
        line_total: item.line_total
      }))

      const invoicePayloadBase: any = {
        invoice_number: `FAC-${order.order_number}`,
        invoice_date: (() => {
          const d = new Date(order.order_date || Date.now())
          const ok = !isNaN(d.getTime()) ? d : new Date()
          return `${ok.getFullYear()}-${String(ok.getMonth() + 1).padStart(2, '0')}-${String(ok.getDate()).padStart(2, '0')}`
        })(),
        client_id: order.client_id,
        client_name: clientName,
        client_phone: clientPhone,
        client_address: clientAddress,
        company_name_ar: 'بقالينو',
        order_id: order.id,
        order_number: order.order_number,
        subtotal,
        tax_rate: taxRate,
        tax_amount: taxAmount,
        discount_amount: 0,
        total_amount: totalAmount,
        paid_amount: 0,
        remaining_amount: totalAmount,
        currency: 'MAD',
        status: 'sent',
        payment_status: 'unpaid',
        items: invoiceItems
      }

      const tryInsert = async (payload: any) => {
        return await supabase.from('invoices').insert(payload)
      }

      let { error } = await tryInsert(invoicePayloadBase)
      if (error) {
        const msg = String((error as any)?.message || '')
        const code = String((error as any)?.code || '')
        const missingCols =
          code === '42703' ||
          code === 'PGRST204' ||
          msg.includes('payment_status') ||
          msg.includes('tax_rate') ||
          msg.includes('tax_amount') ||
          msg.includes("'items'") ||
          msg.includes(' items ')
        if (missingCols) {
          const stripped: any = { ...invoicePayloadBase }
          delete stripped.items
          delete stripped.payment_status
          delete stripped.payment_method
          delete stripped.tax_rate
          delete stripped.tax_amount
          delete stripped.discount_amount
          ;({ error } = await tryInsert(stripped))
        }
      }

      if (error) {
        console.error('Error creating invoice automatically:', error)
      }
    } catch (error) {
      console.error('Unexpected error creating invoice automatically:', error)
    }
  }

  const handleCreateOrder = async () => {
    if (!orderData.client_id || !orderData.phone || !orderData.delivery_address || orderItems.length === 0) {
      console.error('❌ Missing required fields for order creation')
      alert('يرجى اختيار عميل وإدخال رقم الهاتف وعنوان التوصيل وإضافة منتج واحد على الأقل')
      return
    }

    // Check if order total is 0
    const orderTotal = orderItems.reduce(
      (sum, item) => sum + Number((item.line_total ?? (Number(item.unit_price || 0) * Number(item.quantity || 0))) || 0),
      0
    )
    
    if (orderTotal === 0) {
      console.error('❌ Order total is 0 - cannot create order')
      alert('❌ لا يمكن إنشاء أمر بمبلغ إجمالي 0. يرجى التحقق من أسعار المنتجات.')
      return
    }

    if (saving) return
    setSaving(true)
    try {
      const orderNumber = `ORD-${Date.now()}${Math.floor(Math.random() * 1000)}`
      const orderTotal = orderItems.reduce(
        (sum, item) => sum + Number((item.line_total ?? (Number(item.unit_price || 0) * Number(item.quantity || 0))) || 0),
        0
      )
      const orderItemsData = orderItems.map(item => ({
        product_id: item.product_id,
        product_name_ar: item.product?.name_ar,
        product_sku: item.product?.sku,
        quantity: item.quantity,
        unit_price: item.unit_price,
        line_total: (item.line_total ?? (Number(item.unit_price || 0) * Number(item.quantity || 0))),
        variant_id: item.variant_id || null,
        unit_type: item.unit_type || 'unit'
      }))

      const orderPayload = {
        order_number: orderNumber,
        client_id: orderData.client_id,
        phone: orderData.phone,
        delivery_address: orderData.delivery_address,
        warehouse_id: orderData.warehouse_id,
        // Total enregistré = total affiché (coupon et TVA compris). Avant, la
        // somme brute des lignes était enregistrée : le client voyait 1080 et
        // la commande valait 1000.
        subtotal: orderTotal,
        discount_amount: Math.round(Math.max(0, orderTotal - calculateSubtotal()) * 100) / 100,
        tax_amount: calculateTVA(),
        total_amount: Math.round(calculateOrderTotal() * 100) / 100,
        status: 'pending',
        payment_status: 'unpaid',
        payment_method: null,
        created_at: new Date().toISOString()
      }

      const { data: order, error } = await supabase
        .from('orders')
        .insert(orderPayload)
        .select()
        .single()

      if (error) {
        console.error('❌ Error creating order:', error)
        throw error
      }

      // Insert order items separately
      const orderItemsToInsert = orderItemsData.map(item => ({
        ...item,
        order_id: order.id,
        created_at: new Date().toISOString()
      }))

      const tryInsertOrderItems = async (rows: any[]) => {
        return await supabase
          .from('order_items')
          .insert(rows)
      }

      let { error: orderItemsInsertError } = await tryInsertOrderItems(orderItemsToInsert)

      // Colonne unit_type absente (migration non appliquée) : on réessaie sans elle.
      if (orderItemsInsertError && String((orderItemsInsertError as any)?.message || '').includes('unit_type')) {
        const retry = await tryInsertOrderItems(orderItemsToInsert.map(({ unit_type: _unit, ...rest }: any) => rest))
        orderItemsInsertError = retry.error
      }

      if (orderItemsInsertError) {
        const msg = String((orderItemsInsertError as any)?.message || '')
        const code = String((orderItemsInsertError as any)?.code || '')
        const missingCols =
          code === '42703' ||
          code === 'PGRST204' ||
          msg.includes("Could not find the '")

        if (missingCols) {
          const stripped = orderItemsToInsert.map((it) => {
            const copy: any = {
              order_id: it.order_id,
              product_id: it.product_id,
              quantity: it.quantity,
              unit_price: it.unit_price,
              line_total: it.line_total
            }
            return copy
          })

          const retry = await tryInsertOrderItems(stripped)
          orderItemsInsertError = retry.error
        }
      }

      if (orderItemsInsertError) {
        console.error('❌ Error inserting order items:', orderItemsInsertError)
        // Don't throw error here, as order was created successfully
        console.warn('Order created but items failed to insert')
      }

      await createInvoiceForOrder(order, orderItemsToInsert)

      // Reset form and close modal
      setShowCreateModal(false)
      setShowAutoFillNotification(false)
      localStorage.removeItem('order_create_draft')
      setOrderData({
        client_id: '',
        phone: '',
        delivery_address: '',
        order_date: new Date().toISOString().split('T')[0],
        delivery_date: '',
        coupon_id: '',
        notes: '',
        tva_rate: 0,
        warehouse_id: warehouses[0]?.id || ''
      })
      setOrderItems([])
      setSelectedCategoryId('')
      setProductSearchTerm('')
      
      // Refresh orders
      fetchOrders(true)
      
      alert('تم إنشاء الطلب بنجاح')
      
      // Show status modal for the newly created order
      const newOrder = order
      setSelectedOrder(newOrder)
      setNewStatus('pending')
      setShowStatusModal(true)
    } catch (error: any) {
      console.error('Error creating order:', error)
      alert(`حدث خطأ أثناء إنشاء الطلب: ${error?.message || 'خطأ غير معروف'}`)
    } finally {
      setSaving(false)
    }
  }

  // Calculate total quantity for an order
  const getOrderTotalQuantity = (order: any) => {
    // Try order_items first (from the main query), then fallback to items
    const items = order.order_items || order.items
    if (!items || !Array.isArray(items)) return 0
    return items.reduce((total: number, item: any) => total + (item.quantity || 0), 0)
  }

  // Statut de paiement modifié À LA MAIN (anciennes commandes, dont le statut
  // enregistré est affiché tel quel). Avant : aucun écran ne permettait de
  // repasser une commande « مدفوع » en dette.
  const saveManualPaymentStatus = async () => {
    if (!selectedOrder || saving) return
    const order = selectedOrder
    const total = Number(order.final_amount || order.total_amount || 0)

    // → Non payé (dette) : annule les paiements de la commande (gardés dans
    //   l'historique) et remet ses factures à 0 payé.
    if (manualPayStatus === 'unpaid') {
      if (!window.confirm(
        `إرجاع الطلب ${order.order_number} إلى « غير مدفوع (دين) » ؟

` +
        `• سيتم إلغاء الدفعات المسجلة لهذا الطلب (تبقى في السجل ولا تحسب في الصندوق).
` +
        `• يصبح المبلغ ${total.toFixed(2)} MAD دينا على العميل.`
      )) return
      setSaving(true)
      try {
        await markUnpaid({ orderId: order.id })
        try { sessionStorage.removeItem(ORDERS_CACHE_KEY) } catch {}
        setShowStatusModal(false)
        setSelectedOrder(null)
        setNewStatus('')
        await fetchOrders(true)
        alert('✅ أصبح الطلب غير مدفوع (دين)')
      } catch (error: any) {
        alert(`حدث خطأ: ${error?.message || ''}`)
      } finally {
        setSaving(false)
      }
      return
    }

    // Anciennes commandes : statut enregistré modifiable directement
    if (isLegacyOrder(order as any)) {
      const labels: Record<string, string> = { paid: 'مدفوع', partial: 'مدفوع جزئيا' }
      if (!window.confirm(`تغيير حالة الدفع للطلب ${order.order_number} إلى: ${labels[manualPayStatus]} ؟`)) return
      setSaving(true)
      try {
        const { error } = await supabase.from('orders').update({ payment_status: manualPayStatus }).eq('id', order.id)
        if (error) throw error
        try { sessionStorage.removeItem(ORDERS_CACHE_KEY) } catch {}
        setShowStatusModal(false)
        setSelectedOrder(null)
        setNewStatus('')
        await fetchOrders(true)
        alert('تم تحديث حالة الدفع')
      } catch (error: any) {
        alert(`حدث خطأ أثناء تحديث حالة الدفع: ${error?.message || ''}`)
      } finally {
        setSaving(false)
      }
      return
    }

    // Commandes récentes : payé / partiel = enregistrer la dette réglée
    // (fenêtre « إضافة دفعة », montant restant pré-rempli pour « payé »)
    const remaining = await getOrderRemainingAmount(order.id, total)
    if (remaining <= 0.009) {
      alert('هذا الطلب مدفوع بالكامل')
      return
    }
    setShowStatusModal(false)
    setRemainingAmount(remaining)
    setPaymentData({
      amount: manualPayStatus === 'paid' ? remaining.toFixed(2) : '',
      payment_method: 'cash',
      payment_date: new Date().toISOString().split('T')[0]
    })
    setShowPaymentModal(true)
  }

  const updateOrderStatus = async () => {
    if (!selectedOrder) return

    if (!newStatus) return

    if (saving) return
    setSaving(true)
    try {
      const previousStatus = selectedOrder.status

      // Passage à "livré" : on route vers la caisse pour ouvrir la fenêtre de
      // paiement (ticket + facture). Le statut « livrée » n'est PAS écrit ici :
      // c'est la vente réussie en caisse qui l'écrit (POSPage). Si la caisse est
      // abandonnée, la commande garde son statut. Le stock est déduit par la
      // vente, donc rien n'est déduit ici (pas de double déduction).
      if (newStatus === 'delivered' && previousStatus !== 'delivered') {
        const orderToSell = selectedOrder
        setShowStatusModal(false)
        setNewStatus('')
        try { sessionStorage.removeItem(ORDERS_CACHE_KEY) } catch {}
        await editOrderInPOS(orderToSell, { autoOpenPayment: true })
        return
      }

      // Sortie de "livré" : AUTORISÉE (process flexible) après confirmation.
      // Le statut ne touche jamais au stock : c'est la vente en caisse qui le
      // déduit. Remettre du stock ici créait du stock fantôme. Pour annuler la
      // vente elle-même (stock + paiements), passer par la facture (المبيعات).
      if (previousStatus === 'delivered' && newStatus !== 'delivered') {
        const linkedInvoice = await loadLinkedInvoiceForOrder(selectedOrder)
        const ok = window.confirm(
          (linkedInvoice?.id ? `هذا الطلب مرتبط بفاتورة البيع ${linkedInvoice.invoice_number || ''}.\n` : '') +
          `تغيير الحالة لن يلغي الفاتورة ولن يغير المخزون.\n` +
          `لإلغاء البيع واسترجاع المخزون، افتح الفاتورة من صفحة المبيعات.\n\n` +
          `هل تريد تغيير الحالة؟`
        )
        if (!ok) return
      }

      const { error } = await supabase
        .from('orders')
        .update({
          status: newStatus
        })
        .eq('id', selectedOrder.id)

      if (error) {
        console.error('Update error:', error)
        throw error
      }

      try { sessionStorage.removeItem(ORDERS_CACHE_KEY) } catch {}
      setShowStatusModal(false)
      setSelectedOrder(null)
      setNewStatus('')

      fetchOrders(true)
    } catch (error: any) {
      console.error('Error updating order status:', error)
      alert(`حدث خطأ أثناء تحديث الحالة: ${error?.message || 'خطأ غير معروف'}`)
    } finally {
      setSaving(false)
    }
  }

  // Reste à payer d'une commande : factures (tous paiements, d'où qu'ils
  // viennent) + acomptes non rattachés. Avant : seuls les paiements faits
  // depuis cette page comptaient, une dette payée ailleurs restait affichée.
  const getOrderRemainingAmount = async (orderId: string, orderTotal: number): Promise<number> => {
    try {
      const bal = await fetchOrderBalance({ id: orderId, total_amount: orderTotal })
      return bal.remaining
    } catch (error) {
      console.error('Error getting remaining amount:', error)
      return orderTotal
    }
  }

  const addPayment = async () => {
    if (!selectedOrder) return
    if (!paymentData.amount || !(parseFloat(paymentData.amount) > 0)) {
      alert('يرجى إدخال مبلغ الدفعة')
      return
    }

    if (saving) return
    setSaving(true)
    try {
      const orderTotal = selectedOrder.final_amount || selectedOrder.total_amount
      const paymentAmount = parseFloat(paymentData.amount)

      if (!Number.isFinite(paymentAmount) || paymentAmount <= 0) {
        alert('يرجى إدخال مبلغ صحيح')
        return
      }

      // Solde réel de la commande (factures + acomptes, d'où qu'ils viennent)
      const balanceBefore = await fetchOrderBalance(selectedOrder as any)
      if (paymentAmount > balanceBefore.remaining + 0.01) {
        alert(`المبلغ يتجاوز المبلغ المتبقي (${balanceBefore.remaining.toFixed(2)} MAD)`)
        return
      }

      // Facture de la commande à créditer (celle qui a encore un reste)
      const { data: orderInvoices, error: orderInvoicesError } = await supabase
        .from('invoices')
        .select('id, total_amount, paid_amount, amount_paid, status, order_id, payment_method, created_at, payments(amount, status, order_id)')
        .eq('order_id', selectedOrder.id)
        .order('created_at', { ascending: true })
      if (orderInvoicesError) throw orderInvoicesError
      const billable = (orderInvoices || []).filter(isBillableInvoice)
      const targetInvoice: any = billable.find((inv: any) => invoiceRemaining(inv) > 0.009) || null

      const paymentPayload: any = {
        order_id: selectedOrder.id,
        // Rattaché à la facture quand elle existe : le paiement est alors vu
        // partout (crédits, suivi client, factures, commercial...)
        invoice_id: targetInvoice?.id || null,
        payment_number: newPaymentNumber(),
        client_id: selectedOrder.client_id || null,
        amount: paymentAmount,
        payment_method: paymentData.payment_method,
        payment_date: paymentData.payment_date,
        status: 'completed'
      }

      if (paymentData.payment_method === 'check') {
        paymentPayload.check_number = chequeData.cheque_number || null
        paymentPayload.check_bank = chequeData.bank_name || null
        paymentPayload.check_deposit_date = chequeData.deposit_date || null
      }

      let { error: paymentInsertError } = await supabase
        .from('payments')
        .insert(paymentPayload)

      if (paymentInsertError && paymentData.payment_method === 'check') {
        // Colonnes de détail du chèque absentes sur certaines installations
        const { check_bank, check_deposit_date, ...minimal } = paymentPayload
        void check_bank; void check_deposit_date
        ;({ error: paymentInsertError } = await supabase.from('payments').insert(minimal))
      }

      if (paymentInsertError) {
        console.error('❌ Error inserting payment:', paymentInsertError)
        throw paymentInsertError
      }

      // Facture (tous les champs de solde + statut) puis statut de la commande
      if (targetInvoice) {
        const { error: invErr } = await saveInvoicePaid(
          targetInvoice.id,
          invoiceTotal(targetInvoice),
          invoicePaid(targetInvoice) + paymentAmount,
          targetInvoice.status,
          selectedOrder.id
        )
        if (invErr) throw invErr
      } else {
        await syncOrderPaymentStatus(selectedOrder.id)
      }
      await supabase
        .from('orders')
        .update({ payment_method: paymentData.payment_method })
        .eq('id', selectedOrder.id)

      const newTotalPaid = balanceBefore.paid + paymentAmount
      const newPaymentStatus = paymentStateOf(balanceBefore.total, newTotalPaid)

      setShowPaymentModal(false)
      await fetchOrders(true)
      
      // Reset payment and cheque data
      setPaymentData({
        amount: '',
        payment_method: 'cash',
        payment_date: new Date().toISOString().split('T')[0]
      })
      setChequeData({
        bank_name: '',
        cheque_number: '',
        deposit_date: ''
      })
      
      // Also trigger a refresh of invoices if they're cached in the app
      // This ensures the payment status is reflected in the invoices page
      window.dispatchEvent(new CustomEvent('order-payment-updated', { 
        detail: { 
          orderId: selectedOrder.id,
          paymentStatus: newPaymentStatus,
          newTotalPaid: newTotalPaid
        } 
      }))
      
      alert('تم تسجيل الدفعة بنجاح')
    } catch (error: any) {
      console.error('Error adding payment:', error)
      alert(`حدث خطأ أثناء تسجيل الدفعة: ${error?.message || 'خطأ غير معروف'}`)
    } finally {
      setSaving(false)
    }
  }

  const generateInvoice = () => {
    if (!selectedOrder) return
    
    // Store order data in sessionStorage for the invoice page
    sessionStorage.setItem('invoiceOrderData', JSON.stringify(selectedOrder))
    
    // Navigate to invoice creation page
    navigate('/invoices/create')
  }

  const loadOrderItemsForAction = async (order: Order) => {
    if (Array.isArray(order.items) && order.items.length > 0) {
      return order.items.map((item: any) => ({
        ...item,
        product_name_ar: getOrderItemDisplayName(item),
      }))
    }

    const { data, error } = await supabase
      .from('order_items')
      .select(`
        *,
        products (
          id,
          sku,
          name_ar,
          image_url
        )
      `)
      .eq('order_id', order.id)

    if (error) throw error
    return ((data || []) as any[]).map((item) => ({
      ...item,
      product_name_ar: getOrderItemDisplayName(item),
    })) as OrderItem[]
  }

  const loadLinkedInvoiceForOrder = async (order: Order) => {
    const { data: invoicesByOrderId, error: invoicesByOrderIdError } = await supabase
      .from('invoices')
      .select('id, invoice_number, order_id, order_number, paid_amount, total_amount, created_at')
      .eq('order_id', order.id)
      .order('created_at', { ascending: false })
      .limit(1)

    if (invoicesByOrderIdError) throw invoicesByOrderIdError

    if (Array.isArray(invoicesByOrderId) && invoicesByOrderId.length > 0) {
      return invoicesByOrderId[0]
    }

    // Repli par numéro UNIQUEMENT pour les anciennes factures sans order_id :
    // des commandes ont le même numéro (doublons), et une facture rattachée à
    // une AUTRE commande ne doit jamais être prise (la caisse l'écrasait).
    const { data: invoicesByOrderNumber, error: invoicesByOrderNumberError } = await supabase
      .from('invoices')
      .select('id, invoice_number, order_id, order_number, paid_amount, total_amount, created_at')
      .eq('order_number', order.order_number)
      .is('order_id', null)
      .order('created_at', { ascending: false })
      .limit(1)

    if (invoicesByOrderNumberError) throw invoicesByOrderNumberError

    if (Array.isArray(invoicesByOrderNumber) && invoicesByOrderNumber.length > 0) {
      return invoicesByOrderNumber[0]
    }

    return null
  }

  const printOrderTicket = async (order: Order) => {
    try {
      const items = await loadOrderItemsForAction(order)
      const total = Number(order.final_amount || order.total_amount || 0)
      const totalQty = items.reduce((sum, item) => sum + (Number(item.quantity) || 0), 0)
      const createdAt = new Date(order.order_date || new Date().toISOString())

      const printWindow = window.open('', '_blank', 'width=420,height=900')
      if (!printWindow) return

      // Même mise en page que le ticket de vente de la caisse (demande client :
      // « le bon des commandes comme celui des ventes »).
      let companyInfo: any = {}
      try { companyInfo = JSON.parse(localStorage.getItem('companyInfo') || '{}') || {} } catch { companyInfo = {} }
      const companyName = companyInfo.company_name_ar || companyInfo.company_name || 'BA9ALINO'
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
      const cell = 'padding: 4px 2px; text-align: right; word-break: break-word; border: 1px solid #000;'

      const html = `
        <html>
          <head>
            <title>بون الطلب ${order.order_number || ''}</title>
            <style>@page { size: 80mm auto; margin: 0; } body { margin: 0; }</style>
          </head>
          <body>
            <div style="direction: rtl; font-family: monospace; color: #000; width: 80mm; max-width: 80mm; box-sizing: border-box; margin: 0 auto; padding: 3mm; font-size: 14px; line-height: 1.35; font-weight: bold;">
              <div style="text-align: center; margin-bottom: 6px;">
                <div style="font-size: 20px; font-weight: bold;">${companyName}</div>
                <div style="font-size: 16px; font-weight: bold;">بون الطلب</div>
                ${companyInfo.address_ar ? `<div style="font-size: 12px;">${companyInfo.address_ar}</div>` : ''}
                ${companyInfo.phone ? `<div style="font-size: 12px;">${companyInfo.phone}</div>` : ''}
              </div>

              <div style="border-top: 1px dashed #000; border-bottom: 1px dashed #000; padding: 6px 0; margin: 6px 0;">
                <div style="display: flex; justify-content: space-between;">
                  <div>رقم الطلب :</div>
                  <div>${order.order_number || ''}</div>
                </div>
                <div style="display: flex; justify-content: space-between;">
                  <div>التاريخ :</div>
                  <div>${createdAt.toLocaleDateString('fr-FR')} - ${createdAt.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })}</div>
                </div>
                <div style="display: flex; justify-content: space-between;">
                  <div>الزبون :</div>
                  <div style="max-width: 46mm; text-align: left; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;">${order.client?.company_name_ar || ''}</div>
                </div>
              </div>

              <table style="width: 100%; table-layout: fixed; border-collapse: collapse; font-size: 12px; border: 1px solid #000;">
                <colgroup>
                  <col style="width: 12%;" />
                  <col style="width: 12%;" />
                  <col style="width: 16%;" />
                  <col style="width: 38%;" />
                  <col style="width: 22%;" />
                </colgroup>
                <thead>
                  <tr style="background: #f9f9f9;">
                    <th style="${cell}">الكمية</th>
                    <th style="${cell}">الوحدة</th>
                    <th style="${cell}">الثمن</th>
                    <th style="${cell}">الاسم</th>
                    <th style="${cell} text-align: left;">المجموع</th>
                  </tr>
                </thead>
                <tbody>
                  ${items.map((item: any) => `
                    <tr>
                      <td style="${cell}">${Number(item.quantity || 0)}</td>
                      <td style="${cell}">${unitLabel(item.unit_type)}</td>
                      <td style="${cell}">${Number(item.unit_price || 0).toFixed(2)}</td>
                      <td style="${cell}">${getOrderItemDisplayName(item)}</td>
                      <td style="${cell} text-align: left;">${Number(item.line_total || 0).toFixed(2)}</td>
                    </tr>
                  `).join('')}
                </tbody>
              </table>

              <div style="border-top: 1px dashed #000; margin-top: 6px; padding-top: 6px;">
                <div style="display: flex; justify-content: space-between; font-weight: bold; font-size: 18px;">
                  <div>المجموع</div>
                  <div>${total.toFixed(2)} DH</div>
                </div>
                <div style="display: flex; justify-content: space-between; margin-top: 6px;">
                  <div>مجموع المواد</div>
                  <div>${totalQty}</div>
                </div>
              </div>

              <div style="text-align: center; margin-top: 10px; border-top: 1px dashed #000; padding-top: 8px; font-size: 12px;">
                شكرا لثقتكم بنا
              </div>
            </div>
            <script>
              window.onload = function() { window.print(); setTimeout(() => window.close(), 150); }
            </script>
          </body>
        </html>
      `

      printWindow.document.open()
      printWindow.document.write(html)
      printWindow.document.close()
    } catch (error) {
      console.error('Error printing order ticket:', error)
      alert('حدث خطأ أثناء طباعة التذكرة')
    }
  }

  // ======== BON DE RASSEMBLEMENT (ticket 80mm) ========
  // Plusieurs commandes (tous commerciaux) → un seul bon : chaque produit
  // regroupé avec son TOTAL, le détail par client en dessous et une case à
  // cocher par ligne pour préparer/emballer ; puis la liste de livraison par
  // client (adresse, téléphone, commercial) avec une case à cocher.
  // options.productsOnly : seulement les produits regroupés avec leur total
  // (sans le détail par client ni la liste de livraison).
  const printPickingTicket = async (ordersToPick: Order[], options?: { productsOnly?: boolean }) => {
    const productsOnly = !!options?.productsOnly
    const list = ordersToPick.filter(o => o.status !== 'cancelled')
    if (list.length === 0) { alert('لا توجد طلبات صالحة للتجميع'); return }
    // Ouvrir la fenêtre AVANT les chargements (sinon bloquée comme pop-up)
    const printWindow = window.open('', '_blank', 'width=420,height=900')
    if (!printWindow) { alert('يرجى السماح بالنوافذ المنبثقة للطباعة'); return }
    printWindow.document.write('<p style="font-family:sans-serif;text-align:center;margin-top:40px">... جاري التحضير</p>')
    try {
      const escMap: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }
      const esc = (v: any) => String(v ?? '').replace(/[&<>"]/g, c => escMap[c])
      const fmt = (n: number) => (Math.round(n * 1000) / 1000).toString()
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
      const clientName = (o: Order) => o.client?.company_name_ar || o.client?.company_name_en || 'زبون'
      const sellerName = (o: Order) => o.employee?.name || ''

      const itemsByOrder = await Promise.all(list.map(o => loadOrderItemsForAction(o).catch(() => [] as any[])))

      // Unités de vente des produits (contenu du carton, du sac…) pour regrouper
      // cartons et pièces d'un même produit : 40 pièces -> « 3 كرتون + 4 pièce ».
      const productIds = Array.from(new Set(itemsByOrder.flat().map((it: any) => it?.product_id).filter(Boolean)))
      const variantsByProduct = new Map<string, any[]>()
      for (let i = 0; i < productIds.length; i += 200) {
        const { data } = await supabase
          .from('product_variants')
          .select('product_id, unit_type, quantity_contained')
          .in('product_id', productIds.slice(i, i + 200))
          .eq('is_active', true)
        for (const v of (data || []) as any[]) {
          const arr = variantsByProduct.get(v.product_id) || []
          arr.push(v)
          variantsByProduct.set(v.product_id, arr)
        }
      }

      type Line = { client: string; order: string; qty: number; unit: string }
      const groups = new Map<string, { name: string; unit: string; total: number; lines: Line[]; vs: any[] }>()
      list.forEach((o, idx) => {
        for (const it of (itemsByOrder[idx] || []) as any[]) {
          const qty = Number(it?.quantity) || 0
          if (!qty) continue
          const name = getOrderItemDisplayName(it)
          const unit = normalizeUnitType(it?.unit_type || 'unit')
          const vs = (it?.product_id && variantsByProduct.get(it.product_id)) || []
          const base = baseSaleUnit(vs)
          const content = piecesPerSaleUnit(unit, vs)
          // Convertible en unité de base : l'unité de base, ou un emballage dont le contenu est connu.
          const convertible = unit === base || (isPackUnit(unit) && content > 1)
          const key = convertible ? `${it?.product_id || name}|${base}` : `${it?.product_id || name}|${unit}`
          const g = groups.get(key) || { name, unit: convertible ? base : unit, total: 0, lines: [] as Line[], vs: convertible ? vs : [] }
          g.total += convertible ? qty * content : qty
          const existing = g.lines.find(l => l.order === o.order_number && l.unit === unit)
          if (existing) existing.qty += qty
          else g.lines.push({ client: clientName(o), order: o.order_number || '', qty, unit })
          groups.set(key, g)
        }
      })
      const totalText = (p: { total: number; unit: string; vs: any[] }) =>
        p.vs.length > 0
          ? splitInPacks(p.total, p.vs).map(x => `${fmt(x.quantity)} ${unitLabel(x.unit)}`).join(' + ')
          : `${fmt(p.total)} ${unitLabel(p.unit)}`
      const products = Array.from(groups.values()).sort((a, b) => a.name.localeCompare(b.name, 'ar'))
      const totalsByUnit = new Map<string, number>()
      products.forEach(p => totalsByUnit.set(p.unit, (totalsByUnit.get(p.unit) || 0) + p.total))
      const grandAmount = list.reduce((s, o) => s + (Number(o.final_amount || o.total_amount) || 0), 0)

      let companyInfo: any = {}
      try { companyInfo = JSON.parse(localStorage.getItem('companyInfo') || '{}') || {} } catch { companyInfo = {} }
      const companyName = companyInfo.company_name_ar || companyInfo.company_name || 'BA9ALINO'
      const now = new Date()
      const box = '<span style="display:inline-block;width:15px;height:15px;border:2px solid #000;margin-left:6px;vertical-align:middle;"></span>'
      const sellers = Array.from(new Set(list.map(sellerName).filter(Boolean)))

      const productsOnlyHtml = products.map((p, i) => `
        <div style="display:flex; align-items:center; gap:4px; border-bottom: 1px dashed #000; padding: 6px 0; font-size: 17px; page-break-inside: avoid;">
          ${box}<div style="flex:1;">${i + 1}. ${esc(p.name)}</div>
          <div style="white-space:nowrap; font-size: 19px;">${totalText(p)}</div>
        </div>`).join('')

      const productsHtml = productsOnly ? productsOnlyHtml : products.map((p, i) => `
        <div style="border-bottom: 1px dashed #000; padding: 6px 0; page-break-inside: avoid;">
          <div style="display:flex; align-items:flex-start; gap:4px; font-size: 17px;">
            ${box}<div style="flex:1;">${i + 1}. ${esc(p.name)}</div>
          </div>
          ${p.lines.map(l => `
            <div style="display:flex; justify-content:space-between; align-items:center; font-size: 14px; padding: 2px 0; margin-right: 22px;">
              <div>${box}${esc(l.client)} <span style="font-size:11px;">(${esc(l.order)})</span></div>
              <div style="white-space:nowrap;">${fmt(l.qty)} ${unitLabel(l.unit)}</div>
            </div>`).join('')}
          <div style="display:flex; justify-content:space-between; font-size: 18px; margin-top: 3px; border-top: 1px solid #000; padding-top: 3px;">
            <div>المجموع</div>
            <div>${totalText(p)}</div>
          </div>
        </div>`).join('')

      const deliveryHtml = productsOnly ? '' : list.map((o, i) => {
        const addr = [o.client?.address, o.client?.city].filter(Boolean).join(' - ')
        return `
        <div style="border-bottom: 1px dashed #000; padding: 5px 0; page-break-inside: avoid;">
          <div style="display:flex; justify-content:space-between; font-size: 16px;">
            <div>${box}${i + 1}. ${esc(clientName(o))}</div>
            <div style="white-space:nowrap;">${(Number(o.final_amount || o.total_amount) || 0).toFixed(2)} د.م</div>
          </div>
          <div style="font-size: 12px; margin-right: 22px;">
            ${esc(o.order_number || '')}${sellerName(o) ? ` • ${esc(sellerName(o))}` : ''}
            ${o.client?.contact_person_phone ? `<br/>📞 ${esc(o.client.contact_person_phone)}` : ''}
            ${addr ? `<br/>📍 ${esc(addr)}` : ''}
          </div>
        </div>`
      }).join('')

      const html = `
        <html>
          <head>
            <title>بون التجميع (${list.length})</title>
            <style>@page { size: 80mm auto; margin: 0; } body { margin: 0; } * { -webkit-print-color-adjust: exact; print-color-adjust: exact; }</style>
          </head>
          <body>
            <div style="direction: rtl; font-family: Arial, Tahoma, sans-serif; color: #000; width: 80mm; max-width: 80mm; box-sizing: border-box; margin: 0 auto; padding: 3mm; font-size: 14px; line-height: 1.4; font-weight: bold;">
              <div style="text-align: center; margin-bottom: 6px;">
                <div style="font-size: 20px;">${esc(companyName)}</div>
                <div style="font-size: 19px; border: 2px solid #000; padding: 2px; margin-top: 4px;">بون التجميع والتحضير</div>
                <div style="font-size: 12px; margin-top: 4px;">${now.toLocaleDateString('fr-MA')} ${now.toLocaleTimeString('fr-MA', { hour: '2-digit', minute: '2-digit' })}</div>
              </div>
              ${productsOnly ? '<div style="border-top: 2px solid #000; margin: 6px 0 0;"></div>' : `<div style="border-top: 2px solid #000; border-bottom: 2px solid #000; padding: 4px 0; margin: 6px 0; font-size: 13px;">
                <div style="display:flex; justify-content:space-between;"><div>عدد الطلبات</div><div>${list.length}</div></div>
                <div style="display:flex; justify-content:space-between;"><div>عدد المنتجات</div><div>${products.length}</div></div>
                ${sellers.length ? `<div>التجار: ${sellers.map(esc).join('، ')}</div>` : ''}
              </div>

              <div style="font-size: 17px; text-align:center; background:#000; color:#fff; padding: 3px 0;">المنتجات مجمّعة</div>`}
              ${productsHtml || '<div style="text-align:center;padding:8px;">لا توجد منتجات</div>'}

              ${productsOnly ? '' : `<div style="border: 2px solid #000; padding: 4px; margin: 8px 0; font-size: 15px;">
                <div style="text-align:center; font-size:16px;">المجموع العام</div>
                ${Array.from(totalsByUnit.entries()).map(([u, q]) => `<div style="display:flex; justify-content:space-between;"><div>${unitLabel(u)}</div><div>${fmt(q)}</div></div>`).join('')}
                <div style="display:flex; justify-content:space-between; border-top:1px solid #000; margin-top:3px; padding-top:3px;"><div>القيمة</div><div>${grandAmount.toFixed(2)} د.م</div></div>
              </div>`}

              ${productsOnly ? '' : `<div style="font-size: 17px; text-align:center; background:#000; color:#fff; padding: 3px 0; margin-top: 10px;">التوصيل حسب الزبون</div>
              ${deliveryHtml}`}

              ${productsOnly ? '' : `<div style="margin-top: 12px; font-size: 13px;">
                <div>المحضّر: ......................</div>
                <div style="margin-top: 8px;">الموزّع: ......................</div>
              </div>`}
            </div>
            <script>
              window.onload = function() { window.print(); setTimeout(() => window.close(), 150); }
            </script>
          </body>
        </html>
      `
      printWindow.document.open()
      printWindow.document.write(html)
      printWindow.document.close()
    } catch (error) {
      console.error('Error printing picking ticket:', error)
      printWindow.close()
      alert('حدث خطأ أثناء تحضير بون التجميع')
    }
  }

  const cancelOrder = async (order: Order) => {
    if (!window.confirm('هل أنت متأكد من إلغاء هذا الطلب؟')) return
    try {
      const previousStatus = order.status
      // Commande livrée : annulation autorisée après confirmation, sans toucher
      // au stock (la vente en caisse l'a déduit ; la facture reste valable tant
      // qu'elle n'est pas annulée depuis la page المبيعات).
      if (previousStatus === 'delivered') {
        const linkedInvoice = await loadLinkedInvoiceForOrder(order)
        const ok = window.confirm(
          (linkedInvoice?.id ? `هذا الطلب مرتبط بفاتورة البيع ${linkedInvoice.invoice_number || ''}.\n` : '') +
          `إلغاء الطلب لن يلغي الفاتورة ولن يرجع المخزون.\n` +
          `لإلغاء البيع واسترجاع المخزون، افتح الفاتورة من صفحة المبيعات.\n\n` +
          `هل تريد إلغاء الطلب؟`
        )
        if (!ok) return
      }
      const { error } = await supabase
        .from('orders')
        .update({ status: 'cancelled' })
        .eq('id', order.id)
      if (error) throw error


      try { sessionStorage.removeItem(ORDERS_CACHE_KEY) } catch {}
      clearSelection()
      fetchOrders(true)
      alert('✅ تم إلغاء الطلب')
    } catch (error: any) {
      console.error('Error cancelling order:', error)
      alert(`حدث خطأ أثناء إلغاء الطلب: ${error?.message || 'خطأ غير معروف'}`)
    }
  }

  const editOrderInPOS = async (order: Order, options?: { autoOpenPayment?: boolean }) => {
    try {
      const items = await loadOrderItemsForAction(order)
      const linkedInvoice = await loadLinkedInvoiceForOrder(order)
      const total = Number(order.final_amount || order.total_amount || 0)
      const discountAmount = Number(order.discount_amount || 0)

      const posData = {
        invoiceId: linkedInvoice?.id || `temp_order_${order.id}`,
        invoice_number: linkedInvoice?.invoice_number || `FAC-${order.order_number}`,
        order_id: order.id,
        order_number: order.order_number,
        returnToOrders: true,
        // Vendeur d'origine de la commande, propagé vers la facture/ventes
        order_employee_id: order.employee_id || order.created_by || null,
        // Ouvre directement la fenêtre de paiement de la caisse (commande livrée)
        autoOpenPayment: !!options?.autoOpenPayment,
        client_id: order.client_id || null,
        client_name: order.client?.company_name_ar || '',
        total_amount: total,
        paid_amount: Number(linkedInvoice?.paid_amount || 0),
        discount_percent: 0,
        discount_amount: discountAmount,
        payment_method: order.payment_method || 'cash',
        created_at: order.order_date || new Date().toISOString(),
        items: items.map((item) => ({
          id: item.id,
          product_id: item.product_id,
          primary_variant_id: (item as any).variant_id || '',
          name_ar: getOrderItemDisplayName(item),
          description: getOrderItemDisplayName(item),
          unit_price: Number(item.unit_price || 0),
          price_a: Number(item.unit_price || 0),
          price_b: Number(item.unit_price || 0),
          price_c: Number(item.unit_price || 0),
          price_d: Number(item.unit_price || 0),
          price_e: Number(item.unit_price || 0),
          quantity: Number(item.quantity || 0),
          stock: 999,
          customPrice: Number(item.unit_price || 0),
          image_url: item.product?.image_url,
          total: Number(item.line_total || 0),
          unit_type: (item as any).unit_type || 'unit'
        }))
      }

      sessionStorage.setItem('posInvoiceData', JSON.stringify(posData))
      navigate('/pos')
    } catch (error) {
      console.error('Error opening order in POS:', error)
      alert('حدث خطأ أثناء فتح الطلب في الكايس')
    }
  }

  const openOrderInvoice = async (order: Order) => {
    try {
      const items = await loadOrderItemsForAction(order)
      const orderWithItems = {
        ...order,
        items,
      }

      sessionStorage.setItem('invoiceOrderData', JSON.stringify(orderWithItems))
      navigate('/invoices/create')
    } catch (error) {
      console.error('Error opening order invoice:', error)
      alert('حدث خطأ أثناء فتح الفاتورة')
    }
  }

  const generateDeliveryNote = () => {
    if (!selectedOrder) return
    
    // Store order data in sessionStorage for the delivery note page
    sessionStorage.setItem('deliveryNoteOrderData', JSON.stringify(selectedOrder))
    
    // Navigate to delivery note page
    navigate('/delivery-notes/create')
  }

  const closeDocumentModal = () => {
    setShowDocumentModal(false)
    setSelectedOrder(null)
    setNewStatus('')
  }

  const filteredOrders = useMemo(() => {
    let filtered = orders

    // Client choisi (fiche client) : seulement ses commandes
    if (selectedClient) {
      filtered = filtered.filter(order => order.client_id === selectedClient.id)
    }

    // Search filter (arabe normalisé : أ/إ/ا, ى/ي, ة/ه...) — numéro, client, téléphone
    const s = normalizeSearch(searchTerm)
    if (s && !selectedClient) {
      filtered = filtered.filter(order =>
        searchMatches(s, order.order_number, order.client?.company_name_ar, order.client?.contact_person_phone, (order as any).phone, order.client?.contact_person_email, (order as any).employee?.name)
      )
    }

    // Status filter
    if (filterStatus !== 'all') {
      filtered = filtered.filter(order => order.status === filterStatus)
    }

    // Payment filter
    if (filterPayment !== 'all') {
      filtered = filtered.filter(order => order.payment_status === filterPayment)
    }

    // Date range filter
    if (dateRange.start) {
      filtered = filtered.filter(order => 
        new Date(order.order_date) >= new Date(dateRange.start)
      )
    }
    if (dateRange.end) {
      filtered = filtered.filter(order => 
        new Date(order.order_date) <= new Date(dateRange.end + 'T23:59:59')
      )
    }

    return filtered
  }, [orders, searchTerm, filterStatus, filterPayment, dateRange, selectedClient])

  // Commandes cochées (pour le résumé de sélection)
  const selectedOrdersData = useMemo(
    () => (selectedOrders.length ? orders.filter(o => selectedOrders.includes(o.id)) : []),
    [orders, selectedOrders]
  )

  // Toutes les commandes du client choisi (sans les autres filtres) pour sa fiche
  const selectedClientOrders = useMemo(
    () => (selectedClient ? orders.filter(o => o.client_id === selectedClient.id) : []),
    [orders, selectedClient]
  )

  // Suggestions de clients pendant la recherche : un clic ouvre sa fiche
  const clientSuggestions = useMemo(() => {
    const s = normalizeSearch(searchTerm)
    if (!s || selectedClient) return []
    return clients
      .filter((c: any) => searchMatches(s, c.company_name_ar, c.contact_person_phone, c.contact_person_name))
      .slice(0, 8)
  }, [clients, searchTerm, selectedClient])

  // « العودة » : fermer la fenêtre ouverte, puis retirer le filtre client,
  // avant de quitter la page
  useBackHandler(!!selectedClient, () => selectClientForOrders(null))
  useBackHandler(showPaymentModal, () => setShowPaymentModal(false), 5)
  useBackHandler(showStatusModal, () => setShowStatusModal(false), 5)

  const selectClientForOrders = (client: SummaryClient | null) => {
    setSelectedClient(client)
    setSearchTerm('')
    setCurrentPage(1)
    clearSelection()
  }

  // « Nouvelle commande » depuis la fiche : ouvre le formulaire avec ce client
  const openCreateOrderForClient = (clientId: string) => {
    setShowCreateModal(true)
    handleClientChange(clientId)
  }

  const totalOrderPages = Math.max(1, Math.ceil(filteredOrders.length / ORDERS_PER_PAGE))
  const safeOrderPage = Math.min(currentPage, totalOrderPages)
  const paginatedOrders = useMemo(() => {
    const start = (safeOrderPage - 1) * ORDERS_PER_PAGE
    return filteredOrders.slice(start, start + ORDERS_PER_PAGE)
  }, [filteredOrders, safeOrderPage, ORDERS_PER_PAGE])

  const stats = useMemo(() => {
    const total = orders.length
    const pending = orders.filter(o => o.status === 'pending').length
    const processing = orders.filter(o => o.status === 'processing').length
    const shipped = orders.filter(o => o.status === 'shipped').length
    const delivered = orders.filter(o => o.status === 'delivered').length
    const cancelled = orders.filter(o => o.status === 'cancelled').length
    const totalRevenue = orders
      .filter(o => o.status === 'delivered')
      .reduce((sum, o) => sum + (o.total_amount || 0), 0)

    return { total, pending, processing, shipped, delivered, cancelled, totalRevenue }
  }, [orders])

  const getStatusIcon = (status: string) => {
    switch (status) {
      case 'pending': return <Clock className="w-4 h-4" />
      case 'confirmed': return <CheckCircle className="w-4 h-4" />
      case 'processing': return <Package className="w-4 h-4" />
      case 'shipped': return <Truck className="w-4 h-4" />
      case 'delivered': return <CheckCircle className="w-4 h-4" />
      case 'cancelled': return <XCircle className="w-4 h-4" />
      default: return null
    }
  }

  const getStatusColor = (status: string) => {
    switch (status) {
      case 'pending': return 'bg-yellow-100 text-yellow-800'
      case 'confirmed': return 'bg-blue-100 text-blue-800'
      case 'processing': return 'bg-purple-100 text-purple-800'
      case 'shipped': return 'bg-indigo-100 text-indigo-800'
      case 'delivered': return 'bg-green-100 text-green-800'
      case 'cancelled': return 'bg-red-100 text-red-800'
      default: return 'bg-gray-100 text-gray-800'
    }
  }

  const getPaymentStatusColor = (status: string) => {
    switch (status) {
      case 'pending': return 'bg-red-100 text-red-800'
      case 'unpaid': return 'bg-red-100 text-red-800'
      case 'partial': return 'bg-orange-100 text-orange-800'
      case 'paid': return 'bg-green-100 text-green-800'
      case 'refunded': return 'bg-gray-100 text-gray-800'
      default: return 'bg-gray-100 text-gray-800'
    }
  }

  return (
    <div className="space-y-4" dir="rtl">

      {/* Stats Cards */}
      <div className="grid grid-cols-2 md:grid-cols-6 gap-2">
        <div className="bg-white p-2 rounded-lg shadow border">
          <div className="flex items-center justify-between">
            <div>
              <p className="text-gray-500 text-xs">إجمالي الطلبات</p>
              <p className="text-lg font-bold">{stats.total}</p>
            </div>
            <Package className="w-5 h-5 text-blue-500" />
          </div>
        </div>
        <div className="bg-white p-2 rounded-lg shadow border">
          <div className="flex items-center justify-between">
            <div>
              <p className="text-gray-500 text-xs">في الانتظار</p>
              <p className="text-lg font-bold text-yellow-600">{stats.pending}</p>
            </div>
            <Clock className="w-5 h-5 text-yellow-500" />
          </div>
        </div>
        <div className="bg-white p-2 rounded-lg shadow border">
          <div className="flex items-center justify-between">
            <div>
              <p className="text-gray-500 text-xs">قيد المعالجة</p>
              <p className="text-lg font-bold text-purple-600">{stats.processing}</p>
            </div>
            <Package className="w-5 h-5 text-purple-500" />
          </div>
        </div>
        <div className="bg-white p-2 rounded-lg shadow border">
          <div className="flex items-center justify-between">
            <div>
              <p className="text-gray-500 text-xs">تم الشحن</p>
              <p className="text-lg font-bold text-indigo-600">{stats.shipped}</p>
            </div>
            <Truck className="w-5 h-5 text-indigo-500" />
          </div>
        </div>
        <div className="bg-white p-2 rounded-lg shadow border">
          <div className="flex items-center justify-between">
            <div>
              <p className="text-gray-500 text-xs">تم التسليم</p>
              <p className="text-lg font-bold text-green-600">{stats.delivered}</p>
            </div>
            <CheckCircle className="w-5 h-5 text-green-500" />
          </div>
        </div>
        <div className="bg-white p-2 rounded-lg shadow border">
          <div className="flex items-center justify-between">
            <div>
              <p className="text-gray-500 text-xs">إجمالي الإيرادات</p>
              <p className="text-lg font-bold">{stats.totalRevenue.toFixed(2)} MAD</p>
            </div>
            <Package className="w-5 h-5 text-emerald-500" />
          </div>
        </div>
      </div>

      {/* Recherche FIXE en haut (ne passe plus sous l'en-tête en défilant) :
          client (nom / téléphone) ou numéro de commande */}
      <div className="sticky top-0 z-20 bg-white rounded-lg shadow-md p-3 space-y-2">
        <div className="flex flex-wrap items-center gap-2">
          {!selectedClient ? (
            <div className="relative flex-1 min-w-[220px]">
              <Search className="absolute right-3 top-2.5 w-4 h-4 text-gray-400" />
              <input
                type="search"
                placeholder="ابحث عن عميل (الاسم أو الهاتف) أو رقم طلب..."
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                className="w-full pr-9 pl-8 py-2 text-sm border rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500"
              />
              {searchTerm && (
                <button
                  type="button"
                  onClick={() => setSearchTerm('')}
                  className="absolute left-2 top-2 text-gray-400 hover:text-gray-600"
                  aria-label="مسح البحث"
                >
                  <X className="w-4 h-4" />
                </button>
              )}
            </div>
          ) : (
            <div className="flex-1 min-w-[220px] flex items-center gap-2 bg-blue-50 border border-blue-200 rounded-lg px-3 py-2">
              <User className="w-4 h-4 text-blue-600 flex-shrink-0" />
              <span className="flex-1 min-w-0 text-sm font-bold text-gray-800 truncate">
                طلبات {selectedClient.company_name_ar} ({selectedClientOrders.length})
              </span>
              <button
                type="button"
                onClick={() => selectClientForOrders(null)}
                className="text-gray-400 hover:text-gray-600"
                aria-label="إلغاء اختيار العميل"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          )}
          <button
            onClick={() => setShowCreateModal(true)}
            className="bg-green-600 text-white px-3 py-2 rounded-lg text-xs font-bold flex items-center gap-1 hover:bg-green-700"
          >
            <Plus className="w-3.5 h-3.5" />
            طلب جديد
          </button>
          <button
            onClick={() => setShowDraftsModal(true)}
            className="bg-orange-600 text-white px-3 py-2 rounded-lg text-xs font-bold flex items-center gap-1 hover:bg-orange-700"
          >
            <Save className="w-3.5 h-3.5" />
            المسودات ({drafts.length})
          </button>
        </div>

        {/* Suggestions de clients : un clic ouvre sa fiche */}
        {clientSuggestions.length > 0 && (
          <div className="border rounded-lg divide-y max-h-64 overflow-y-auto">
            {clientSuggestions.map((c: any) => {
              const count = orders.filter(o => o.client_id === c.id).length
              return (
                <button
                  key={c.id}
                  onClick={() => selectClientForOrders(c)}
                  className="w-full flex items-center gap-2 px-3 py-2 text-right hover:bg-blue-50"
                >
                  <User className="w-4 h-4 text-blue-500 flex-shrink-0" />
                  <span className="flex-1 min-w-0">
                    <span className="block text-sm font-semibold text-gray-800 truncate">{c.company_name_ar}</span>
                    {c.contact_person_phone && (
                      <span className="block text-xs text-gray-500">{c.contact_person_phone}</span>
                    )}
                  </span>
                  <span className="text-xs text-gray-500 whitespace-nowrap">{count} طلب</span>
                </button>
              )
            })}
          </div>
        )}
      </div>

      {/* Fiche du client choisi : commandes, facturé, payé, reste à payer... */}
      {selectedClient && (
        <ClientSummaryCard
          client={selectedClient}
          orders={selectedClientOrders}
          onClear={() => selectClientForOrders(null)}
          onNewOrder={() => openCreateOrderForClient(selectedClient.id)}
          onPayment={() => navigate(`/client-tracking/${selectedClient.id}`)}
          paymentLabel="الحساب والدفعات"
        />
      )}

      {/* Filters */}
      <div className="bg-white rounded-lg shadow p-3">
        <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
          <select
            value={filterStatus}
            onChange={(e) => setFilterStatus(e.target.value)}
            className="px-3 py-2 text-sm border rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500"
          >
            <option value="all">جميع الحالات</option>
            <option value="pending">في الانتظار</option>
            <option value="confirmed">مؤكد</option>
            <option value="processing">قيد المعالجة</option>
            <option value="shipped">تم الشحن</option>
            <option value="delivered">تم التسليم</option>
            <option value="cancelled">ملغي</option>
          </select>
          <select
            value={filterPayment}
            onChange={(e) => setFilterPayment(e.target.value)}
            className="px-3 py-2 text-sm border rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500"
          >
            <option value="all">جميع المدفوعات</option>
            <option value="unpaid">لم يدفع</option>
            <option value="partial">مدفوع جزئيا</option>
            <option value="paid">مدفوع بالكامل</option>
            <option value="refunded">مسترد</option>
          </select>
          <input
            type="date"
            value={dateRange.start}
            onChange={(e) => setDateRange({...dateRange, start: e.target.value})}
            className="px-3 py-2 text-sm border rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500"
          />
          <input
            type="date"
            value={dateRange.end}
            onChange={(e) => setDateRange({...dateRange, end: e.target.value})}
            className="px-3 py-2 text-sm border rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500"
          />
        </div>
      </div>

      {/* Bulk Actions Bar */}
      {showBulkActions && (
        <div className="bg-blue-50 border border-blue-200 rounded-lg p-4">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-4">
              <span className="text-blue-800 font-medium">
                {selectedOrders.length} طلب(ات) محددة
              </span>
            </div>
            <div className="flex gap-2 flex-wrap">
              {getBulkActionButtons()}
            </div>
          </div>
        </div>
      )}

      {/* Résumé des commandes cochées : CA, encaissé / reste, bénéfice estimé,
          clients, vendeurs, produits, statuts... */}
      {selectedOrders.length > 0 && (
        <OrdersSelectionSummary orders={selectedOrdersData} />
      )}

      {/* Orders Table */}
      <div className="bg-white rounded-xl shadow-md overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full min-w-[1000px]">
            <thead className="bg-gray-50 border-b">
              <tr>
                <th className="px-2 py-2 text-right text-xs font-medium text-gray-500 uppercase w-10">
                  <input
                    type="checkbox"
                    checked={selectedOrders.length === filteredOrders.length && filteredOrders.length > 0}
                    onChange={handleSelectAllOrders}
                    className="rounded border-gray-300 text-blue-600 focus:ring-blue-500"
                  />
                </th>
                <th className="px-2 py-2 text-right text-xs font-medium text-gray-500 uppercase w-20">رقم الطلب</th>
                <th className="px-2 py-2 text-right text-xs font-medium text-gray-500 uppercase w-32">العميل</th>
                <th className="px-2 py-2 text-right text-xs font-medium text-gray-500 uppercase w-24">التاريخ</th>
                <th className="px-2 py-2 text-right text-xs font-medium text-gray-500 uppercase w-20">البائع</th>
                <th className="px-2 py-2 text-right text-xs font-medium text-gray-500 uppercase w-20">المخزن</th>
                <th className="px-2 py-2 text-right text-xs font-medium text-gray-500 uppercase w-16">الكمية</th>
                <th className="px-2 py-2 text-right text-xs font-medium text-gray-500 uppercase w-20">المبلغ</th>
                <th className="px-2 py-2 text-right text-xs font-medium text-gray-500 uppercase w-20">حالة الطلب</th>
                <th className="px-2 py-2 text-right text-xs font-medium text-gray-500 uppercase w-20">حالة الدفع</th>
                <th className="px-2 py-2 text-right text-xs font-medium text-gray-500 uppercase w-20">نوع الأداء</th>
              </tr>
            </thead>
            <tbody className="divide-y">
              {loading ? (
                <tr>
                  <td colSpan={10} className="px-4 py-8 text-center">
                    <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-blue-600 mx-auto"></div>
                  </td>
                </tr>
              ) : filteredOrders.length === 0 ? (
                <tr>
                  <td colSpan={10} className="px-4 py-8 text-center text-gray-500">
                    لا توجد طلبات
                  </td>
                </tr>
              ) : (
                paginatedOrders.map((order) => (
                  <tr
                    key={order.id}
                    onClick={(e) => {
                      // Clic sur la ligne = consulter la commande (pas sur la case / les boutons)
                      if ((e.target as HTMLElement).closest('button, a, input, select, label')) return
                      setPanelOrderId(order.id)
                    }}
                    className={`hover:bg-gray-50 cursor-pointer ${panelOrderId === order.id ? 'bg-blue-50' : ''}`}
                  >
                    <td className="px-2 py-2">
                      <input
                        type="checkbox"
                        checked={selectedOrders.includes(order.id)}
                        onChange={() => handleSelectOrder(order.id)}
                        className="rounded border-gray-300 text-blue-600 focus:ring-blue-500"
                      />
                    </td>
                    <td className="px-2 py-2">
                      <p className="text-sm font-medium">#{order.order_number}</p>
                    </td>
                    <td className="px-2 py-2">
                      <div>
                        <p className="text-sm font-medium truncate">{order.client?.company_name_ar}</p>
                        <p className="text-xs text-gray-500 truncate">{order.client?.contact_person_email}</p>
                      </div>
                    </td>
                    <td className="px-2 py-2">
                      <p className="text-sm">{new Date(order.order_date).toLocaleDateString('ar-MA')}</p>
                    </td>
                    <td className="px-2 py-2">
                      <div>
                        <p className="text-sm font-medium">{order.employee?.name || 'admin'}</p>
                      </div>
                    </td>
                    <td className="px-2 py-2">
                      <div>
                        <p className="text-sm">{order.warehouse?.name || '—'}</p>
                      </div>
                    </td>
                    <td className="px-2 py-2">
                      <p className="text-sm font-bold text-blue-600">{getOrderTotalQuantity(order)}</p>
                    </td>
                    <td className="px-2 py-2">
                      <p className="text-sm font-medium">{(order.total_amount || 0).toFixed(2)} MAD</p>
                    </td>
                    <td className="px-2 py-2">
                      <span className={`px-1.5 py-0.5 text-xs rounded-full flex items-center gap-1 w-fit ${getStatusColor(order.status)}`}>
                        {getStatusIcon(order.status)}
                        {order.status === 'pending' ? 'في الانتظار' :
                         order.status === 'confirmed' ? 'مؤكد' :
                         order.status === 'processing' ? 'قيد المعالجة' :
                         order.status === 'shipped' ? 'تم الشحن' :
                         order.status === 'delivered' ? 'تم التسليم' :
                         order.status === 'cancelled' ? 'ملغي' : order.status}
                      </span>
                    </td>
                    <td className="px-2 py-2">
                      <span className={`px-1.5 py-0.5 text-xs rounded-full ${getPaymentStatusColor(order.payment_status)}`}>
                        {order.payment_status === 'unpaid' ? 'لم يدفع' :
                         order.payment_status === 'partial' ? 'مدفوع جزئيا' :
                         order.payment_status === 'paid' ? 'مدفوع' :
                         order.payment_status === 'refunded' ? 'مسترد' : order.payment_status}
                      </span>
                    </td>
                    <td className="px-2 py-2">
                      <span className="px-1.5 py-0.5 text-xs rounded-full bg-gray-100 text-gray-800">
                        {order.payment_method === 'cash' ? 'نقدي' :
                         order.payment_method === 'check' ? 'شيك' :
                         order.payment_method === 'card' ? 'بطاقة' :
                         order.payment_method === 'bank_transfer' ? 'تحويل بنكي' :
                         order.payment_method === 'mobile_payment' ? 'دفع محمول' :
                         order.payment_method === 'credit' ? 'دين' :
                         order.payment_method || '—'}
                      </span>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
        {filteredOrders.length > ORDERS_PER_PAGE && (
          <div className="flex items-center justify-between px-4 py-3 bg-gray-50 border-t">
            <div className="text-sm text-gray-600">
              عرض {((safeOrderPage - 1) * ORDERS_PER_PAGE) + 1} - {Math.min(safeOrderPage * ORDERS_PER_PAGE, filteredOrders.length)} من {filteredOrders.length} طلب
            </div>
            <div className="flex items-center gap-1">
              <button
                onClick={() => setCurrentPage(1)}
                disabled={safeOrderPage <= 1}
                className="px-2 py-1 rounded text-xs font-bold bg-gray-200 hover:bg-gray-300 disabled:opacity-40 disabled:cursor-not-allowed"
              >
                الأولى
              </button>
              <button
                onClick={() => setCurrentPage((p) => Math.max(1, p - 1))}
                disabled={safeOrderPage <= 1}
                className="px-2 py-1 rounded text-xs font-bold bg-gray-200 hover:bg-gray-300 disabled:opacity-40 disabled:cursor-not-allowed"
              >
                السابق
              </button>
              <span className="px-2 text-xs text-gray-600">
                {safeOrderPage} / {totalOrderPages}
              </span>
              <button
                onClick={() => setCurrentPage((p) => Math.min(totalOrderPages, p + 1))}
                disabled={safeOrderPage >= totalOrderPages}
                className="px-2 py-1 rounded text-xs font-bold bg-gray-200 hover:bg-gray-300 disabled:opacity-40 disabled:cursor-not-allowed"
              >
                التالي
              </button>
              <button
                onClick={() => setCurrentPage(totalOrderPages)}
                disabled={safeOrderPage >= totalOrderPages}
                className="px-2 py-1 rounded text-xs font-bold bg-gray-200 hover:bg-gray-300 disabled:opacity-40 disabled:cursor-not-allowed"
              >
                الأخيرة
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Order Details Modal */}
      {showDetailsModal && selectedOrder && (
        <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50">
          <div className="bg-white rounded-lg p-6 w-full max-w-3xl max-h-[90vh] overflow-y-auto">
            <h2 className="text-xl font-bold mb-4">تفاصيل الطلب #{selectedOrder.order_number}</h2>
            
            <div className="grid grid-cols-2 gap-4 mb-6">
              <div>
                <h3 className="font-semibold mb-2">معلومات العميل</h3>
                <p><span className="text-gray-500">الاسم:</span> {selectedOrder.client?.company_name_ar}</p>
                <p><span className="text-gray-500">البريد:</span> {selectedOrder.client?.contact_person_email}</p>
                <p><span className="text-gray-500">الهاتف:</span> {selectedOrder.client?.contact_person_phone}</p>
              </div>
              <div>
                <h3 className="font-semibold mb-2">معلومات الطلب</h3>
                <p><span className="text-gray-500">التاريخ:</span> {new Date(selectedOrder.order_date).toLocaleString('ar-MA')}</p>
                <p><span className="text-gray-500">الحالة:</span> 
                  <span className={`mr-2 px-2 py-1 text-xs rounded-full ${getStatusColor(selectedOrder.status)}`}>
                    {selectedOrder.status}
                  </span>
                </p>
                <p><span className="text-gray-500">الدفع:</span> 
                  <span className={`mr-2 px-2 py-1 text-xs rounded-full ${getPaymentStatusColor(selectedOrder.payment_status)}`}>
                    {selectedOrder.payment_status}
                  </span>
                </p>
              </div>
            </div>

            <div className="mb-6">
              <h3 className="font-semibold mb-2">عنوان التسليم</h3>
              <p>{selectedOrder.shipping_address?.street}</p>
              <p>{selectedOrder.shipping_address?.city}, {selectedOrder.shipping_address?.postal_code}</p>
              <p>{selectedOrder.shipping_address?.country}</p>
            </div>

            <div className="mb-6">
              <h3 className="font-semibold mb-2">تفاصيل المنتجات</h3>
              <div className="border rounded-lg overflow-hidden">
                <table className="w-full">
                  <thead className="bg-gray-50">
                    <tr>
                      <th className="px-4 py-2 text-right">الوصف</th>
                      <th className="px-4 py-2 text-right">الكمية</th>
                      <th className="px-4 py-2 text-right">السعر (MAD)</th>
                      <th className="px-4 py-2 text-right">الإجمالي (MAD)</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y">
                    {selectedOrder.items?.map((item) => (
                      <tr key={item.id}>
                        <td className="px-4 py-2">
                          <div>
                            <p className="font-medium">
                              {item.product_name_ar || item.product?.name_ar || 'Produit sans nom'}
                            </p>
                            <p className="text-sm text-gray-500">
                              {item.product_sku || item.product?.sku}
                              {item.variant_name && (
                                <span className="ml-2 text-blue-600">
                                  {item.variant_name}
                                </span>
                              )}
                            </p>
                            {item.product?.description && (
                              <p className="text-xs text-gray-400 mt-1 max-w-xs">
                                {item.product.description}
                              </p>
                            )}
                          </div>
                        </td>
                        <td className="px-4 py-2 text-center">{item.quantity}</td>
                        <td className="px-4 py-2 text-right">{(item.unit_price || 0).toFixed(2)}</td>
                        <td className="px-4 py-2 text-right font-medium">
                          {(item.line_total || 0).toFixed(2)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>

            <div className="flex justify-between items-center pt-4 border-t">
              <div>
                <p className="text-gray-500">المجموع الفرعي: {(selectedOrder.total_amount || 0).toFixed(2)} MAD</p>
                {(selectedOrder.discount_amount || 0) > 0 && (
                  <p className="text-gray-500">الخصم: -{(selectedOrder.discount_amount || 0).toFixed(2)} MAD</p>
                )}
                <p className="text-xl font-bold">الإجمالي: {(selectedOrder.total_amount || 0).toFixed(2)} MAD</p>
              </div>
              <button
                onClick={() => {
                  setShowDetailsModal(false)
                  setSelectedOrder(null)
                }}
                className="px-4 py-2 border rounded-lg hover:bg-gray-50"
              >
                إغلاق
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Payment Modal */}
      {showPaymentModal && selectedOrder && (
        <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50 p-4">
          <div className="bg-white rounded-lg p-6 w-full max-w-lg max-h-[90vh] overflow-y-auto">
            <h2 className="text-xl font-bold mb-4">إضافة دفعة للطلب #{selectedOrder.order_number}</h2>
            <form onSubmit={(e) => { e.preventDefault(); addPayment(); }} className="space-y-4">
              <div>
                <label className="block text-sm font-medium mb-1">المبلغ (MAD)</label>
                <button
                  type="button"
                  onClick={() =>
                    inputPad.open({
                      title: 'المبلغ (MAD)',
                      mode: 'decimal',
                      dir: 'ltr',
                      initialValue: paymentData.amount || '0',
                      min: 0,
                      max: remainingAmount,
                      onConfirm: (v) => {
                        const value = parseFloat(v) || 0
                        if (value <= remainingAmount + 0.01) {
                          setPaymentData({...paymentData, amount: v})
                        } else {
                          // Avant : montant refusé SANS message, le champ restait à 0
                          alert(`المبلغ يتجاوز المبلغ المتبقي (${remainingAmount.toFixed(2)} MAD)`)
                        }
                      },
                    })
                  }
                  className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 outline-none text-left"
                >
                  {paymentData.amount || '0'}
                </button>
                <p className="text-xs text-gray-500 mt-1">
                  المبلغ الإجمالي: {(selectedOrder?.final_amount || selectedOrder?.total_amount || 0).toFixed(2)} MAD
                </p>
                <p className="text-xs text-orange-600 mt-1">
                  المبلغ المدفوع سابقاً: {((selectedOrder?.final_amount || selectedOrder?.total_amount || 0) - remainingAmount).toFixed(2)} MAD
                </p>
                <p className="text-xs text-green-600 mt-1 font-medium">
                  المتبقي: {remainingAmount.toFixed(2)} MAD
                </p>
                <p className="text-xs text-blue-600 mt-1">
                  الحد الأقصى: {remainingAmount.toFixed(2)} MAD
                </p>
              </div>
              
              <div>
                <label className="block text-sm font-medium mb-1">طريقة الدفع</label>
                <select
                  value={paymentData.payment_method}
                  onChange={(e) => setPaymentData({...paymentData, payment_method: e.target.value})}
                  className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 outline-none"
                >
                  <option value="cash">نقدي (Cash)</option>
                  <option value="check">شيك (Cheque)</option>
                  <option value="card">بطاقة (Card)</option>
                  <option value="bank_transfer">تحويل بنكي (Bank Transfer)</option>
                  <option value="mobile_payment">دفع محمول (Mobile Payment)</option>
                </select>
              </div>

              <div>
                <label className="block text-sm font-medium mb-1">تاريخ الدفع</label>
                <input
                  type="date"
                  value={paymentData.payment_date}
                  onChange={(e) => setPaymentData({...paymentData, payment_date: e.target.value})}
                  className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 outline-none"
                  required
                />
              </div>

              {paymentData.payment_method === 'check' && (
                <>
                  <div>
                    <label className="block text-sm font-medium mb-1">اسم البنك</label>
                    <select
                      value={chequeData.bank_name}
                      onChange={(e) => setChequeData({...chequeData, bank_name: e.target.value})}
                      className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 outline-none"
                      required
                    >
                      <option value="">اختر البنك</option>
                      <option value="Attijariwafa Bank">Attijariwafa Bank</option>
                      <option value="Banque Populaire">Banque Populaire</option>
                      <option value="BMCE">BMCE</option>
                      <option value="CIH">CIH</option>
                      <option value="Crédit Agricole">Crédit Agricole</option>
                      <option value="Crédit du Maroc">Crédit du Maroc</option>
                      <option value="Société Générale">Société Générale</option>
                      <option value="BMCI">BMCI</option>
                      <option value="Al Barid Bank">Al Barid Bank</option>
                      <option value="AwBank">AwBank</option>
                      <option value="Bank of Africa">Bank of Africa</option>
                    </select>
                  </div>

                  <div>
                    <label className="block text-sm font-medium mb-1">رقم الشيك</label>
                    <input
                      type="text"
                      value={chequeData.cheque_number}
                      onChange={(e) => setChequeData({...chequeData, cheque_number: e.target.value})}
                      className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 outline-none"
                      placeholder="أدخل رقم الشيك"
                      required
                    />
                  </div>

                  <div>
                    <label className="block text-sm font-medium mb-1">تاريخ الاستحقاق</label>
                    <input
                      type="date"
                      value={chequeData.deposit_date}
                      onChange={(e) => setChequeData({...chequeData, deposit_date: e.target.value})}
                      className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 outline-none"
                      required
                    />
                  </div>
                </>
              )}

              <div className="flex gap-3 pt-4">
                <button
                  type="button"
                  onClick={() => {
                    setShowPaymentModal(false)
                    setPaymentData({
                      amount: '',
                      payment_method: 'cash',
                      payment_date: new Date().toISOString().split('T')[0]
                    })
                    setChequeData({
                      bank_name: '',
                      cheque_number: '',
                      deposit_date: ''
                    })
                  }}
                  className="flex-1 px-4 py-2 border border-gray-300 text-gray-700 rounded-lg hover:bg-gray-50"
                >
                  إلغاء
                </button>
                <SubmitButton
                  type="submit"
                  loading={saving}
                  className="flex-1 px-4 py-2 bg-green-600 text-white rounded-lg hover:bg-green-700"
                >
                  تسجيل الدفعة
                </SubmitButton>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Update Status Modal */}
      {showStatusModal && selectedOrder && (
        <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50">
          <div className="bg-white rounded-lg p-6 w-full max-w-md">
            <h2 className="text-xl font-bold mb-4">تحديث حالة الطلب</h2>
            <form onSubmit={(e) => { e.preventDefault(); updateOrderStatus(); }} className="space-y-4">
              <div>
                <label className="block text-sm font-medium mb-1">الحالة الجديدة</label>
                <select
                  value={newStatus}
                  onChange={(e) => setNewStatus(e.target.value)}
                  className="w-full px-3 py-2 border rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500"
                >
                  <option value="pending">في الانتظار</option>
                  <option value="confirmed">مؤكد</option>
                  <option value="processing">قيد المعالجة</option>
                  <option value="shipped">تم الشحن</option>
                  <option value="delivered">تم التسليم</option>
                  <option value="cancelled">ملغي</option>
                </select>
                {newStatus === 'delivered' && selectedOrder.status !== 'delivered' && (
                  <p className="mt-2 text-xs text-gray-600 bg-yellow-50 border border-yellow-200 rounded p-2">
                    سيتم فتح الكايس لإتمام البيع (الفاتورة + خصم المخزون). يمكنك اختيار الدفع نقدا أو بالكريدي.
                    إذا أغلقت الكايس بدون تأكيد البيع، يبقى الطلب بحالته الحالية.
                  </p>
                )}
                {selectedOrder.status === 'delivered' && (
                  <p className="mt-2 text-xs text-gray-600 bg-blue-50 border border-blue-200 rounded p-2">
                    يمكنك تغيير حالة هذا الطلب. تغيير الحالة لا يلغي فاتورة البيع ولا يغير المخزون.
                  </p>
                )}
              </div>

              {/* Statut de paiement manuel */}
              <div className="border-t pt-4">
                <label className="block text-sm font-medium mb-1">حالة الدفع</label>
                <div className="flex gap-2">
                  <select
                    value={manualPayStatus}
                    onChange={(e) => setManualPayStatus(e.target.value as any)}
                    className="flex-1 px-3 py-2 border rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500"
                  >
                    <option value="unpaid">غير مدفوع (دين)</option>
                    <option value="partial">مدفوع جزئيا</option>
                    <option value="paid">مدفوع</option>
                  </select>
                  <button
                    type="button"
                    onClick={saveManualPaymentStatus}
                    disabled={saving}
                    className="bg-purple-600 text-white px-3 py-2 rounded-lg hover:bg-purple-700 text-sm whitespace-nowrap"
                  >
                    حفظ حالة الدفع
                  </button>
                </div>
                <p className="mt-1 text-xs text-gray-500">
                  الحالة الحالية: {(selectedOrder as any).payment_status === 'paid' ? 'مدفوع' : (selectedOrder as any).payment_status === 'partial' ? 'جزئي' : 'غير مدفوع'}.
                  « غير مدفوع » يلغي الدفعات المسجلة ويرجع المبلغ دينا.
                </p>
              </div>
              <div className="flex gap-4 justify-end">
                <button
                  type="button"
                  onClick={() => {
                    setShowStatusModal(false)
                    setSelectedOrder(null)
                    setNewStatus('')
                  }}
                  className="px-4 py-2 text-gray-600 hover:text-gray-800"
                >
                  إلغاء
                </button>
                <SubmitButton
                  type="submit"
                  loading={saving}
                  className="bg-blue-600 text-white px-4 py-2 rounded-lg hover:bg-blue-700"
                >
                  تحديث
                </SubmitButton>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Create Order Modal */}
      {showCreateModal && (
        <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50 p-4">
          <div className="bg-white rounded-xl shadow-2xl p-4 max-w-7xl w-full h-[100vh] flex flex-col">
            <div className="flex items-center justify-between mb-4">
              <h2 className="text-xl font-bold text-gray-800">إنشاء طلب جديد</h2>
              <button
                type="button"
                onClick={() => {
                  setShowCreateModal(false)
                  setShowAutoFillNotification(false)
                }}
                className="p-2 text-gray-400 hover:text-gray-600 rounded-lg hover:bg-gray-100 transition"
              >
                <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                </svg>
              </button>
            </div>

            {/* Auto-fill notification */}
            {showAutoFillNotification && (
              <div className="mb-4 p-3 bg-green-100 border border-green-400 text-green-700 rounded-lg flex items-center gap-2 animate-pulse">
                <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 12l2 2 4-4m6 2a9 9 0 11-18 0 9 9 0 0118 0z" />
                </svg>
                <span className="text-sm font-medium">تم ملء معلومات الهاتف والعنوان تلقائياً من بيانات العميل</span>
              </div>
            )}

            {/* Compact top bar with client info only */}
            <div className="bg-gray-50 rounded-lg p-3 border border-gray-200 mb-4">
              <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
                <div>
                  <label className="block text-xs font-medium text-gray-600 mb-1">العميل</label>
                  <input
                    type="search"
                    value={createClientSearch}
                    onChange={(e) => {
                      const q = e.target.value
                      setCreateClientSearch(q)
                      // Un seul client correspond : il est choisi directement
                      const found = clients.filter((c: any) => recordMatches(c, q))
                      if (q.trim() && found.length === 1 && found[0].id !== orderData.client_id) handleClientChange(found[0].id)
                    }}
                    placeholder="🔍 ابحث عن عميل..."
                    className="w-full mb-1 px-2 py-1 text-sm border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 outline-none"
                  />
                  <div className="flex gap-2">
                    <select
                      value={orderData.client_id}
                      onChange={(e) => handleClientChange(e.target.value)}
                      className="flex-1 px-2 py-1 text-sm border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 outline-none"
                      required
                    >
                      <option value="">
                        {createClientSearch.trim()
                          ? `اختر عميل... (${clients.filter((c: any) => recordMatches(c, createClientSearch)).length} نتيجة)`
                          : 'اختر عميل...'}
                      </option>
                      {clients
                        .filter((c: any) => c.id === orderData.client_id || recordMatches(c, createClientSearch))
                        .map((client) => (
                        <option key={client.id} value={client.id}>
                          {client.company_name_ar} {client.subscription_tier && `(${getCategoryLabelArabic(client.subscription_tier)})`}
                        </option>
                      ))}
                    </select>
                    <button
                      type="button"
                      onClick={() => setShowCreateClientModal(true)}
                      className="bg-green-600 text-white px-2 py-1 rounded-lg hover:bg-green-700 transition text-sm"
                    >
                      +
                    </button>
                  </div>
                </div>
                <div>
                  <label className="block text-xs font-medium text-gray-600 mb-1">المخزن</label>
                  <select
                    value={orderData.warehouse_id}
                    onChange={(e) => setOrderData({ ...orderData, warehouse_id: e.target.value })}
                    className="w-full px-2 py-1 text-sm border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 outline-none"
                  >
                    {warehouses.length === 0 ? (
                      <option value="">لا توجد مخازن</option>
                    ) : (
                      warehouses.map((warehouse) => (
                        <option key={warehouse.id} value={warehouse.id}>
                          {warehouse.name}
                        </option>
                      ))
                    )}
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-medium text-gray-600 mb-1">التاريخ</label>
                  <input
                    type="date"
                    value={orderData.order_date}
                    onChange={(e) => setOrderData({ ...orderData, order_date: e.target.value })}
                    className="w-full px-2 py-1 text-sm border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 outline-none"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-gray-600 mb-1">كوبون الخصم</label>
                  <select
                    value={orderData.coupon_id}
                    onChange={(e) => setOrderData({ ...orderData, coupon_id: e.target.value })}
                    className="w-full px-2 py-1 text-sm border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 outline-none"
                  >
                    <option value="">بدون كوبون</option>
                    {coupons.map((coupon) => (
                      <option key={coupon.id} value={coupon.id}>
                        {coupon.code} - {coupon.discount_type === 'percentage' ? `${coupon.discount_value}%` : `${coupon.discount_value} MAD`}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-medium text-gray-600 mb-1">ضريبة القيمة المضافة (TVA)</label>
                  <select
                    value={orderData.tva_rate}
                    onChange={(e) => setOrderData({ ...orderData, tva_rate: parseFloat(e.target.value) })}
                    className="w-full px-2 py-1 text-sm border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 outline-none"
                  >
                    <option value="0">بدون TVA</option>
                    <option value="7">7%</option>
                    <option value="10">10%</option>
                    <option value="20">20%</option>
                  </select>
                </div>
              </div>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 flex-1 min-h-0">
              {/* Categories - Moved to top */}
              <div className="lg:col-span-12">
                <div className="bg-white border border-gray-200 rounded-lg p-3">
                  <h3 className="font-bold text-gray-800 mb-2 text-sm">العائلات</h3>
                  <div className="max-h-24 overflow-y-auto">
                    <div className="flex flex-wrap gap-2">
                      <button
                        type="button"
                        onClick={() => setSelectedCategoryId('')}
                        className={`px-2.5 py-1 rounded border text-xs whitespace-nowrap transition ${
                          !selectedCategoryId
                            ? 'bg-blue-600 text-white border-blue-600'
                            : 'bg-white text-gray-700 border-gray-200 hover:bg-gray-50'
                        }`}
                      >
                        كل العائلات
                      </button>
                      {categories.map((cat) => (
                        <button
                          key={cat.id}
                          type="button"
                          onClick={() => setSelectedCategoryId(cat.id)}
                          title={cat.name_ar}
                          className={`px-2.5 py-1 rounded border text-xs whitespace-nowrap transition max-w-[140px] truncate ${
                            selectedCategoryId === cat.id
                              ? 'bg-blue-600 text-white border-blue-600'
                              : 'bg-white text-gray-700 border-gray-200 hover:bg-gray-50'
                          }`}
                        >
                          {cat.name_ar}
                        </button>
                      ))}
                    </div>
                  </div>
                </div>
              </div>

              {/* Products */}
              <div className="lg:col-span-7">
                <div className="bg-white border border-gray-200 rounded-lg p-3 h-full flex flex-col">
                  <div className="flex items-center justify-between mb-2">
                    <h3 className="font-bold text-gray-800 text-sm">منتجات العائلة المختارة</h3>
                    <div className="relative flex-1 max-w-xs mr-2">
                      <Search className="absolute right-2 top-1/2 transform -translate-y-1/2 text-gray-400" size={12} />
                      <input
                        type="text"
                        placeholder="ابحث عن منتج..."
                        value={productSearchTerm}
                        onChange={(e) => setProductSearchTerm(e.target.value)}
                        className="w-full pr-8 pl-2 py-1 text-xs border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 outline-none"
                      />
                    </div>
                  </div>

                  <div className="flex-1 overflow-y-auto">
                    <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-2">
                      {filteredProducts.map((product) => {
                        const variants = (variantsByProductId[product.id] || []).slice().sort((a, b) => Number(b.is_default) - Number(a.is_default))
                        const hasVariants = variants.length > 0
                        const availableProduct = getStockQuantity(product.id, orderData.warehouse_id)
                        const priceLabel = getProductPriceForClient(product)

                        return (
                          <div 
                            key={product.id} 
                            className="border border-gray-200 rounded-lg p-2 hover:shadow-md transition bg-white cursor-pointer hover:bg-gray-50"
                            onClick={() => {
                              if (!hasVariants) {
                                addOrderItem(product.id, 1)
                              } else {
                                // NOTE: addOrderItem ne gère pas (encore) les variantes ;
                                // on ajoute le produit de base (comportement runtime inchangé).
                                const defaultVariant = variants.find(v => v.is_default) || variants[0]
                                if (defaultVariant) {
                                  addOrderItem(product.id, 1)
                                }
                              }
                            }}
                          >
                            <div className="flex flex-col items-center text-center">
                              {product.image_url ? (
                                <img
                                  src={product.image_url}
                                  alt={product.name_ar}
                                  className="w-8 h-8 object-cover rounded mb-1"
                                />
                              ) : (
                                <div className="w-8 h-8 rounded bg-gray-100 flex items-center justify-center mb-1">
                                  <Package size={12} className="text-gray-400" />
                                </div>
                              )}
                              <p className="font-semibold text-gray-800 text-xs truncate w-full leading-tight">{product.name_ar}</p>
                              <p className="text-xs text-gray-500 truncate w-full">{product.sku}</p>
                              <p className="text-xs text-gray-500">المتوفر: {availableProduct}</p>
                              
                              {!hasVariants ? (
                                <div className="mt-1">
                                  <p className="text-xs text-gray-700 font-bold">
                                    {priceLabel} MAD
                                  </p>
                                </div>
                              ) : (
                                <div className="mt-1">
                                  {variants.slice(0, 1).map((v) => {
                                    const vPrice = getVariantPriceForClient(v)
                                    const vStock = getVariantStock(product.id, v.id)
                                    return (
                                      <div key={v.id} className="text-xs">
                                        <p className="font-bold text-gray-800">{vPrice} MAD</p>
                                        <p className="text-xs text-gray-500">{v.variant_name}</p>
                                        <p className="text-xs text-gray-500">Stock: {vStock}</p>
                                      </div>
                                    )
                                  })}
                                  {variants.length > 1 && (
                                    <p className="text-xs text-blue-600">+{variants.length - 1} أخرى</p>
                                  )}
                                </div>
                              )}
                            </div>
                          </div>
                        )
                      })}
                    </div>
                  </div>
                </div>
              </div>

              <div className="lg:col-span-5">
                <div className="bg-white border border-gray-200 rounded-lg p-3 h-full flex flex-col">
                  <div className="flex items-center justify-between mb-2">
                    <h3 className="font-bold text-gray-800 text-sm">الفاتورة / السلة</h3>
                    <div className="bg-blue-50 border border-blue-200 rounded-lg px-2 py-1 font-bold text-blue-800 text-sm">
                      {calculateOrderTotal().toFixed(2)} MAD
                    </div>
                  </div>

                  {/* TVA Summary */}
                  {orderData.tva_rate > 0 && (
                    <div className="mb-3 p-2 bg-gray-50 rounded-lg border border-gray-200">
                      <div className="text-xs space-y-1">
                        <div className="flex justify-between">
                          <span className="text-gray-600">الإجمالي الفرعي:</span>
                          <span className="font-medium">{calculateSubtotal().toFixed(2)} MAD</span>
                        </div>
                        <div className="flex justify-between">
                          <span className="text-gray-600">TVA ({orderData.tva_rate}%):</span>
                          <span className="font-medium">{calculateTVA().toFixed(2)} MAD</span>
                        </div>
                        <div className="flex justify-between pt-1 border-t border-gray-300">
                          <span className="font-bold text-gray-800">الإجمالي:</span>
                          <span className="font-bold text-blue-600">{calculateOrderTotal().toFixed(2)} MAD</span>
                        </div>
                      </div>
                    </div>
                  )}

                  <div className="border border-gray-200 rounded-lg overflow-hidden flex-1 min-h-0">
                    <div className="overflow-y-auto h-full">
                      {orderItems.length === 0 ? (
                        <p className="text-gray-500 text-center py-4 text-xs">لا توجد منتجات مضافة</p>
                      ) : (
                        <table className="w-full">
                          <thead className="bg-gray-50 sticky top-0">
                            <tr>
                              <th className="px-2 py-1 text-right text-xs font-medium text-gray-700">SKU</th>
                              <th className="px-2 py-1 text-right text-xs font-medium text-gray-700">منتج</th>
                              <th className="px-2 py-1 text-center text-xs font-medium text-gray-700">كمية</th>
                              <th className="px-2 py-1 text-right text-xs font-medium text-gray-700">سعر</th>
                              <th className="px-2 py-1 text-right text-xs font-medium text-gray-700">إجمالي</th>
                              <th className="px-2 py-1 text-center text-xs font-medium text-gray-700"></th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-gray-200">
                            {orderItems.map((item, idx) => {
                              const availableQuantity = getStockQuantity(item.product_id, orderData.warehouse_id)

                              return (
                                <tr key={`${item.product_id}-${idx}`} className="hover:bg-gray-50">
                                  <td className="px-2 py-1 text-xs text-gray-900">
                                    <div className="flex items-center gap-1">
                                      <span className="truncate max-w-[60px]">{item.product?.sku}</span>
                                      {item.variant_barcode && (
                                        <span className="flex items-center gap-1 text-blue-600">
                                          <Barcode size={10} />
                                        </span>
                                      )}
                                    </div>
                                  </td>
                                  <td className="px-2 py-1 text-xs text-gray-900">
                                    <div>
                                      <p className="font-medium truncate max-w-[100px]">{item.product?.name_ar}</p>
                                      {item.variant_name && (
                                        <p className="text-xs text-gray-500 truncate">{item.variant_name}</p>
                                      )}
                                    </div>
                                  </td>
                                  <td className="px-2 py-1">
                                    <div className="flex items-center justify-center space-x-1">
                                      <button
                                        type="button"
                                        onClick={() => updateOrderItemQuantity(item.product_id, item.quantity - 1)}
                                        className="w-4 h-4 rounded-full bg-gray-200 hover:bg-gray-300 flex items-center justify-center"
                                      >
                                        <span className="text-xs">-</span>
                                      </button>
                                      <span className="w-6 text-center font-medium text-xs">{item.quantity}</span>
                                      <button
                                        type="button"
                                        onClick={() => updateOrderItemQuantity(item.product_id, item.quantity + 1)}
                                        className="w-4 h-4 rounded-full bg-gray-200 hover:bg-gray-300 flex items-center justify-center"
                                      >
                                        <span className="text-xs">+</span>
                                      </button>
                                    </div>
                                  </td>
                                  <td className="px-2 py-1 text-xs text-gray-900 text-right">
                                    {(item.unit_price || 0).toFixed(2)}
                                  </td>
                                  <td className="px-2 py-1 text-xs text-gray-900 text-right font-medium">
                                    {(item.line_total || 0).toFixed(2)}
                                  </td>
                                  <td className="px-2 py-1 text-center">
                                    <button
                                      type="button"
                                      onClick={() => removeOrderItem(item.product_id)}
                                      className="text-red-500 hover:text-red-700"
                                    >
                                      <svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                                      </svg>
                                    </button>
                                  </td>
                                </tr>
                              )
                            })}
                          </tbody>
                        </table>
                      )}
                    </div>
                  </div>
                </div>
              </div>
            </div>

            <div className="flex justify-between items-center pt-3 border-t mt-3">
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={saveOrderDraft}
                  className="bg-gray-700 text-white px-4 py-2 rounded-lg hover:bg-gray-800 font-medium flex items-center gap-2 text-sm"
                >
                  <Save size={14} />
                  حفظ المسودة
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setShowCreateModal(false)
                    setShowAutoFillNotification(false)
                    setOrderData({
                      client_id: '',
                      phone: '',
                      delivery_address: '',
                      order_date: new Date().toISOString().split('T')[0],
                      delivery_date: '',
                      coupon_id: '',
                      notes: ''
                    })
                    setOrderItems([])
                    setSelectedCategoryId('')
                    setProductSearchTerm('')
                  }}
                  className="px-4 py-2 text-gray-600 hover:text-gray-800 font-medium text-sm"
                >
                  إلغاء
                </button>
              </div>
              <SubmitButton
                type="button"
                onClick={handleCreateOrder}
                loading={saving}
                className="bg-blue-600 text-white px-6 py-2 rounded-lg hover:bg-blue-700 font-medium text-sm"
              >
                تأكيد الطلب
              </SubmitButton>
            </div>
          </div>
        </div>
      )}

      {/* Create Client Modal */}
      {showCreateClientModal && (
        <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50 p-4">
          <div className="bg-white rounded-xl shadow-2xl p-4 sm:p-6 w-full max-w-md sm:max-w-lg">
            <div className="flex items-center justify-between mb-4 sm:mb-6">
              <h2 className="text-xl sm:text-2xl font-bold text-gray-800">إنشاء عميل جديد</h2>
              <button
                type="button"
                onClick={() => setShowCreateClientModal(false)}
                className="p-2 text-gray-400 hover:text-gray-600 rounded-lg hover:bg-gray-100 transition"
              >
                <svg className="w-5 h-5 sm:w-6 sm:h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                </svg>
              </button>
            </div>

            <form onSubmit={(e) => { e.preventDefault(); handleCreateClient(); }} className="space-y-3 sm:space-y-4">
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1 sm:mb-2">اسم العميل</label>
                <input
                  type="text"
                  value={newClient.company_name_ar}
                  onChange={(e) => setNewClient({ ...newClient, company_name_ar: e.target.value })}
                  className="w-full px-3 sm:px-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-green-500 outline-none text-sm sm:text-base"
                  placeholder="أدخل اسم العميل..."
                  required
                />
              </div>

              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1 sm:mb-2">العنوان</label>
                <input
                  type="text"
                  value={newClient.address}
                  onChange={(e) => setNewClient({ ...newClient, address: e.target.value })}
                  className="w-full px-3 sm:px-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-green-500 outline-none text-sm sm:text-base"
                  placeholder="أدخل العنوان الكامل..."
                  required
                />
              </div>

              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1 sm:mb-2">المدينة</label>
                <input
                  type="text"
                  value={newClient.city}
                  onChange={(e) => setNewClient({ ...newClient, city: e.target.value })}
                  className="w-full px-3 sm:px-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-green-500 outline-none text-sm sm:text-base"
                  placeholder="أدخل المدينة..."
                  required
                />
              </div>

              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1 sm:mb-2">الفئة</label>
                <select
                  value={newClient.subscription_tier}
                  onChange={(e) => setNewClient({ ...newClient, subscription_tier: e.target.value })}
                  className="w-full px-3 sm:px-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-green-500 outline-none text-sm sm:text-base"
                  required
                >
                  <option value="A">{getCategoryLabelArabic('A')}</option>
                  <option value="B">{getCategoryLabelArabic('B')}</option>
                  <option value="C">{getCategoryLabelArabic('C')}</option>
                  <option value="D">{getCategoryLabelArabic('D')}</option>
                  <option value="E">{getCategoryLabelArabic('E')}</option>
                </select>
              </div>

              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1 sm:mb-2">رقم الهاتف</label>
                <input
                  type="tel"
                  value={newClient.contact_person_phone}
                  onChange={(e) => setNewClient({ ...newClient, contact_person_phone: e.target.value })}
                  className="w-full px-3 sm:px-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-green-500 outline-none text-sm sm:text-base"
                  placeholder="06xxxxxxxx ou 07xxxxxxxx"
                  required
                />
              </div>

              <div className="flex flex-col sm:flex-row gap-2 sm:gap-3 pt-3 sm:pt-4">
                <button
                  type="button"
                  onClick={() => {
                    setShowCreateClientModal(false)
                    setNewClient({
                      company_name_ar: '',
                      address: '',
                      city: '',
                      contact_person_phone: '',
                      subscription_tier: 'A'
                    })
                  }}
                  className="flex-1 bg-gray-200 text-gray-800 py-2 px-3 sm:px-4 rounded-lg hover:bg-gray-300 transition font-medium text-sm sm:text-base"
                >
                  إلغاء
                </button>
                <SubmitButton
                  type="submit"
                  loading={saving}
                  className="flex-1 bg-green-600 text-white py-2 px-3 sm:px-4 rounded-lg hover:bg-green-700 transition font-medium text-sm sm:text-base"
                >
                  إنشاء العميل
                </SubmitButton>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Document Generation Modal */}
      {showDocumentModal && selectedOrder && (
        <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50 p-4">
          <div className="bg-white rounded-xl shadow-2xl p-6 max-w-md w-full">
            <div className="flex items-center justify-between mb-6">
              <h2 className="text-2xl font-bold text-gray-800">تم التسليم بنجاح!</h2>
              <button
                type="button"
                onClick={closeDocumentModal}
                className="p-2 text-gray-400 hover:text-gray-600 rounded-lg hover:bg-gray-100 transition"
              >
                <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                </svg>
              </button>
            </div>
            
            <div className="text-center mb-6">
              <div className="w-16 h-16 bg-green-100 rounded-full flex items-center justify-center mx-auto mb-4">
                <CheckCircle className="w-8 h-8 text-green-600" />
              </div>
              <p className="text-gray-600 mb-2">تم تحديث حالة الطلب إلى "تم التسليم"</p>
              <p className="text-sm text-gray-500">هل ترغب في طباعة فاتورة أو بون تسليم؟</p>
            </div>

            <div className="space-y-3">
              <button
                onClick={generateInvoice}
                className="w-full flex items-center justify-center space-x-2 bg-blue-600 text-white py-3 rounded-lg hover:bg-blue-700 transition font-medium"
              >
                <FileText size={20} />
                <span>إنشاء فاتورة</span>
              </button>
              
              <button
                onClick={generateDeliveryNote}
                className="w-full flex items-center justify-center space-x-2 bg-green-600 text-white py-3 rounded-lg hover:bg-green-700 transition font-medium"
              >
                <Receipt size={20} />
                <span>إنشاء بون تسليم</span>
              </button>
              
              <button
                onClick={closeDocumentModal}
                className="w-full bg-gray-200 text-gray-800 py-3 rounded-lg hover:bg-gray-300 transition font-medium"
              >
                لا شكراً
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Drafts Modal */}
      {showDraftsModal && (
        <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50 p-4">
          <div className="bg-white rounded-xl shadow-2xl p-6 w-full max-w-4xl max-h-[80vh] overflow-y-auto">
            <div className="flex justify-between items-center mb-6">
              <h2 className="text-2xl font-bold text-gray-800">المسودات المحفوظة</h2>
              <button
                onClick={() => setShowDraftsModal(false)}
                className="text-gray-500 hover:text-gray-700"
              >
                <X size={24} />
              </button>
            </div>

            {drafts.length === 0 ? (
              <div className="text-center py-12 text-gray-500">
                <Save size={48} className="mx-auto mb-4 text-gray-300" />
                <p>لا توجد مسودات محفوظة</p>
              </div>
            ) : (
              <div className="space-y-4">
                {drafts.map((draft) => (
                  <div key={draft.id} className="border rounded-lg p-4 hover:bg-gray-50">
                    <div className="flex justify-between items-start">
                      <div className="flex-1">
                        <div className="flex items-center gap-2 mb-2">
                          <Package size={16} className="text-blue-600" />
                          <span className="font-semibold text-gray-800">
                            مسودة #{draft.id.slice(0, 8)}
                          </span>
                          <span className="text-sm text-gray-500">
                            {new Date(draft.created_at).toLocaleDateString('ar-DZ')}
                          </span>
                        </div>
                        
                        <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-sm text-gray-600">
                          <div>
                            <span className="font-medium">العميل:</span> {draft.orderData?.client_id || 'غير محدد'}
                          </div>
                          <div>
                            <span className="font-medium">الهاتف:</span> {draft.orderData?.phone || 'غير محدد'}
                          </div>
                          <div>
                            <span className="font-medium">المنتجات:</span> {draft.orderItems?.length || 0} منتجات
                          </div>
                          <div>
                            <span className="font-medium">العنوان:</span> {draft.orderData?.delivery_address || 'غير محدد'}
                          </div>
                        </div>

                        {draft.orderItems && draft.orderItems.length > 0 && (
                          <div className="mt-3">
                            <p className="text-sm font-medium text-gray-700 mb-2">المنتجات:</p>
                            <div className="flex flex-wrap gap-2">
                              {draft.orderItems.slice(0, 3).map((item: any, index: number) => (
                                <span key={index} className="bg-blue-100 text-blue-700 px-2 py-1 rounded text-xs">
                                  {item.product_name_ar} x{item.quantity}
                                </span>
                              ))}
                              {draft.orderItems.length > 3 && (
                                <span className="bg-gray-100 text-gray-700 px-2 py-1 rounded text-xs">
                                  +{draft.orderItems.length - 3} أخرى
                                </span>
                              )}
                            </div>
                          </div>
                        )}
                      </div>

                      <div className="flex gap-2">
                        <button
                          onClick={() => loadDraft(draft)}
                          className="bg-blue-600 text-white px-3 py-2 rounded-lg hover:bg-blue-700 text-sm flex items-center gap-1"
                        >
                          <Package size={14} />
                          تحميل
                        </button>
                        <button
                          onClick={() => deleteDraft(draft.id)}
                          className="bg-red-600 text-white px-3 py-2 rounded-lg hover:bg-red-700 text-sm flex items-center gap-1"
                        >
                          <Trash2 size={14} />
                          حذف
                        </button>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}
      {inputPad.Modal}
      {panelOrderId && (() => {
        const panelOrder = orders.find(o => o.id === panelOrderId) || null
        const nav = bonNavigation(filteredOrders.map(o => o.id), panelOrderId, setPanelOrderId)
        return (
          <BonSidePanel
            kind="order"
            id={panelOrderId}
            onClose={() => setPanelOrderId(null)}
            {...nav}
            actions={panelOrder ? (
              <>
                {panelOrder.status !== 'cancelled' && (
                  <button
                    onClick={() => editOrderInPOS(panelOrder)}
                    className="flex items-center gap-1 bg-orange-600 hover:bg-orange-700 text-white px-3 py-2 rounded-lg text-sm font-bold"
                  >
                    <Receipt size={16} /> تعديل في الكايس
                  </button>
                )}
                <button
                  onClick={() => printOrderTicket(panelOrder)}
                  className="flex items-center gap-1 bg-gray-700 hover:bg-gray-800 text-white px-3 py-2 rounded-lg text-sm font-bold"
                >
                  <Printer size={16} /> طباعة
                </button>
                <button
                  onClick={() => openOrderInvoice(panelOrder)}
                  className="flex items-center gap-1 bg-red-600 hover:bg-red-700 text-white px-3 py-2 rounded-lg text-sm font-bold"
                >
                  <FileText size={16} /> فتح الفاتورة
                </button>
              </>
            ) : undefined}
          />
        )
      })()}
    </div>
  )
}
