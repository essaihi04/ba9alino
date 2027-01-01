import { useEffect, useMemo, useState } from 'react'
import { useBackHandler } from '../../lib/navigation'
import { usePageState } from '../../lib/pageState'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { ORDER_SOLD_LABEL, isSoldStatus, fetchOrderSale } from '../../lib/orderStatus'
import { supabase } from '../../lib/supabase'
import { useLiveSync } from '../../lib/useLiveSync'
import { Plus, Clock, CheckCircle, XCircle, AlertCircle, Package, Edit2, X, Save, Trash2, Search, Truck, User, Wallet, CalendarClock } from 'lucide-react'
import { fetchOrderBalances, isLegacyOrder, OrderBalance } from '../../lib/invoiceBalance'
import { normalizeSearch, searchMatches } from '../../utils/searchNormalize'
import { unitLabel } from '../../utils/units'
import { keepRealClients, realClientsOnly } from '../../lib/commercialClients'
import CommercialLayout from '../../components/commercial/CommercialLayout'
import OrderPaymentModal from '../../components/OrderPaymentModal'
import { dayLabel, orderCollected } from '../../lib/orderPayment'
import ClientSummaryCard, { SummaryClient } from '../../components/ClientSummaryCard'

type OrderStatusFilter = 'all' | 'pending' | 'confirmed' | 'sold' | 'delivered' | 'rejected' | 'cancelled'
type PaymentFilter = 'all' | 'paid' | 'partial' | 'unpaid' | 'overdue'

// État de paiement d'une commande pour le commercial
interface PayInfo {
  state: 'paid' | 'partial' | 'unpaid'
  paid: number
  remaining: number
  dueDate: string | null
  overdue: boolean
}

interface Order {
  id: string
  order_number: string
  client_id: string
  order_date: string
  status: string
  total_amount: number
  created_by?: string
  created_at: string
  clients?: {
    company_name_ar: string
    contact_person_phone?: string
    subscription_tier?: string
  }
}

interface OrderItem {
  id: string
  order_id: string
  product_id: string
  quantity: number
  unit_price: number
  line_total: number
  /** Unité vendue (NULL sur les anciennes lignes = unité de base). */
  unit_type?: string | null
  products?: {
    name_ar: string
    image_url?: string
  }
}

export default function CommercialOrdersPage() {
  const navigate = useNavigate()
  const [searchParams, setSearchParams] = useSearchParams()
  const [orders, setOrders] = useState<Order[]>([])
  const [loading, setLoading] = useState(true)
  const [filter, setFilter] = usePageState<OrderStatusFilter>('filter', 'all')
  // Recherche par client / numéro, et fiche du client choisi
  const [myClients, setMyClients] = useState<SummaryClient[]>([])
  const [orderSearch, setOrderSearch] = useState('')
  const [selectedClient, setSelectedClient] = usePageState<SummaryClient | null>('selectedClient', null)
  // Retour (bouton ou geste du téléphone) : retirer d'abord le filtre client
  useBackHandler(!!selectedClient, () => setSelectedClient(null))
  // Soldes calculés (factures + paiements) et filtre par état de paiement
  const [balances, setBalances] = useState<Map<string, OrderBalance>>(new Map())
  const [paymentFilter, setPaymentFilter] = usePageState<PaymentFilter>('paymentFilter', 'all')
  const [selectedOrder, setSelectedOrder] = useState<Order | null>(null)
  const [orderItems, setOrderItems] = useState<OrderItem[]>([])
  const [showOrderModal, setShowOrderModal] = useState(false)
  const [payingOrder, setPayingOrder] = useState<Order | null>(null)
  const [loadingItems, setLoadingItems] = useState(false)
  const [isEditing, setIsEditing] = useState(false)
  const [editedItems, setEditedItems] = useState<OrderItem[]>([])
  const [showProductSelector, setShowProductSelector] = useState(false)
  const [availableProducts, setAvailableProducts] = useState<any[]>([])
  const [loadingProducts, setLoadingProducts] = useState(false)
  const [productSearch, setProductSearch] = useState('')

  useEffect(() => {
    const commercialId = localStorage.getItem('commercial_id')
    if (!commercialId) {
      navigate('/login')
      return
    }

    loadOrders(commercialId)
    loadMyClients()
  }, [navigate])

  // Changement fait ailleurs (autre PC, téléphone) : la liste suit toute seule
  useLiveSync(['orders', 'invoices', 'payments'], () => { const cid = localStorage.getItem('commercial_id'); if (cid) loadOrders(cid, true) }, { intervalMs: 60000 })

  const loadOrders = async (commercialId: string, silent = false) => {
    if (!silent) setLoading(true)
    try {
      const { data, error } = await supabase
        .from('orders')
        .select(`
          *,
          clients (
            company_name_ar,
            contact_person_phone,
            subscription_tier
          )
        `)
        .eq('created_by', commercialId)
        // Les plus récentes EN HAUT, selon la date affichée (order_date) ;
        // created_at ne suit pas toujours le même ordre dans les données.
        .order('order_date', { ascending: false, nullsFirst: false })
        .order('created_at', { ascending: false })

      if (error) throw error
      setOrders(data || [])
      // État de paiement réel de chaque commande (règle commune)
      try {
        setBalances(await fetchOrderBalances((data || []) as any))
      } catch (balanceError) {
        console.warn('Order balances could not be computed:', balanceError)
      }
    } catch (error) {
      console.error('Error loading orders:', error)
    } finally {
      setLoading(false)
    }
  }

  const loadMyClients = async () => {
    try {
      const { data, error } = await supabase
        .from('clients')
        .select('id, company_name_ar, contact_person_phone, city, address, subscription_tier, is_active')
        .not(...realClientsOnly)
        .order('company_name_ar')
      if (error) throw error
      setMyClients(keepRealClients(data as SummaryClient[] | null))
    } catch (error) {
      console.error('Error loading clients:', error)
    }
  }

  // Client présélectionné via l'URL (?client=<id>), ex. depuis la fiche client
  const clientParam = searchParams.get('client')
  useEffect(() => {
    if (!clientParam || myClients.length === 0) return
    const found = myClients.find(c => c.id === clientParam)
    if (found) setSelectedClient(found)
  }, [clientParam, myClients])

  const selectClient = (client: SummaryClient | null) => {
    setSelectedClient(client)
    setOrderSearch('')
    setFilter('all')
    const next = new URLSearchParams(searchParams)
    if (client) next.set('client', client.id)
    else next.delete('client')
    setSearchParams(next, { replace: true })
  }

  // Commandes du client choisi, ou correspondant à la recherche (client,
  // téléphone, numéro de commande). Les onglets de statut s'appliquent ensuite.
  const baseOrders = useMemo(() => {
    if (selectedClient) return orders.filter(o => o.client_id === selectedClient.id)
    const q = normalizeSearch(orderSearch)
    if (!q) return orders
    return orders.filter(o =>
      searchMatches(q, o.order_number, o.clients?.company_name_ar, o.clients?.contact_person_phone)
    )
  }, [orders, selectedClient, orderSearch])

  const clientSuggestions = useMemo(() => {
    const q = normalizeSearch(orderSearch)
    if (!q || selectedClient) return []
    return myClients
      .filter(c => searchMatches(q, c.company_name_ar, c.contact_person_phone, (c as any).contact_person_name))
      .slice(0, 6)
  }, [myClients, orderSearch, selectedClient])

  // État de paiement : seulement pour une commande livrée (vendue) ou ayant
  // déjà reçu un paiement. Anciennes commandes (avant le 2026-12-02) : statut
  // ENREGISTRÉ conservé, comme côté admin.
  const todayIso = new Date().toISOString().slice(0, 10)
  const payInfoOf = (order: Order): PayInfo | null => {
    const stored = (order as any).payment_status as string | undefined
    const b = balances.get(order.id)
    if (!b) {
      // Solde pas (encore) calculé : statut enregistré de la commande livrée
      if (!isSoldStatus(order.status) || !(stored === 'paid' || stored === 'partial' || stored === 'unpaid')) return null
      const total = Number(order.total_amount) || 0
      const due = (order as any).debt_due_date || null
      return {
        state: stored,
        paid: stored === 'paid' ? total : 0,
        remaining: stored === 'paid' ? 0 : (stored === 'unpaid' ? total : 0),
        dueDate: stored === 'paid' ? null : due,
        overdue: stored !== 'paid' && !!due && String(due).slice(0, 10) < todayIso,
      }
    }
    if (!isSoldStatus(order.status) && !b.sale && b.paid <= 0.009) return null
    let state: PayInfo['state'] = b.state
    let remaining = b.remaining
    let paid = b.paid
    if (isLegacyOrder(order) && (stored === 'paid' || stored === 'partial' || stored === 'unpaid')) {
      state = stored
      if (stored === 'paid') { remaining = 0; paid = b.total }
    }
    const dueDate = state === 'paid' ? null : (b.dueDate || (order as any).debt_due_date || null)
    const overdue = state !== 'paid' && remaining > 0.009 && !!dueDate && String(dueDate).slice(0, 10) < todayIso
    return { state, paid, remaining, dueDate, overdue }
  }
  const payInfoMap = useMemo(() => {
    const m = new Map<string, PayInfo | null>()
    for (const o of orders) m.set(o.id, payInfoOf(o))
    return m
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [orders, balances])

  // Reste à encaisser (0 : rien à payer, ou commande annulée / refusée)
  const canCollect = (order: Order) => {
    if (['cancelled', 'rejected'].includes(order.status)) return false
    if (isLegacyOrder(order) && (order as any).payment_status === 'paid') return false
    return (balances.get(order.id)?.remaining || 0) > 0.009
  }

  const matchesPaymentFilter = (order: Order, pf: PaymentFilter) => {
    if (pf === 'all') return true
    const info = payInfoMap.get(order.id)
    if (!info) return false
    if (pf === 'overdue') return info.overdue
    return info.state === pf
  }

  const payFilteredOrders = baseOrders.filter(o => matchesPaymentFilter(o, paymentFilter))

  const filteredOrders = payFilteredOrders.filter(order => {
    if (filter === 'all') return true
    return order.status === filter
  })

  const renderPayInfo = (info: PayInfo | null | undefined, big = false, lastPaid?: string | null) => {
    if (!info) return null
    const badge = info.state === 'paid'
      ? { text: 'مدفوع', cls: 'bg-green-100 text-green-700' }
      : info.state === 'partial'
        ? { text: 'مدفوع جزئيا', cls: 'bg-orange-100 text-orange-700' }
        : { text: 'غير مدفوع', cls: 'bg-red-100 text-red-700' }
    return (
      <div className={`flex flex-wrap items-center gap-2 ${big ? 'text-sm' : 'text-xs'}`}>
        <span className={`flex items-center gap-1 px-2 py-1 rounded-full font-semibold ${badge.cls}`}>
          <Wallet size={big ? 15 : 13} /> {badge.text}
        </span>
        {info.state !== 'paid' && (
          <span className="text-gray-700">
            الباقي: <b className="text-red-600">{info.remaining.toFixed(2)} MAD</b>
            {info.paid > 0.009 && <span className="text-gray-500"> (مدفوع {info.paid.toFixed(2)})</span>}
          </span>
        )}
        {info.state !== 'paid' && (
          <span className={`flex items-center gap-1 ${info.overdue ? 'text-red-700 font-bold' : 'text-gray-600'}`}>
            <CalendarClock size={big ? 15 : 13} />
            {info.dueDate
              ? `الأداء القادم: ${new Date(info.dueDate).toLocaleDateString('fr-FR')}${info.overdue ? ' (متأخر)' : ''}`
              : 'موعد الأداء غير محدد'}
          </span>
        )}
        {lastPaid && <span className="text-gray-600">تاريخ التحصيل: {dayLabel(lastPaid)}</span>}
      </div>
    )
  }

  const paymentTabs: { key: PaymentFilter; label: string; active: string }[] = [
    { key: 'all', label: 'كل الأداءات', active: 'bg-slate-700 text-white' },
    { key: 'paid', label: 'مدفوع', active: 'bg-green-600 text-white' },
    { key: 'partial', label: 'جزئي', active: 'bg-orange-500 text-white' },
    { key: 'unpaid', label: 'غير مدفوع', active: 'bg-red-600 text-white' },
    { key: 'overdue', label: 'متأخر', active: 'bg-red-800 text-white' },
  ]
  // Total restant à encaisser sur les commandes affichées
  const remainingShown = filteredOrders.reduce((s, o) => s + (payInfoMap.get(o.id)?.remaining || 0), 0)

  const statusTabs: { key: OrderStatusFilter; label: string }[] = [
    { key: 'all', label: 'الكل' },
    { key: 'pending', label: 'قيد الانتظار' },
    { key: 'confirmed', label: 'مؤكد' },
    { key: 'sold', label: 'في انتظار التسليم' },
    { key: 'delivered', label: 'تم التسليم' },
    { key: 'rejected', label: 'مرفوض' },
    { key: 'cancelled', label: 'ملغي' },
  ]

  const loadOrderItems = async (orderId: string) => {
    setLoadingItems(true)
    try {
      const { data, error } = await supabase
        .from('order_items')
        .select(`
          *,
          products (
            name_ar,
            image_url
          )
        `)
        .eq('order_id', orderId)

      if (error) throw error
      setOrderItems(data || [])
      setEditedItems(data || [])
    } catch (error) {
      console.error('Error loading order items:', error)
    } finally {
      setLoadingItems(false)
    }
  }

  const handleOrderClick = (order: Order) => {
    setSelectedOrder(order)
    setShowOrderModal(true)
    setIsEditing(false)
    loadOrderItems(order.id)
  }

  const updateItemQuantity = (itemId: string, newQuantity: number) => {
    if (newQuantity < 1) return
    setEditedItems(items => items.map(item => 
      item.id === itemId 
        ? { ...item, quantity: newQuantity, line_total: item.unit_price * newQuantity }
        : item
    ))
  }

  const removeItem = (itemId: string) => {
    if (!confirm('هل أنت متأكد من حذف هذا المنتج من الطلب؟')) return
    setEditedItems(items => items.filter(item => item.id !== itemId))
  }

  const saveOrderChanges = async () => {
    if (!selectedOrder) return
    
    try {
      // Vendue entre-temps par l'admin : la modifier ici la rendrait différente de sa vente
      const sale = await fetchOrderSale(selectedOrder.id)
      if (sale) { alert(`هذا الطلب تم بيعه (${sale.invoice_number}). لا يمكن تعديله من هنا، تواصل مع الإدارة.`); return }
      // Total ramené sous l'argent déjà encaissé : la différence ne serait écrite nulle part
      const collected = await orderCollected(selectedOrder.id)
      const editedTotal = editedItems.reduce((s, i) => s + (Number(i.line_total) || 0), 0)
      if (collected > editedTotal + 0.009) {
        alert(`تم تحصيل ${collected.toFixed(2)} MAD على هذا الطلب، والمجموع الجديد ${editedTotal.toFixed(2)} MAD.\nتواصل مع الإدارة لإرجاع الفرق أولا.`)
        return
      }
      // Get IDs of items to keep
      const keepIds = editedItems.map(item => item.id)
      
      // Delete items that are no longer in the list
      const itemsToDelete = orderItems.filter(item => !keepIds.includes(item.id))
      for (const item of itemsToDelete) {
        await supabase.from('order_items').delete().eq('id', item.id)
      }

      // Update remaining items
      for (const item of editedItems) {
        const existingItem = orderItems.find(oi => oi.id === item.id)
        if (existingItem) {
          // Update existing item
          await supabase
            .from('order_items')
            .update({ 
              quantity: item.quantity,
              line_total: item.line_total
            })
            .eq('id', item.id)
        } else {
          // Insert new item (for items added during editing)
          await supabase
            .from('order_items')
            .insert({
              order_id: selectedOrder.id,
              product_id: item.product_id,
              quantity: item.quantity,
              unit_price: item.unit_price,
              line_total: item.line_total
            })
        }
      }

      // Update order total
      const newTotal = editedItems.reduce((sum, item) => sum + item.line_total, 0)
      await supabase
        .from('orders')
        .update({ total_amount: newTotal })
        .eq('id', selectedOrder.id)

      // Refresh orders list
      const commercialId = localStorage.getItem('commercial_id')
      if (commercialId) loadOrders(commercialId)

      setIsEditing(false)
      setOrderItems(editedItems)
      alert('✅ تم تحديث الطلب بنجاح')
    } catch (error) {
      console.error('Error saving order:', error)
      alert('❌ حدث خطأ أثناء تحديث الطلب')
    }
  }

  const deleteOrder = async () => {
    if (!selectedOrder) return
    if (!confirm('هل أنت متأكد من حذف هذا الطلب؟')) return

    try {
      const sale = await fetchOrderSale(selectedOrder.id)
      if (sale) { alert(`هذا الطلب تم بيعه (${sale.invoice_number}). لا يمكن حذفه.`); return }
      const collected = await orderCollected(selectedOrder.id)
      if (collected > 0.009) { alert(`تم تحصيل ${collected.toFixed(2)} MAD على هذا الطلب. لا يمكن حذفه، تواصل مع الإدارة.`); return }
      await supabase.from('order_items').delete().eq('order_id', selectedOrder.id)
      await supabase.from('orders').delete().eq('id', selectedOrder.id)
      
      const commercialId = localStorage.getItem('commercial_id')
      if (commercialId) loadOrders(commercialId)
      
      setShowOrderModal(false)
      alert('✅ تم حذف الطلب بنجاح')
    } catch (error) {
      console.error('Error deleting order:', error)
      alert('❌ حدث خطأ أثناء حذف الطلب')
    }
  }

  const loadAvailableProducts = async () => {
    setLoadingProducts(true)
    setProductSearch('')
    try {
      // Charger TOUS les produits par pages de 1000 (limite Supabase), sinon
      // une partie du catalogue n'apparaissait jamais.
      const pageSize = 1000
      let data: any[] = []
      for (let from = 0; ; from += pageSize) {
        const { data: page, error } = await supabase
          .from('products')
          .select('id, name_ar, sku, price, price_a, price_b, price_c, price_d, price_e, image_url, is_active_for_commercial')
          .eq('is_active', true)
          .order('name_ar')
          .range(from, from + pageSize - 1)
        if (error) throw error
        data = data.concat(page || [])
        if (!page || page.length < pageSize) break
      }

      // Filter out products already in the order
      const existingIds = editedItems.map(item => item.product_id)
      const filtered = data.filter(p => !existingIds.includes(p.id) && p.is_active_for_commercial !== false)
      setAvailableProducts(filtered)
      setShowProductSelector(true)
    } catch (error) {
      console.error('Error loading products:', error)
    } finally {
      setLoadingProducts(false)
    }
  }

  const addProductToOrder = (product: any) => {
    // Get client subscription tier for pricing
    const clientTier = selectedOrder?.clients?.subscription_tier || 'E'
    let price = product.price_e || product.price || 0
    
    switch (clientTier) {
      case 'A': price = product.price_a || price; break
      case 'B': price = product.price_b || price; break
      case 'C': price = product.price_c || price; break
      case 'D': price = product.price_d || price; break
      case 'E': price = product.price_e || price; break
    }

    const newItem: OrderItem = {
      id: `temp-${Date.now()}`, // Temporary ID for new items
      order_id: selectedOrder?.id || '',
      product_id: product.id,
      quantity: 1,
      unit_price: price,
      line_total: price,
      products: {
        name_ar: product.name_ar,
        image_url: product.image_url
      }
    }

    setEditedItems([...editedItems, newItem])
    setShowProductSelector(false)
  }

  const getStatusBadge = (status: string) => {
    switch (status) {
      case 'pending':
        return {
          icon: <Clock size={16} />,
          text: 'قيد الانتظار',
          className: 'bg-yellow-100 text-yellow-700'
        }
      case 'confirmed':
        return {
          icon: <CheckCircle size={16} />,
          text: 'مؤكد',
          className: 'bg-green-100 text-green-700'
        }
      case 'rejected':
        return {
          icon: <XCircle size={16} />,
          text: 'مرفوض',
          className: 'bg-red-100 text-red-700'
        }
      case 'completed':
        return {
          icon: <CheckCircle size={16} />,
          text: 'مكتمل',
          className: 'bg-blue-100 text-blue-700'
        }
      case 'processing':
        return {
          icon: <Clock size={16} />,
          text: 'قيد المعالجة',
          className: 'bg-blue-100 text-blue-700'
        }
      case 'shipped':
        return {
          icon: <Truck size={16} />,
          text: 'تم الشحن',
          className: 'bg-indigo-100 text-indigo-700'
        }
      case 'sold':
        return {
          icon: <Truck size={16} />,
          text: ORDER_SOLD_LABEL,
          className: 'bg-orange-100 text-orange-700'
        }
      case 'delivered':
        return {
          icon: <CheckCircle size={16} />,
          text: 'تم التسليم',
          className: 'bg-emerald-100 text-emerald-700'
        }
      case 'cancelled':
        return {
          icon: <XCircle size={16} />,
          text: 'ملغي',
          className: 'bg-gray-200 text-gray-700'
        }
      default:
        return {
          icon: <AlertCircle size={16} />,
          text: status,
          className: 'bg-gray-100 text-gray-700'
        }
    }
  }

  return (
    <CommercialLayout
      title="طلباتي"
      subtitle={`${orders.length} طلب`}
      headerRight={
        <button
          onClick={() => navigate('/commercial/orders/new')}
          className="bg-white/20 p-2 rounded-xl active:bg-white/30 transition-colors"
        >
          <Plus size={20} />
        </button>
      }
    >
      <div className="space-y-3">
        {/* Barre FIXE en haut (ne défile pas sous l'en-tête) : recherche ou
            client choisi, puis onglets de statut */}
        <div className="sticky top-0 z-20 -mx-3 -mt-3 px-3 pt-3 pb-2 bg-gray-100 space-y-2 shadow-sm">
        {/* Recherche : client (nom / téléphone) ou numéro de commande */}
        {!selectedClient ? (
          <div className="relative">
            <Search size={18} className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-400" />
            <input
              type="search"
              value={orderSearch}
              onChange={(e) => setOrderSearch(e.target.value)}
              placeholder="ابحث عن عميل أو رقم طلب..."
              className="w-full pr-10 pl-10 py-2.5 rounded-xl border bg-white text-sm focus:outline-none focus:ring-2 focus:ring-orange-400"
            />
            {orderSearch && (
              <button
                type="button"
                onClick={() => setOrderSearch('')}
                className="absolute left-2 top-1/2 -translate-y-1/2 p-1 text-gray-400"
                aria-label="مسح البحث"
              >
                <X size={16} />
              </button>
            )}

            {/* Suggestions de clients : un appui ouvre sa fiche */}
            {clientSuggestions.length > 0 && (
              <div className="mt-2 bg-white rounded-xl shadow-md border divide-y max-h-64 overflow-y-auto">
                {clientSuggestions.map((c) => {
                  const count = orders.filter(o => o.client_id === c.id).length
                  return (
                    <button
                      key={c.id}
                      onClick={() => selectClient(c)}
                      className="w-full flex items-center gap-2 px-3 py-2.5 text-right active:bg-orange-50"
                    >
                      <User size={16} className="text-orange-500 flex-shrink-0" />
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
        ) : (
          // Client choisi : rappel compact, toujours visible
          <div className="flex items-center gap-2 bg-white rounded-xl border px-3 py-2">
            <User size={16} className="text-emerald-600 flex-shrink-0" />
            <span className="flex-1 min-w-0 text-sm font-bold text-gray-800 truncate">
              طلبات {selectedClient.company_name_ar}
            </span>
            <button
              type="button"
              onClick={() => selectClient(null)}
              className="p-1 text-gray-400 active:text-gray-600"
              aria-label="إلغاء اختيار العميل"
            >
              <X size={18} />
            </button>
          </div>
        )}

        {/* Filtre par état de paiement */}
        <div className="flex gap-1.5 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
          {paymentTabs.map((tab) => {
            const count = baseOrders.filter(o => matchesPaymentFilter(o, tab.key)).length
            if (tab.key !== 'all' && count === 0 && paymentFilter !== tab.key) return null
            return (
              <button
                key={tab.key}
                onClick={() => setPaymentFilter(tab.key)}
                className={`px-3 py-1.5 rounded-full text-xs font-semibold whitespace-nowrap transition-colors ${
                  paymentFilter === tab.key ? tab.active : 'bg-white text-gray-600 border border-gray-200'
                }`}
              >
                {tab.label} ({count})
              </button>
            )
          })}
        </div>
        {remainingShown > 0.009 && (
          <p className="text-xs text-gray-600 px-1">
            الباقي للتحصيل في هذه اللائحة: <b className="text-red-600">{remainingShown.toFixed(2)} MAD</b>
          </p>
        )}

        {/* Filter Tabs */}
        <div className="flex gap-2 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
          {statusTabs.map((tab) => {
            const count = tab.key === 'all'
              ? payFilteredOrders.length
              : payFilteredOrders.filter(o => o.status === tab.key).length
            if (tab.key !== 'all' && count === 0 && filter !== tab.key) return null
            return (
              <button
                key={tab.key}
                onClick={() => setFilter(tab.key)}
                className={`px-4 py-2 rounded-lg text-sm font-semibold whitespace-nowrap transition-colors ${
                  filter === tab.key
                    ? 'bg-emerald-600 text-white shadow'
                    : 'bg-white text-gray-600 border border-gray-200 active:bg-gray-50'
                }`}
              >
                {tab.label} ({count})
              </button>
            )
          })}
        </div>
        </div>

        {/* Fiche du client choisi : commandes, payé, reste à payer... */}
        {selectedClient && (
          <ClientSummaryCard
            client={selectedClient}
            orders={baseOrders}
            onClear={() => selectClient(null)}
            onNewOrder={() => navigate(`/commercial/orders/new?client=${selectedClient.id}`)}
            onPayment={() => navigate(`/commercial/payments?client=${selectedClient.id}`)}
          />
        )}
        {/* Orders List */}
        <div className="space-y-3">
        {loading ? (
          <div className="text-center py-12 text-gray-500">
            جاري التحميل...
          </div>
        ) : filteredOrders.length === 0 ? (
          <div className="text-center py-12">
            <AlertCircle className="mx-auto text-gray-400 mb-4" size={48} />
            <p className="text-gray-500 mb-4">لا توجد طلبات</p>
            <button
              onClick={() => navigate('/commercial/orders/new')}
              className="bg-orange-600 text-white px-6 py-3 rounded-lg font-bold hover:bg-orange-700 transition-colors"
            >
              إنشاء طلب جديد
            </button>
          </div>
        ) : (
          filteredOrders.map((order) => {
            const statusBadge = getStatusBadge(order.status)
            return (
              <div key={order.id} className="bg-white rounded-xl shadow-md hover:shadow-lg transition-shadow">
              <button
                onClick={() => handleOrderClick(order)}
                className="w-full p-4 text-right"
              >
                <div className="flex items-start justify-between mb-3">
                  <div className="flex-1">
                    <div className="flex items-center gap-2 mb-2">
                      <h3 className="font-bold text-gray-800 text-lg">
                        #{order.order_number}
                      </h3>
                      <div className={`flex items-center gap-1 px-2 py-1 rounded-full text-xs font-medium ${statusBadge.className}`}>
                        {statusBadge.icon}
                        <span>{statusBadge.text}</span>
                      </div>
                    </div>
                    {!selectedClient && (
                      <p className="text-sm text-gray-600">
                        {order.clients?.company_name_ar || 'عميل غير محدد'}
                      </p>
                    )}
                  </div>
                  <div className="text-left">
                    <p className="text-xl font-bold text-green-600">
                      {(Number(order.total_amount) || 0).toFixed(2)} MAD
                    </p>
                  </div>
                </div>

                <div className="text-sm text-gray-500">
                  <p>التاريخ: {new Date(order.order_date).toLocaleDateString('ar-MA')}</p>
                  {balances.get(order.id)?.sale && (
                    <p className="text-green-700">بيع: {balances.get(order.id)?.sale?.number || '✓'}</p>
                  )}
                </div>

                {/* État de paiement + reste + prochaine échéance */}
                {payInfoMap.get(order.id) && (
                  <div className="mt-2">{renderPayInfo(payInfoMap.get(order.id), false, balances.get(order.id)?.lastPaid)}</div>
                )}
                {!payInfoMap.get(order.id) && canCollect(order) && (order as any).debt_due_date && (
                  <p className="mt-2 text-xs text-gray-600">تاريخ الدفع المتوقع: {dayLabel((order as any).debt_due_date)}</p>
                )}

                {order.status === 'pending' && (
                  <div className="mt-3 pt-3 border-t">
                    <div className="bg-yellow-50 border border-yellow-200 rounded-lg p-3 flex items-start gap-2">
                      <Clock className="text-yellow-600 flex-shrink-0 mt-0.5" size={16} />
                      <p className="text-xs text-yellow-800">
                        في انتظار موافقة المسؤول
                      </p>
                    </div>
                  </div>
                )}
              </button>
              {canCollect(order) && (
                <div className="px-4 pb-4">
                  <button
                    type="button"
                    onClick={() => setPayingOrder(order)}
                    className="w-full flex items-center justify-center gap-2 border border-green-600 text-green-700 hover:bg-green-50 rounded-lg py-2 text-sm font-bold"
                  >
                    <Wallet size={16} /> تحصيل
                  </button>
                </div>
              )}
              </div>
            )
          })
        )}
      </div>

      {payingOrder && (
        <OrderPaymentModal
          order={payingOrder}
          clientName={payingOrder.clients?.company_name_ar}
          source="commercial"
          collectedBy={localStorage.getItem('commercial_id')}
          onClose={() => setPayingOrder(null)}
          onSaved={() => { const cid = localStorage.getItem('commercial_id'); return cid ? loadOrders(cid, true) : undefined }}
        />
      )}

      {/* Order Details Modal */}
      {showOrderModal && selectedOrder && (
        <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50 p-4">
          <div className="bg-white rounded-xl w-full max-w-lg max-h-[85vh] overflow-hidden flex flex-col">
            {/* Modal Header */}
            <div className="bg-gradient-to-r from-orange-600 to-orange-700 text-white p-4">
              <div className="flex items-center justify-between">
                <h2 className="text-xl font-bold">طلب #{selectedOrder.order_number}</h2>
                <button 
                  onClick={() => setShowOrderModal(false)}
                  className="p-2 hover:bg-white/20 rounded-lg"
                >
                  <X size={24} />
                </button>
              </div>
              <p className="text-orange-100 text-sm mt-1">
                {selectedOrder.clients?.company_name_ar}
              </p>
            </div>

            {/* Modal Content */}
            <div className="flex-1 overflow-y-auto p-4">
              {/* Status Badge */}
              <div className="mb-4">
                {(() => {
                  const badge = getStatusBadge(selectedOrder.status)
                  return (
                    <div className={`inline-flex items-center gap-1 px-3 py-1 rounded-full text-sm font-medium ${badge.className}`}>
                      {badge.icon}
                      <span>{badge.text}</span>
                    </div>
                  )
                })()}
              </div>

              {/* Add Product Button (when editing) */}
              {isEditing && selectedOrder.status === 'pending' && (
                <div className="mb-4">
                  <button
                    onClick={loadAvailableProducts}
                    className="w-full bg-blue-50 border-2 border-blue-200 text-blue-600 py-2 rounded-lg font-bold hover:bg-blue-100 flex items-center justify-center gap-2"
                  >
                    <Plus size={18} />
                    إضافة منتج جديد
                  </button>
                </div>
              )}

              {/* Paiement de la commande : état, payé, reste, prochaine échéance */}
              {(() => {
                const info = payInfoMap.get(selectedOrder.id)
                return (
                  <div className="mb-4 bg-gray-50 border rounded-xl p-3">
                    <h3 className="font-bold text-gray-800 mb-2 flex items-center gap-1">
                      <Wallet size={16} /> الأداء
                    </h3>
                    {info ? (
                      <>
                        {renderPayInfo(info, true, balances.get(selectedOrder.id)?.lastPaid)}
                        <div className="grid grid-cols-3 gap-2 mt-3 text-center text-xs">
                          <div className="bg-white rounded-lg border p-2">
                            <p className="text-gray-500">المجموع</p>
                            <p className="font-bold text-gray-800">{(Number(selectedOrder.total_amount) || 0).toFixed(2)}</p>
                          </div>
                          <div className="bg-white rounded-lg border p-2">
                            <p className="text-gray-500">المدفوع</p>
                            <p className="font-bold text-green-700">{info.paid.toFixed(2)}</p>
                          </div>
                          <div className="bg-white rounded-lg border p-2">
                            <p className="text-gray-500">الباقي</p>
                            <p className={`font-bold ${info.remaining > 0.009 ? 'text-red-600' : 'text-gray-700'}`}>{info.remaining.toFixed(2)}</p>
                          </div>
                        </div>
                      </>
                    ) : (
                      <p className="text-xs text-gray-500">
                        {isSoldStatus(selectedOrder.status) ? 'معلومات الأداء غير متوفرة' : 'لم يتم تسليم الطلب بعد : لا يوجد أداء'}
                        {!isSoldStatus(selectedOrder.status) && (selectedOrder as any).debt_due_date && ` · تاريخ الدفع المتوقع: ${dayLabel((selectedOrder as any).debt_due_date)}`}
                      </p>
                    )}
                    {canCollect(selectedOrder) && !isEditing && (
                      <button
                        type="button"
                        onClick={() => { setShowOrderModal(false); setPayingOrder(selectedOrder) }}
                        className="mt-3 w-full flex items-center justify-center gap-2 bg-green-600 text-white hover:bg-green-700 rounded-lg py-2 text-sm font-bold"
                      >
                        <Wallet size={16} /> تحصيل
                      </button>
                    )}
                  </div>
                )
              })()}

              {/* Order Items */}
              <h3 className="font-bold text-gray-800 mb-3">منتجات الطلب</h3>
              {loadingItems ? (
                <div className="text-center py-4 text-gray-500">جاري التحميل...</div>
              ) : (
                <div className="space-y-3">
                  {(isEditing ? editedItems : orderItems).map((item) => (
                    <div key={item.id} className="flex items-center gap-3 bg-gray-50 rounded-lg p-3">
                      {/* Product Image */}
                      <div className="w-14 h-14 bg-white rounded-lg flex items-center justify-center flex-shrink-0 overflow-hidden border">
                        {item.products?.image_url ? (
                          <img src={item.products.image_url} alt={item.products.name_ar} className="w-full h-full object-contain" />
                        ) : (
                          <Package size={20} className="text-gray-300" />
                        )}
                      </div>
                      
                      {/* Product Info */}
                      <div className="flex-1 min-w-0">
                        <p className="font-semibold text-sm text-gray-800 truncate">{item.products?.name_ar || 'منتج'}</p>
                        <p className="text-xs text-gray-500">{item.unit_price.toFixed(2)} MAD / {unitLabel(item.unit_type || 'unit')}</p>
                      </div>
                      
                      {/* Quantity Controls (if editing) */}
                      {isEditing && selectedOrder.status === 'pending' ? (
                        <div className="flex items-center gap-1">
                          <button
                            onClick={() => removeItem(item.id)}
                            className="w-7 h-7 bg-red-200 text-red-700 rounded hover:bg-red-300 flex items-center justify-center"
                          >
                            <Trash2 size={12} />
                          </button>
                          <button
                            onClick={() => updateItemQuantity(item.id, item.quantity - 1)}
                            className="w-7 h-7 bg-red-100 text-red-600 rounded hover:bg-red-200 flex items-center justify-center text-sm font-bold"
                          >
                            -
                          </button>
                          <span className="w-8 text-center font-bold text-sm">{item.quantity}</span>
                          <button
                            onClick={() => updateItemQuantity(item.id, item.quantity + 1)}
                            className="w-7 h-7 bg-green-100 text-green-600 rounded hover:bg-green-200 flex items-center justify-center text-sm font-bold"
                          >
                            +
                          </button>
                        </div>
                      ) : (
                        <div className="text-left">
                          <p className="font-bold text-sm">× {item.quantity} {unitLabel(item.unit_type || 'unit')}</p>
                          <p className="text-xs text-green-600">{item.line_total.toFixed(0)} DH</p>
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}

              {/* Total */}
              <div className="border-t mt-4 pt-4">
                <div className="flex justify-between items-center">
                  <span className="font-bold text-gray-800">المجموع</span>
                  <span className="text-2xl font-bold text-green-600">
                    {(isEditing ? editedItems : orderItems).reduce((sum, item) => sum + item.line_total, 0).toFixed(2)} MAD
                  </span>
                </div>
              </div>

              {/* Dates */}
              <div className="text-sm text-gray-500 mt-4 pt-4 border-t">
                <p>تاريخ الطلب: {new Date(selectedOrder.order_date).toLocaleDateString('ar-MA')}</p>
                <p>تاريخ الإنشاء: {new Date(selectedOrder.created_at).toLocaleDateString('ar-MA')}</p>
              </div>
            </div>

            {/* Modal Actions */}
            <div className="p-4 border-t flex gap-2">
              {selectedOrder.status === 'pending' && (
                <>
                  {isEditing ? (
                    <>
                      <button
                        onClick={() => {
                          setIsEditing(false)
                          setEditedItems(orderItems)
                        }}
                        className="flex-1 bg-gray-200 text-gray-700 py-3 rounded-lg font-bold hover:bg-gray-300"
                      >
                        إلغاء
                      </button>
                      <button
                        onClick={saveOrderChanges}
                        className="flex-1 bg-green-600 text-white py-3 rounded-lg font-bold hover:bg-green-700 flex items-center justify-center gap-2"
                      >
                        <Save size={18} />
                        حفظ
                      </button>
                    </>
                  ) : (
                    <>
                      <button
                        onClick={deleteOrder}
                        className="bg-red-100 text-red-600 px-4 py-3 rounded-lg font-bold hover:bg-red-200"
                      >
                        <Trash2 size={18} />
                      </button>
                      <button
                        onClick={() => setIsEditing(true)}
                        className="flex-1 bg-orange-600 text-white py-3 rounded-lg font-bold hover:bg-orange-700 flex items-center justify-center gap-2"
                      >
                        <Edit2 size={18} />
                        تعديل
                      </button>
                    </>
                  )}
                </>
              )}
              <button
                onClick={() => setShowOrderModal(false)}
                className="flex-1 bg-gray-100 text-gray-700 py-3 rounded-lg font-bold hover:bg-gray-200"
              >
                إغلاق
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Product Selector Modal */}
      {showProductSelector && (
        <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-[60] p-4">
          <div className="bg-white rounded-xl w-full max-w-lg max-h-[80vh] overflow-hidden flex flex-col">
            <div className="bg-gradient-to-r from-blue-600 to-blue-700 text-white p-4">
              <div className="flex items-center justify-between">
                <h2 className="text-lg font-bold">إضافة منتج للطلب</h2>
                <button 
                  onClick={() => setShowProductSelector(false)}
                  className="p-2 hover:bg-white/20 rounded-lg"
                >
                  <X size={20} />
                </button>
              </div>
            </div>

            {/* Recherche produit (nom ou code), toujours visible en haut */}
            <div className="p-3 border-b bg-white">
              <div className="relative">
                <Search size={18} className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-400" />
                <input
                  type="search"
                  autoFocus
                  value={productSearch}
                  onChange={(e) => setProductSearch(e.target.value)}
                  placeholder="البحث عن منتج بالاسم أو الرمز..."
                  className="w-full pr-10 pl-10 py-2.5 border rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500 text-sm"
                />
                {productSearch && (
                  <button
                    type="button"
                    onClick={() => setProductSearch('')}
                    className="absolute left-2 top-1/2 -translate-y-1/2 p-1 text-gray-400 hover:text-gray-600"
                    aria-label="مسح البحث"
                  >
                    <X size={16} />
                  </button>
                )}
              </div>
            </div>

            <div className="flex-1 overflow-y-auto p-4">
              {(() => {
                const q = normalizeSearch(productSearch)
                const shownProducts = q
                  ? availableProducts.filter((p) => searchMatches(q, p.name_ar, p.sku, (p as any).barcode))
                  : availableProducts
                return loadingProducts ? (
                <div className="text-center py-8 text-gray-500">جاري التحميل...</div>
              ) : shownProducts.length === 0 ? (
                <div className="text-center py-8 text-gray-500">
                  {q ? 'لا توجد نتائج لهذا البحث' : 'لا توجد منتجات متاحة'}
                </div>
              ) : (
                <div className="space-y-2">
                  {shownProducts.map((product) => (
                    <button
                      key={product.id}
                      onClick={() => addProductToOrder(product)}
                      className="w-full flex items-center gap-3 bg-gray-50 hover:bg-blue-50 p-3 rounded-lg transition-colors text-right"
                    >
                      <div className="w-12 h-12 bg-white rounded-lg flex items-center justify-center flex-shrink-0 overflow-hidden border">
                        {product.image_url ? (
                          <img src={product.image_url} alt={product.name_ar} className="w-full h-full object-contain" />
                        ) : (
                          <Package size={20} className="text-gray-300" />
                        )}
                      </div>
                      <div className="flex-1 min-w-0">
                        <p className="font-semibold text-sm text-gray-800 truncate">{product.name_ar}</p>
                        <p className="text-xs text-blue-600">اضغط للإضافة</p>
                      </div>
                      <Plus size={20} className="text-blue-600" />
                    </button>
                  ))}
                </div>
              )
              })()}
            </div>
          </div>
        </div>
      )}
      </div>
    </CommercialLayout>
  )
}
