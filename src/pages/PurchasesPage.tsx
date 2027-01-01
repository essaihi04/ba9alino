import { useEffect, useMemo, useRef, useState } from 'react'
import { usePageState } from '../lib/pageState'
import DeleteSalesModal, { MAX_DELETE } from '../components/DeleteSalesModal'
import { Search, Plus, Package, CheckCircle, Truck, AlertCircle, Trash2, X, ShoppingCart, CreditCard, Edit, Eye, UserRound } from 'lucide-react'
import { supabase } from '../lib/supabase'
import { useLiveSync } from '../lib/useLiveSync'
import PhoneFilterToggle from '../components/PhoneFilterToggle'
import { todayLocal as paymentToday } from '../lib/paymentMeta'
import { useAuthStore } from '../store/auth'
import { useInputPad } from '../components/useInputPad'
import SubmitButton from '../components/SubmitButton'
import PurchaseLineForm from '../components/PurchaseLineForm'
import { readPurchaseSetup, savePurchaseSetup } from '../lib/purchaseSetup'
import PurchaseHistory, { buildPurchaseLines, lastPurchasesOf } from '../components/PurchaseHistory'
import { normalizeSearch, searchMatches } from '../utils/searchNormalize'
import {
  UNIT_TYPE_LABELS,
  getRememberedPurchaseUnit,
  normalizeRememberedUnit,
  purchaseBaseQuantity,
  purchaseVariantFactors,
  rememberPurchaseUnit,
  isPackUnit,
  type UnitType,
} from '../utils/units'
import { suggestPurchaseUnit, type ProductSize } from '../utils/purchaseSuggest'
import { syncReferenceStock, purchaseStockLines } from '../lib/stockMovements'
import {
  parsePurchaseConfig,
  getApplicableTier,
  tierTotalReduction,
  lineBaseQty,
  tierLabel,
  type DiscountTier,
  type SupplierPurchaseConfig,
} from '../utils/purchaseDiscount'

interface Supplier {
  id: string
  name_ar: string
  name_en?: string
  contact_person: string
  email: string
  phone: string
  address: string
  purchase_config?: SupplierPurchaseConfig
  created_at?: string
}

interface Product {
  id: string
  name_ar: string
  sku: string
  stock: number
  cost_price?: number
  purchase_setup?: unknown
  price_a: number
  category_id?: string
  image_url?: string
}

interface Category {
  id: string
  name_ar: string
}

interface Warehouse {
  id: string
  name: string
  is_active: boolean
}

interface ProductPrimaryVariant {
  id: string
  product_id: string
  variant_name: string
  barcode?: string
  is_default?: boolean
  is_active?: boolean
}

interface PurchaseLineItem {
  product_id: string
  primary_variant_id?: string
  primary_variant_name?: string
  product_name_ar: string
  product_sku: string
  quantity: number
  unit_price: number
  line_total: number
  unit_type?: UnitType
  units_per_carton?: number | null
  weight_per_unit?: number | null
  base_quantity?: number
  packaging_mode?: 'none' | 'carton' | 'sachet'
}

interface Purchase {
  id: string
  purchase_number: string
  supplier_id: string
  supplier?: Supplier
  warehouse_id?: string
  purchase_date: string
  status: 'pending' | 'received' | 'cancelled'
  items: PurchaseLineItem[]
  subtotal: number
  tax_rate: number
  tax_amount: number
  total_amount: number
  payment_type: 'cash' | 'credit' | 'transfer' | 'check'
  payment_status: 'paid' | 'partial' | 'pending'
  paid_amount: number
  remaining_amount: number
  bank_name?: string
  check_number?: string
  check_date?: string
  check_deposit_date?: string
  credit_due_date?: string
  notes?: string
  /** Chauffeur et matricule du véhicule de livraison (facultatifs) */
  driver_name?: string | null
  vehicle_plate?: string | null
  created_at?: string
}

export default function PurchasesPage() {
  const inputPad = useInputPad()
  const [purchases, setPurchases] = useState<Purchase[]>([])
  const [products, setProducts] = useState<Product[]>([])
  const [primaryVariantsByProductId, setPrimaryVariantsByProductId] = useState<Record<string, ProductPrimaryVariant[]>>({})
  const [categories, setCategories] = useState<Category[]>([])
  const [warehouses, setWarehouses] = useState<Warehouse[]>([])
  const [suppliers, setSuppliers] = useState<Supplier[]>([])
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [searchTerm, setSearchTerm] = usePageState('searchTerm', '')
  // Filtres de la liste des achats
  const [filterSupplier, setFilterSupplier] = usePageState('filterSupplier', '')
  const [filterPayStatus, setFilterPayStatus] = usePageState<'' | 'paid' | 'partial' | 'pending' | 'cancelled'>('filterPayStatus', '')
  const [filterPayType, setFilterPayType] = usePageState<'' | 'cash' | 'credit' | 'transfer' | 'check'>('filterPayType', '')
  const [filterWarehouse, setFilterWarehouse] = usePageState('filterWarehouse', '')
  const [filterFrom, setFilterFrom] = usePageState('filterFrom', '')
  const [filterTo, setFilterTo] = usePageState('filterTo', '')
  const [filterOverdue, setFilterOverdue] = usePageState('filterOverdue', false)
  const [phoneFilters, setPhoneFilters] = useState(false)
  // Onglets : factures d'achat / historique d'achat par produit
  const [pageTab, setPageTab] = usePageState<'invoices' | 'history'>('pageTab', 'invoices')
  // Toutes les lignes d'achat (historique + rappel du dernier prix)
  const purchaseLines = useMemo(() => buildPurchaseLines(purchases as any[]), [purchases])
  const [showCreatePurchaseModal, setShowCreatePurchaseModal] = useState(false)
  const [selectedCategory, setSelectedCategory] = useState<string | null>(null)
  const [purchaseVisibleCount, setPurchaseVisibleCount] = useState(120)
  const [purchaseItems, setPurchaseItems] = useState<PurchaseLineItem[]>([])
  const [purchaseProductQuery, setPurchaseProductQuery] = useState('')
  const [purchaseProductLookupLoading, setPurchaseProductLookupLoading] = useState(false)
  const [showEditModal, setShowEditModal] = useState(false)
  const [editingItem, setEditingItem] = useState<PurchaseLineItem | null>(null)
  const [editingItemIndex, setEditingItemIndex] = useState<number | null>(null)
  const [editPrimaryVariantId, setEditPrimaryVariantId] = useState<string>('')
  // Proposition automatique affichée dans le popup de ligne (nouveau produit uniquement)
  const [editSuggestion, setEditSuggestion] = useState<{ source: 'history' | 'auto'; reason: string } | null>(null)
  const [editSizeHint, setEditSizeHint] = useState<ProductSize | null>(null)
  const [editForm, setEditForm] = useState({
    quantity: 1,
    unit_price: 0,
    unit_type: 'kilo' as UnitType,
    units_per_carton: 1 as number | null,
    weight_per_unit: 1 as number | null,
    packaging_mode: 'none' as 'none' | 'carton' | 'sachet',
  })
  const [showPaymentModal, setShowPaymentModal] = useState(false)
  const [selectedPurchase, setSelectedPurchase] = useState<Purchase | null>(null)
  const [paymentForm, setPaymentForm] = useState({
    amount: '',
    payment_method: 'cash' as 'cash' | 'transfer' | 'check',
    payment_date: paymentToday(),
    received_by: '',
    paid_by: '',
    notes: ''
  })
  // Historique des paiements de l'achat ouvert (suivi des paiements partiels)
  const [paymentHistory, setPaymentHistory] = useState<any[]>([])
  const [paymentHistoryLoading, setPaymentHistoryLoading] = useState(false)
  const authUser = useAuthStore(s => s.user)
  const currentUserName = String(authUser?.user_metadata?.name || authUser?.user_metadata?.full_name || authUser?.email || '')
  const [showEditPurchaseModal, setShowEditPurchaseModal] = useState(false)
  const [editingPurchase, setEditingPurchase] = useState<Purchase | null>(null)
  const editingPurchaseIdRef = useRef<string | null>(null)
  editingPurchaseIdRef.current = editingPurchase?.id || null
  const [editPurchaseItems, setEditPurchaseItems] = useState<PurchaseLineItem[]>([])
  const [showConfirmPurchaseModal, setShowConfirmPurchaseModal] = useState(false)
  const purchaseSearchInputRef = useRef<HTMLInputElement>(null)
  // Recherche fournisseur (combobox)
  const [supplierSearch, setSupplierSearch] = useState('')
  const [showSupplierDropdown, setShowSupplierDropdown] = useState(false)
  const supplierBoxRef = useRef<HTMLDivElement>(null)
  
  // Formulaire d'achat
  const [purchaseForm, setPurchaseForm] = useState({
    supplier_id: '',
    warehouse_id: '',
    purchase_date: new Date().toISOString().split('T')[0],
    status: 'received' as 'pending' | 'received' | 'cancelled',
    tax_rate: '0',
    payment_type: 'cash' as 'cash' | 'credit' | 'transfer' | 'check',
    paid_amount: '',
    received_by: '',
    bank_name: '',
    check_number: '',
    check_date: '',
    check_deposit_date: '',
    credit_due_date: '',
    notes: '',
    driver_name: '',
    vehicle_plate: '',
    transport_enabled: false
  })

  // Cumul mensuel des quantités déjà achetées chez le fournisseur (avant l'achat courant)
  // et achats du mois (pour la régularisation rétroactive).
  const [monthlyBaseQtyBefore, setMonthlyBaseQtyBefore] = useState(0)
  const [monthlyPurchasesOfSupplier, setMonthlyPurchasesOfSupplier] = useState<any[]>([])

  useEffect(() => {
    loadPurchases()
    loadCategories()
    loadWarehouses()
    loadSuppliers()
  }, [])

  // --- Brouillon d'achat en cours : survit à la fermeture de l'app ---
  const PURCHASE_DRAFT_KEY = 'purchase_draft'
  const purchaseRestoredRef = useRef(false)
  const purchaseDraftReadyRef = useRef(false)

  // Restaurer l'achat en cours au chargement (rouvre la modale + articles + form)
  useEffect(() => {
    if (purchaseRestoredRef.current) return
    purchaseRestoredRef.current = true
    try {
      const raw = localStorage.getItem(PURCHASE_DRAFT_KEY)
      if (raw) {
        const draft = JSON.parse(raw)
        if (Array.isArray(draft.items) && draft.items.length > 0) {
          setPurchaseItems(draft.items)
          if (draft.form) setPurchaseForm(draft.form)
          if (typeof draft.supplierSearch === 'string') setSupplierSearch(draft.supplierSearch)
          setShowCreatePurchaseModal(true)
        }
      }
    } catch {}
    purchaseDraftReadyRef.current = true
  }, [])

  // Sauvegarde auto de l'achat en cours (articles + formulaire)
  useEffect(() => {
    if (!purchaseDraftReadyRef.current) return
    try {
      if (showCreatePurchaseModal && purchaseItems.length > 0) {
        localStorage.setItem(
          PURCHASE_DRAFT_KEY,
          JSON.stringify({
            items: purchaseItems,
            form: purchaseForm,
            supplierSearch,
            ts: Date.now(),
          })
        )
      } else {
        localStorage.removeItem(PURCHASE_DRAFT_KEY)
      }
    } catch {}
  }, [showCreatePurchaseModal, purchaseItems, purchaseForm, supplierSearch])

  useEffect(() => {
    if (!showCreatePurchaseModal) return
    // Recharger les produits à chaque ouverture du modal pour inclure les produits récemment ajoutés
    loadProducts()
    loadCategories()
    setTimeout(() => {
      try {
        purchaseSearchInputRef.current?.focus()
      } catch {
        // ignore
      }
    }, 50)
  }, [showCreatePurchaseModal])

  // Fermer le dropdown fournisseur au clic extérieur
  useEffect(() => {
    if (!showSupplierDropdown) return
    const handleClickOutside = (e: MouseEvent) => {
      if (supplierBoxRef.current && !supplierBoxRef.current.contains(e.target as Node)) {
        setShowSupplierDropdown(false)
      }
    }
    document.addEventListener('mousedown', handleClickOutside)
    return () => document.removeEventListener('mousedown', handleClickOutside)
  }, [showSupplierDropdown])

  // Recharger le cumul mensuel + initialiser le transport quand le fournisseur change
  useEffect(() => {
    const sup = suppliers.find(s => s.id === purchaseForm.supplier_id)
    const cfg = parsePurchaseConfig(sup?.purchase_config)
    loadSupplierMonthlyQty(purchaseForm.supplier_id)
    // Transport activé par défaut si un taux est configuré
    setPurchaseForm(prev => ({ ...prev, transport_enabled: (cfg.transport_rate || 0) > 0 }))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [purchaseForm.supplier_id, suppliers])

  // Changement fait ailleurs (autre PC, téléphone) : la liste suit toute seule
  useLiveSync(['purchases', 'purchase_payments', 'suppliers'], () => { loadPurchases(true); loadSuppliers() })

  const loadPurchases = async (silent = false) => {
    if (!silent) setLoading(true)
    try {
      const { data, error } = await supabase
        .from('purchases')
        .select('*, supplier:suppliers(*)')
        // Les plus récents EN HAUT. Trier d'abord par date d'achat : depuis
        // mai 2026, created_at n'est plus rempli (colonne sans valeur par
        // défaut) et ces achats se retrouvaient TOUT EN BAS de la liste.
        // Même jour : numéro ACH-<horodatage> décroissant.
        .order('purchase_date', { ascending: false })
        .order('purchase_number', { ascending: false })

      if (error) throw error
      setPurchases(data || [])
    } catch (error) {
      console.error('Error loading purchases:', error)
    } finally {
      setLoading(false)
    }
  }

  const loadWarehouses = async () => {
    try {
      // Charger tous les dépôts (actifs ET inactifs) pour ne rien masquer dans le dropdown
      const { data, error } = await supabase
        .from('warehouses')
        .select('id, name, is_active')
        .order('name')

      if (error) throw error

      const list = (data || []) as Warehouse[]
      setWarehouses(list)

      if (!purchaseForm.warehouse_id && list.length > 0) {
        setPurchaseForm(prev => ({ ...prev, warehouse_id: list[0].id }))
      }
    } catch (error) {
      console.error('Error loading warehouses:', error)
    }
  }

  const loadSuppliers = async () => {
    try {
      const { data, error } = await supabase
        .from('suppliers')
        .select('*')
        .order('name_ar')

      if (error) throw error
      setSuppliers(data || [])
    } catch (error) {
      console.error('Error loading suppliers:', error)
    }
  }

  // Somme des quantités de base (kg) de tous les achats du fournisseur sur le mois courant,
  // en excluant éventuellement un achat (lors d'une édition).
  const sumBaseQtyOfPurchases = (rows: any[], excludeId?: string): number => {
    return rows.reduce((total, row) => {
      if (excludeId && String(row.id) === String(excludeId)) return total
      let items: any[] = []
      try {
        items = Array.isArray(row.items) ? row.items : JSON.parse(row.items || '[]')
      } catch {
        items = []
      }
      return total + items.reduce((s, it) => s + lineBaseQty(it), 0)
    }, 0)
  }

  const loadSupplierMonthlyQty = async (supplierId: string, excludeId?: string) => {
    if (!supplierId) {
      setMonthlyBaseQtyBefore(0)
      setMonthlyPurchasesOfSupplier([])
      return
    }
    try {
      const now = new Date()
      const start = new Date(now.getFullYear(), now.getMonth(), 1).toISOString().split('T')[0]
      const end = new Date(now.getFullYear(), now.getMonth() + 1, 0).toISOString().split('T')[0]
      const { data, error } = await supabase
        .from('purchases')
        .select('id, items, purchase_date, status')
        .eq('supplier_id', supplierId)
        .gte('purchase_date', start)
        .lte('purchase_date', end)
      if (error) throw error
      const rows = (data || []).filter((r: any) => r.status !== 'cancelled')
      setMonthlyPurchasesOfSupplier(rows)
      setMonthlyBaseQtyBefore(sumBaseQtyOfPurchases(rows, excludeId))
    } catch (error) {
      console.warn('Error loading supplier monthly qty:', error)
      setMonthlyBaseQtyBefore(0)
      setMonthlyPurchasesOfSupplier([])
    }
  }

  // Variantes actives (pagination, sans filtre IN = pas de limite d'URL)
  const fetchAllPrimaryVariants = async () => {
    let all: any[] = []
    let pvFrom = 0
    const pvPageSize = 1000
    while (true) {
      const { data: pvPage, error: pvErr } = await supabase
        .from('product_primary_variants')
        .select('id, product_id, variant_name, barcode, is_default, is_active')
        .eq('is_active', true)
        .order('id', { ascending: true })
        .range(pvFrom, pvFrom + pvPageSize - 1)
      if (pvErr) { console.warn('Error loading product primary variants:', pvErr); break }
      if (!pvPage || pvPage.length === 0) break
      all = all.concat(pvPage)
      if (pvPage.length < pvPageSize) break
      pvFrom += pvPageSize
    }
    return all
  }

  const loadProducts = async () => {
    // Variantes demandées EN MÊME TEMPS que les produits (avant : l'une après
    // l'autre, ce qui doublait l'attente à l'ouverture de la fenêtre d'achat)
    const variantsPromise = fetchAllPrimaryVariants()
    try {
      // Pagination complète comme dans POSPage pour charger TOUS les produits
      // purchase_setup : façon d'acheter saisie dans la fiche produit (colonne récente)
      let selectFields = 'id, name_ar, sku, stock, cost_price, price_a, category_id, image_url, purchase_setup'
      let allProducts: any[] = []
      let from = 0
      const pageSize = 1000
      // Pas de plafond de pages : sinon les produits au-delà étaient absents des achats.
      const maxPages = Number.MAX_SAFE_INTEGER

      // Premier essai avec filtre is_active
      let useIsActiveFilter = true
      for (let pageIndex = 0; pageIndex < maxPages; pageIndex += 1) {
        let query = supabase
          .from('products')
          .select(selectFields)
          .order('name_ar')
          // Tiebreaker unique : sans lui, la pagination .range() saute/duplique des
          // produits quand plusieurs ont le même nom (au-delà de 1000 produits).
          .order('id', { ascending: true })
          .range(from, from + pageSize - 1)

        if (useIsActiveFilter) {
          query = query.or('is_active.is.null,is_active.eq.true')
        }

        const { data: page, error: pageError } = await query

        if (pageError) {
          // Si is_active n'existe pas, retenter sans filtre
          const msg = String((pageError as any)?.message || '')
          const code = String((pageError as any)?.code || '')
          if (selectFields.includes('purchase_setup') && msg.includes('purchase_setup')) {
            selectFields = selectFields.replace(', purchase_setup', '')
            allProducts = []
            from = 0
            pageIndex = -1
            continue
          }
          if (useIsActiveFilter && (code === '42703' || msg.toLowerCase().includes('is_active'))) {
            console.warn('is_active column not found, retrying without filter')
            useIsActiveFilter = false
            allProducts = []
            from = 0
            pageIndex = -1
            continue
          }
          throw pageError
        }

        if (!page || page.length === 0) break
        allProducts = allProducts.concat(page)
        if (page.length < pageSize) break
        from += pageSize
      }

      console.log(`📦 PurchasesPage: ${allProducts.length} products loaded`)
      setProducts(allProducts)

      const productIds = allProducts.map(p => p.id)
      if (productIds.length === 0) {
        setPrimaryVariantsByProductId({})
        return
      }

      const allPrimaryVariants = await variantsPromise

      const byProduct: Record<string, ProductPrimaryVariant[]> = {}
      allPrimaryVariants.forEach((v: any) => {
        if (!v?.product_id) return
        const pid = String(v.product_id)
        if (!byProduct[pid]) byProduct[pid] = []
        byProduct[pid].push(v as ProductPrimaryVariant)
      })
      setPrimaryVariantsByProductId(byProduct)
    } catch (error) {
      console.error('Error loading products:', error)
    }
  }

  const loadCategories = async () => {
    try {
      let data: any[] | null = null
      let error: any = null

      const attempt = await supabase
        .from('product_categories')
        .select('*')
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
          .select('*')
          .order('name_ar')

        data = fallback.data as any[]
        error = fallback.error
      }

      if (error) throw error
      setCategories((data || []) as Category[])
    } catch (error) {
      console.error('Error loading categories:', error)
    }
  }

  // Filtrer les produits par catégorie sélectionnée
  const filteredProducts = selectedCategory
    ? products.filter(p => selectedCategory === 'no-family' ? !p.category_id : p.category_id === selectedCategory)
    : products

  const normalizedPurchaseQuery = normalizeSearch(purchaseProductQuery)
  const filteredProductsForPurchase = normalizedPurchaseQuery
    ? filteredProducts.filter(p => {
        const pvs = primaryVariantsByProductId[p.id] || []
        return searchMatches(normalizedPurchaseQuery, p.name_ar, p.sku, ...pvs.map(v => `${v.variant_name || ''} ${v.barcode || ''}`))
      })
    : filteredProducts

  // Une seule carte par produit (comme la page des produits). La variante par défaut
  // est choisie automatiquement dans addProductToInvoice et reste modifiable ensuite.
  const purchaseSelectableItems: Array<{ key: string; product: Product; primaryVariant?: ProductPrimaryVariant }> = filteredProductsForPurchase.map((p) => ({ key: p.id, product: p }))

  // Affichage progressif (performance) : tous les produits restent accessibles via
  // « عرض المزيد » — avant, seuls les 120 premiers étaient visibles sans recherche.
  const purchaseVisibleStep = 120
  const visiblePurchaseSelectableItems = purchaseSelectableItems.slice(0, purchaseVisibleCount)
  const hiddenPurchaseItemsCount = purchaseSelectableItems.length - visiblePurchaseSelectableItems.length

  // Ajouter un produit à la facture
  const calculateBaseQuantity = (form: { quantity: number; unit_type: UnitType; units_per_carton?: number | null; weight_per_unit?: number | null; packaging_mode?: 'none' | 'carton' | 'sachet' }) =>
    purchaseBaseQuantity(form)

  // Dernier conditionnement utilisé pour acheter ce produit : mémoire de l'appareil,
  // sinon la facture d'achat la plus récente qui contient le produit.
  const getLastPurchaseUnit = (productId: string) => {
    // 1. Façon d'acheter enregistrée sur le produit (fiche produit / dernier achat)
    const fromProduct = readPurchaseSetup(products.find(p => p.id === productId)?.purchase_setup)
    if (fromProduct) return fromProduct
    const remembered = getRememberedPurchaseUnit(productId)
    if (remembered) return remembered
    let best: { at: string; line: PurchaseLineItem } | null = null
    for (const purchase of purchases) {
      if (purchase.status === 'cancelled') continue
      const line = parsePurchaseItems(purchase.items).find(i => i.product_id === productId)
      if (!line) continue
      const at = String(purchase.created_at || purchase.purchase_date || '')
      if (!best || at > best.at) best = { at, line }
    }
    return best ? normalizeRememberedUnit(best.line) : null
  }

  const buildPurchaseKey = (productId: string, primaryVariantId?: string | null) => `${productId}:${primaryVariantId || ''}`

  const addProductToInvoice = (product: Product, primaryVariant?: ProductPrimaryVariant, preset?: Partial<PurchaseLineItem>) => {
    const pvs = primaryVariantsByProductId[product.id] || []
    const activePvs = pvs.filter(v => v?.is_active !== false)
    const defaultPv = activePvs.find(v => v.is_default) || activePvs[0]
    const pv = primaryVariant || defaultPv
    const primaryVariantId = pv?.id

    const existingItem = purchaseItems.find(item =>
      buildPurchaseKey(item.product_id, item.primary_variant_id) === buildPurchaseKey(product.id, primaryVariantId)
    )
    
    if (existingItem) {
      // Augmenter la quantité
      const nextItem: PurchaseLineItem = {
        ...existingItem,
        quantity: existingItem.quantity + 1,
        line_total: (existingItem.quantity + 1) * existingItem.unit_price,
        base_quantity: calculateBaseQuantity({
          quantity: existingItem.quantity + 1,
          unit_type: existingItem.unit_type || 'kilo',
          units_per_carton: existingItem.units_per_carton || 1,
          weight_per_unit: existingItem.weight_per_unit || 1,
          packaging_mode: existingItem.packaging_mode || 'none'
        })
      }

      setPurchaseItems(purchaseItems.map(item =>
        buildPurchaseKey(item.product_id, item.primary_variant_id) === buildPurchaseKey(product.id, primaryVariantId)
          ? nextItem
          : item
      ))

      openEditModal(nextItem)
    } else {
      // Ajouter un nouvel item
      // Pré-remplissage : dernier achat du produit, sinon proposition d'après
      // son nom et sa catégorie. Le commerçant peut tout modifier.
      const suggestion = suggestPurchaseUnit(
        {
          name_ar: product.name_ar,
          sku: product.sku,
          category_name: categories.find(c => c.id === product.category_id)?.name_ar,
        },
        getLastPurchaseUnit(product.id)
      )
      const unitPrice = suggestion.unit_price || product.cost_price || product.price_a
      const defaultForm = {
        quantity: 1,
        unit_type: suggestion.unit_type as UnitType,
        units_per_carton: suggestion.units_per_carton as number | null,
        weight_per_unit: suggestion.weight_per_unit as number | null,
        packaging_mode: suggestion.packaging_mode as 'none' | 'carton' | 'sachet'
      }
      const nextItem: PurchaseLineItem = {
        product_id: product.id,
        primary_variant_id: primaryVariantId,
        primary_variant_name: pv?.variant_name,
        product_name_ar: product.name_ar,
        product_sku: product.sku,
        quantity: 1,
        unit_price: unitPrice,
        line_total: unitPrice,
        unit_type: defaultForm.unit_type,
        units_per_carton: defaultForm.units_per_carton,
        weight_per_unit: defaultForm.weight_per_unit,
        packaging_mode: defaultForm.packaging_mode,
        base_quantity: calculateBaseQuantity(defaultForm),
        ...(preset || {})
      }

      setPurchaseItems([
        ...purchaseItems,
        nextItem
      ])

      openEditModal(nextItem, undefined, preset ? undefined : suggestion)
    }
  }

  // Supprimer un produit de la facture
  const removeProductFromInvoice = (productId: string, primaryVariantId?: string) => {
    const key = buildPurchaseKey(productId, primaryVariantId)
    setPurchaseItems(purchaseItems.filter(item => buildPurchaseKey(item.product_id, item.primary_variant_id) !== key))
  }

  const isMissingColumnError = (err: any, column: string) => {
    const msg = String(err?.message || '')
    const hint = String(err?.hint || '')
    const details = String(err?.details || '')
    return msg.includes(column) || hint.includes(column) || details.includes(column)
  }

  const findProductById = async (productId: string): Promise<Product | null> => {
    const local = products.find(p => p.id === productId)
    if (local) return local
    const { data, error } = await supabase
      .from('products')
      .select('id, name_ar, sku, stock, cost_price, price_a, category_id, image_url')
      .eq('id', productId)
      .maybeSingle()
    if (error) return null
    return (data as any) || null
  }

  const scanAddAndOpenEditor = async (raw: string) => {
    const code = String(raw || '').trim()
    if (!code) return
    if (purchaseProductLookupLoading) return

    setPurchaseProductLookupLoading(true)
    try {
      // 1) Primary variant barcode
      {
        const { data, error } = await supabase
          .from('product_primary_variants')
          .select('id, product_id, variant_name, barcode, is_default, is_active')
          .eq('barcode', code)
          .maybeSingle()
        if (!error && data?.id && data?.product_id) {
          const product = await findProductById(String(data.product_id))
          if (product) {
            addProductToInvoice(product, data as any)
            setPurchaseProductQuery('')
            return
          }
        }
      }

      // 2) Product sku/barcode
      {
        const baseSelect = 'id, name_ar, sku, stock, cost_price, price_a, category_id, image_url'
        let prodRes = await supabase
          .from('products')
          .select(`${baseSelect}, barcode`)
          .or(`sku.eq.${code},barcode.eq.${code}`)
          .maybeSingle()
        if (prodRes.error && isMissingColumnError(prodRes.error, 'barcode')) {
          prodRes = await supabase
            .from('products')
            .select(baseSelect)
            .eq('sku', code)
            .maybeSingle()
        }

        if (!prodRes.error && prodRes.data?.id) {
          addProductToInvoice(prodRes.data as any)
          setPurchaseProductQuery('')
          return
        }
      }

      // 3) Packaging variant barcode (product_variants)
      {
        const vRes = await supabase
          .from('product_variants')
          .select('product_id, primary_variant_id, unit_type, quantity_contained')
          .eq('barcode', code)
          .maybeSingle()

        if (vRes.error && isMissingColumnError(vRes.error, 'barcode')) {
          // ignore if schema doesn't have barcode
        } else if (!vRes.error && vRes.data?.product_id) {
          const vData: any = vRes.data
          const product = await findProductById(String(vData.product_id))
          if (product) {
            const primaryVariantId = vData.primary_variant_id ? String(vData.primary_variant_id) : undefined
            const pv = primaryVariantId
              ? (primaryVariantsByProductId[product.id] || []).find(p => p.id === primaryVariantId)
              : undefined

            const rawUnit = String(vData.unit_type || '')
            const unitTypeHint: UnitType = rawUnit === 'carton'
              ? 'carton'
              : rawUnit === 'kilo'
                ? 'kilo'
                : rawUnit === 'litre'
                  ? 'litre'
                  : 'paquet'

            const qtyContained = Number(vData.quantity_contained || 0)
            // Carton et paquet stockent le nombre d'unités dans quantity_contained
            const hasUnitsContained = (unitTypeHint === 'carton' || unitTypeHint === 'paquet') && qtyContained > 1
            const preset: Partial<PurchaseLineItem> = {
              unit_type: unitTypeHint,
              units_per_carton: hasUnitsContained ? Math.round(qtyContained) : null,
              weight_per_unit: null,
              packaging_mode: 'none'
            }

            addProductToInvoice(product, pv, preset)
            setPurchaseProductQuery('')
            return
          }
        }
      }

      alert('❌ لم يتم العثور على منتج بهذا الرمز')
    } catch (e) {
      console.error('Scan add failed:', e)
      alert('❌ حدث خطأ أثناء البحث عن المنتج')
    } finally {
      setPurchaseProductLookupLoading(false)
    }
  }

  
  // Ouvrir le popup d'édition
  const openEditModal = (
    item: PurchaseLineItem,
    index?: number,
    suggestion?: { source: 'history' | 'auto'; reason: string; size: ProductSize | null }
  ) => {
    setEditSuggestion(suggestion ? { source: suggestion.source, reason: suggestion.reason } : null)
    setEditSizeHint(suggestion?.size ?? null)
    setEditingItem(item)
    setEditingItemIndex(typeof index === 'number' ? index : null)
    const pvs = primaryVariantsByProductId[item.product_id] || []
    const defaultPv = pvs.find(v => v.is_default) || pvs[0]
    setEditPrimaryVariantId(String(item.primary_variant_id || defaultPv?.id || ''))
    setEditForm({
      quantity: item.quantity,
      unit_price: item.unit_price,
      unit_type: item.unit_type || 'kilo',
      // Carton / paquet / sac sans contenu connu : on laisse vide pour que le
      // commerçant le saisisse (on ne devine jamais ce nombre).
      units_per_carton: item.units_per_carton ?? (isPackUnit(item.unit_type) ? null : 1),
      weight_per_unit: item.weight_per_unit ?? 1,
      packaging_mode: item.packaging_mode || 'none',
    })
    setShowEditModal(true)
  }

  // Sauvegarder les modifications
  const saveEdit = () => {
    if (!editingItem) return

    const targetUpdater = editingPurchase ? setEditPurchaseItems : setPurchaseItems
    const sourceItems = editingPurchase ? editPurchaseItems : purchaseItems

    // Validation: obliger إدخال عدد pièces والوزن لكل pièce عند الحاجة
    if (editForm.unit_type === 'carton') {
      if (!editForm.units_per_carton || editForm.units_per_carton <= 0) {
        alert('يرجى إدخال عدد pièces في الكرتون')
        return
      }
      if (!editForm.weight_per_unit || editForm.weight_per_unit <= 0) {
        alert('يرجى إدخال وزن/كمية كل pièce داخل الكرتون')
        return
      }
    }

    if ((editForm.unit_type === 'kilo' || editForm.unit_type === 'litre') && editForm.packaging_mode === 'carton') {
      if (!editForm.units_per_carton || editForm.units_per_carton <= 0) {
        alert('يرجى إدخال عدد pièces في الكرتون')
        return
      }
      if (!editForm.weight_per_unit || editForm.weight_per_unit <= 0) {
        alert('يرجى إدخال وزن/كمية كل pièce داخل الكرتون')
        return
      }
    }

    if (editForm.unit_type === 'paquet' || editForm.unit_type === 'sac') {
      if (!editForm.units_per_carton || editForm.units_per_carton <= 0) {
        alert('يرجى إدخال عدد pièces في الباكيت/الكيس')
        return
      }
      if (!editForm.weight_per_unit || editForm.weight_per_unit <= 0) {
        alert('يرجى إدخال الوزن/الكمية لكل pièce')
        return
      }
    }

    if (editForm.packaging_mode === 'sachet' && (!editForm.weight_per_unit || editForm.weight_per_unit <= 0)) {
      alert('يرجى إدخال الوزن/الكمية لكل كيس/ساشي')
      return
    }

    const editingSourceItem = editingPurchase && editingItemIndex !== null
      ? sourceItems[editingItemIndex]
      : editingItem
    const editingVariantToken = editingSourceItem.primary_variant_id || editingSourceItem.primary_variant_name || ''
    const nextVariantToken = editPrimaryVariantId || editingSourceItem.primary_variant_name || ''
    const editingKey = `${editingSourceItem.product_id}:${editingVariantToken}`
    const nextKey = `${editingSourceItem.product_id}:${nextVariantToken}`
    const baseQuantity = calculateBaseQuantity(editForm)

    const nextItem: PurchaseLineItem = {
      ...editingItem,
      primary_variant_id: editPrimaryVariantId || undefined,
      primary_variant_name: (primaryVariantsByProductId[editingItem.product_id] || []).find(v => v.id === editPrimaryVariantId)?.variant_name,
      quantity: editForm.quantity,
      unit_price: editForm.unit_price,
      unit_type: editForm.unit_type,
      units_per_carton: editForm.units_per_carton,
      weight_per_unit: editForm.weight_per_unit,
      packaging_mode: editForm.packaging_mode || 'none',
      base_quantity: baseQuantity,
      line_total: editForm.quantity * editForm.unit_price,
    }

    if (editForm.quantity > 0) rememberPurchaseUnit(editingItem.product_id, editForm)
    setEditSuggestion(null)

    if (editForm.quantity <= 0) {
      if (editingPurchase && editingItemIndex !== null) {
        targetUpdater(sourceItems.filter((_, idx) => idx !== editingItemIndex))
      } else {
        targetUpdater(sourceItems.filter(item => `${item.product_id}:${item.primary_variant_id || ''}` !== editingKey))
      }
    } else if (editingPurchase && editingItemIndex !== null) {
      const collisionIndex = sourceItems.findIndex((item, idx) => {
        const token = item.primary_variant_id || item.primary_variant_name || ''
        return idx !== editingItemIndex && `${item.product_id}:${token}` === nextKey
      })
      if (collisionIndex >= 0) {
        const merged = sourceItems
          .filter((_, idx) => idx !== editingItemIndex)
          .map((item, idx) => {
            if (idx !== collisionIndex) return item
            const mergedQty = (Number(item.quantity) || 0) + (Number(nextItem.quantity) || 0)
            const mergedTotal = mergedQty * (Number(nextItem.unit_price) || 0)
            return {
              ...item,
              ...nextItem,
              quantity: mergedQty,
              line_total: mergedTotal,
              base_quantity: (Number(item.base_quantity) || 0) + (Number(nextItem.base_quantity) || 0),
            }
          })
        targetUpdater(merged)
      } else {
        targetUpdater(sourceItems.map((item, idx) => idx === editingItemIndex ? nextItem : item))
      }
    } else {
      // If primary variant changed and collides with another line, merge
      const hasCollision = editingKey !== nextKey && sourceItems.some(item => {
        const token = item.primary_variant_id || item.primary_variant_name || ''
        return `${item.product_id}:${token}` === nextKey
      })
      if (hasCollision) {
        const merged = sourceItems
          .filter(item => `${item.product_id}:${item.primary_variant_id || ''}` !== editingKey)
          .map(item => {
            if (`${item.product_id}:${item.primary_variant_id || ''}` !== nextKey) return item
            const mergedQty = (Number(item.quantity) || 0) + (Number(nextItem.quantity) || 0)
            const mergedTotal = mergedQty * (Number(nextItem.unit_price) || 0)
            return {
              ...item,
              ...nextItem,
              quantity: mergedQty,
              line_total: mergedTotal,
              base_quantity: (Number(item.base_quantity) || 0) + (Number(nextItem.base_quantity) || 0),
            }
          })
        targetUpdater(merged)
      } else {
        targetUpdater(sourceItems.map(item =>
          `${item.product_id}:${item.primary_variant_id || ''}` === editingKey ? nextItem : item
        ))
      }
    }

    setShowEditModal(false)
    setEditingItem(null)
    setEditingItemIndex(null)
  }

  // Config remise/transport du fournisseur sélectionné
  const selectedSupplier = suppliers.find(s => s.id === purchaseForm.supplier_id)
  const supplierConfig = parsePurchaseConfig(selectedSupplier?.purchase_config)
  const transportRate = supplierConfig.transport_rate || 0

  // Calculer les totaux
  const subtotal = purchaseItems.reduce((sum, item) => sum + item.line_total, 0)

  // Cumul mensuel incluant l'achat courant → palier applicable (remise rétroactive mensuelle)
  const currentPurchaseBaseQty = purchaseItems.reduce((sum, item) => sum + lineBaseQty(item), 0)
  const cumulLive = monthlyBaseQtyBefore + currentPurchaseBaseQty
  const applicableTier: DiscountTier | null = getApplicableTier(cumulLive, supplierConfig.discount_tiers)

  // Remise appliquée aux lignes de l'achat courant
  const discountAmount = tierTotalReduction(applicableTier, purchaseItems)
  const subtotalAfterDiscount = Math.max(0, subtotal - discountAmount)

  // Transport : taux × total des quantités (kg) de l'achat, si activé
  const transportAmount = purchaseForm.transport_enabled ? transportRate * currentPurchaseBaseQty : 0

  const taxRate = parseFloat(purchaseForm.tax_rate) || 0
  const taxAmount = subtotalAfterDiscount * (taxRate / 100)
  const totalAmount = subtotalAfterDiscount + taxAmount + transportAmount

  // Régularisation rétroactive : si l'achat courant fait franchir un palier supérieur à
  // celui déjà appliqué aux achats antérieurs du mois, on calcule l'avoir dû sur ces achats.
  const retroAdjustment = (() => {
    if (!applicableTier || monthlyPurchasesOfSupplier.length === 0) return { amount: 0, count: 0 }
    let amount = 0
    let count = 0
    for (const row of monthlyPurchasesOfSupplier) {
      let items: any[] = []
      try {
        items = Array.isArray(row.items) ? row.items : JSON.parse(row.items || '[]')
      } catch {
        items = []
      }
      if (items.length === 0) continue
      // Remise déjà figée sur cet achat (palier enregistré au moment de l'achat)
      const savedTier = typeof row.applied_tier_min_qty === 'number'
        ? getApplicableTier(row.applied_tier_min_qty, supplierConfig.discount_tiers)
        : null
      const alreadyReduced = tierTotalReduction(savedTier, items)
      const shouldReduce = tierTotalReduction(applicableTier, items)
      const delta = shouldReduce - alreadyReduced
      if (delta > 0.001) {
        amount += delta
        count += 1
      }
    }
    return { amount, count }
  })()

// Backfill: pour chaque achat reçu sans warehouse_id, on l'attribue au premier
  // dépôt (stock 1) et on applique les quantités achetées au stock de ce dépôt.
// Enregistre sur les variantes combien d'unités de stock vaut chaque unité de
  // vente, pour que la caisse retire exactement ce que l'achat a ajouté.
  // Sans la colonne `base_factor` (migration non appliquée), on ne fait rien.
  const syncVariantBaseFactors = async (item: PurchaseLineItem) => {
    const factors = purchaseVariantFactors({ ...item, quantity: Number(item.quantity) || 0 })
    for (const [unitType, factor] of Object.entries(factors)) {
      let q = supabase
        .from('product_variants')
        .update({ base_factor: factor })
        .eq('product_id', item.product_id)
        .eq('unit_type', unitType)
      if (item.primary_variant_id) q = q.eq('primary_variant_id', item.primary_variant_id)
      const { error } = await q
      if (error) {
        console.warn('base_factor sync skipped:', error.message)
        return
      }
    }
  }

  const deleteDerivedKiloVariants = async (productId: string, primaryVariantId?: string) => {
    let query = supabase
      .from('product_variants')
      .select('id')
      .eq('product_id', productId)
      .eq('unit_type', 'kilo')
      .gt('quantity_contained', 0)
      .lt('quantity_contained', 1)
    if (primaryVariantId) query = query.eq('primary_variant_id', primaryVariantId)

    const { data: badKiloVariants, error: selectError } = await query

    if (selectError && isMissingColumnError(selectError, 'primary_variant_id')) {
      const res = await supabase
        .from('product_variants')
        .select('id')
        .eq('product_id', productId)
        .eq('unit_type', 'kilo')
        .gt('quantity_contained', 0)
        .lt('quantity_contained', 1)
      if (res.error) throw res.error
      const ids2 = (res.data || []).map((v: any) => v.id)
      if (ids2.length === 0) return
      const del2 = await supabase.from('product_variants').delete().in('id', ids2)
      if (del2.error) throw del2.error
      return
    }

    if (selectError) throw selectError

    const ids = (badKiloVariants || []).map(v => v.id)
    if (ids.length === 0) return

    const { error: deleteError } = await supabase
      .from('product_variants')
      .delete()
      .in('id', ids)

    if (deleteError) throw deleteError
  }

  // Soumettre l'achat
  const handleSubmitPurchase = async () => {
    if (purchaseItems.length === 0) {
      alert('يرجى إضافة منتجات إلى الفاتورة')
      return
    }

    if (!purchaseForm.supplier_id) {
      alert('يرجى اختيار المورد')
      return
    }

    if (!purchaseForm.warehouse_id) {
      alert('يرجى اختيار المستودع')
      return
    }

    // Afficher le modal de confirmation pour demander date, taxe et type de paiement
    setShowConfirmPurchaseModal(true)
  }

  // Finaliser l'achat après confirmation
  const finalizePurchase = async () => {
    if (saving) return
    setSaving(true)
    try {
      const purchaseNumber = `ACH-${Date.now()}`
      
      // Si paiement en espèce, marquer comme payé automatiquement
      let paidAmount = 0
      let paymentStatus = 'pending'
      
      if (purchaseForm.payment_type === 'cash') {
        paidAmount = totalAmount
        paymentStatus = 'paid'
      } else {
        // Crédit / chèque / virement : seul l'acompte versé maintenant est payé,
        // le reste est une dette suivie (paiements ajoutés ensuite)
        const advance = parseFloat(purchaseForm.paid_amount) || 0
        paidAmount = Math.round(Math.min(Math.max(advance, 0), totalAmount) * 100) / 100
        paymentStatus = paidAmount >= totalAmount - 0.009 ? 'paid' : (paidAmount > 0 ? 'partial' : 'pending')
      }

      const remainingAmount = Math.round(Math.max(0, totalAmount - paidAmount) * 100) / 100

      const purchasePayload: any = {
        purchase_number: purchaseNumber,
        supplier_id: purchaseForm.supplier_id,
        warehouse_id: purchaseForm.warehouse_id || null,
        purchase_date: purchaseForm.purchase_date,
        status: purchaseForm.status,
        items: purchaseItems,
        subtotal,
        discount_amount: discountAmount,
        transport_amount: transportAmount,
        applied_tier_min_qty: applicableTier?.min_qty ?? null,
        monthly_qty_at_save: cumulLive,
        tax_rate: taxRate,
        tax_amount: taxAmount,
        total_amount: totalAmount,
        payment_type: purchaseForm.payment_type,
        paid_amount: paidAmount,
        remaining_amount: remainingAmount,
        payment_status: paymentStatus,
        notes: purchaseForm.notes,
        driver_name: purchaseForm.driver_name.trim() || null,
        vehicle_plate: purchaseForm.vehicle_plate.trim().toUpperCase() || null,
        recorded_by_name: currentUserName || null
      }

      if (purchaseForm.payment_type === 'check') {
        purchasePayload.check_number = purchaseForm.check_number
        purchasePayload.check_date = purchaseForm.check_date || null
        purchasePayload.check_deposit_date = purchaseForm.check_deposit_date || null
      }

      if (purchaseForm.payment_type === 'transfer') {
        purchasePayload.bank_name = purchaseForm.bank_name
      }

      if (purchaseForm.payment_type === 'credit') {
        purchasePayload.credit_due_date = purchaseForm.credit_due_date || null
      }

      let { error } = await supabase
        .from('purchases')
        .insert([purchasePayload])

      // Retry by progressively stripping unknown columns (PGRST204 / 42703)
      if (error) {
        const isMissing = (err: any, col: string) => {
          const msg = String(err?.message || '')
          const code = String(err?.code || '')
          return (code === 'PGRST204' || code === '42703') && msg.includes(`'${col}'`)
        }
        const optionalCols = [
          'warehouse_id',
          'payment_type',
          'paid_amount',
          'remaining_amount',
          'payment_status',
          'check_number',
          'check_date',
          'check_deposit_date',
          'bank_name',
          'credit_due_date',
          'tax_rate',
          'tax_amount',
          'discount_amount',
          'transport_amount',
          'applied_tier_min_qty',
          'monthly_qty_at_save',
          'recorded_by_name',
        ]
        for (const col of optionalCols) {
          if (!error) break
          if (isMissing(error, col) && col in purchasePayload) {
            console.warn(`purchases insert: stripping missing column '${col}' and retrying`)
            delete purchasePayload[col]
            const retry = await supabase.from('purchases').insert([purchasePayload])
            error = retry.error
          }
        }
      }

      if (error) throw error

      // Mémoriser sur chaque produit sa façon d'acheter (unité, contenu, prix)
      for (const item of purchaseItems) {
        if (!item.product_id || !(Number(item.quantity) > 0)) continue
        const setup = normalizeRememberedUnit(item)
        if (setup) await savePurchaseSetup(item.product_id, setup).catch(() => {})
      }

      // Premier paiement dans l'historique (comptant ou acompte), avec le nom
      // de la personne qui l'a reçu
      if (paidAmount > 0) {
        const { data: createdPurchase } = await supabase
          .from('purchases').select('id').eq('purchase_number', purchaseNumber).maybeSingle()
        if (createdPurchase?.id) {
          await recordPurchasePayment({
            purchase_id: createdPurchase.id,
            amount: paidAmount,
            payment_method: purchaseForm.payment_type === 'credit' ? 'cash' : purchaseForm.payment_type,
            payment_date: purchaseForm.purchase_date,
            received_by: purchaseForm.received_by.trim() || null,
            notes: purchaseForm.payment_type === 'cash' ? 'دفع نقدي عند الشراء' : 'تسبيق عند الشراء',
          })
        }
      }

      // Ajouter les produits au stock (stock unifié : warehouse_stock + journal)
      if (purchaseForm.status === 'received' && purchaseForm.warehouse_id) {
        // Coût moyen pondéré, calculé AVANT l'entrée en stock
        for (const item of purchaseItems) {
          if (!item.product_id) continue
          const { data: product } = await supabase
            .from('products')
            .select('stock, cost_price')
            .eq('id', item.product_id)
            .maybeSingle()
          if (!product) continue
          const oldStock = Math.max(0, Number(product.stock) || 0)
          const oldCost = Number(product.cost_price) || 0
          const newStock = oldStock + (Number(item.base_quantity ?? item.quantity ?? 0) || 0)
          const newCost = newStock > 0
            ? ((oldStock * oldCost) + ((Number(item.quantity) || 0) * (Number(item.unit_price) || 0))) / newStock
            : oldCost
          await supabase.from('products').update({ cost_price: newCost }).eq('id', item.product_id)
        }

        const { data: savedPurchase } = await supabase
          .from('purchases').select('id').eq('purchase_number', purchaseNumber).maybeSingle()
        try {
          await syncReferenceStock({
            referenceType: 'purchase',
            referenceId: String(savedPurchase?.id || purchaseNumber),
            type: 'purchase',
            targets: purchaseStockLines(purchaseItems, 'received', purchaseForm.warehouse_id),
            note: purchaseNumber,
          })
        } catch (stockErr: any) {
          alert(`⚠️ تم حفظ الشراء لكن لم يتم تحديث المخزون:
${stockErr?.message || stockErr}`)
        }

        for (const item of purchaseItems) {
          if (!item.product_id || !purchaseForm.warehouse_id) continue
          const baseQuantity = Number(item.base_quantity ?? item.quantity ?? 0) || 0
          const unitPrice = Number(item.unit_price) || 0
          const unitType = item.unit_type || 'kilo'
          const packagingMode = item.packaging_mode || 'none'
          const primaryVariantId = item.primary_variant_id

          // 3) Mettre à jour/Créer la variante correspondant au unit_type
          const baseQtyContained = (unitType === 'kilo' || unitType === 'litre')
            ? 1
            : ((unitType === 'carton' || unitType === 'paquet' || unitType === 'sac')
              ? (item.units_per_carton ?? 1)
              : 1)

          const qtyContained = item.units_per_carton ?? item.weight_per_unit ?? 1

          const baseVariantsQuery = (() => {
            let q = supabase
              .from('product_variants')
              .select('*')
              .eq('product_id', item.product_id)
              .eq('unit_type', unitType)
            if (primaryVariantId) q = q.eq('primary_variant_id', primaryVariantId)
            return q
          })()

          let baseVariantsFinal: any[] | null = null
          {
            const res = await baseVariantsQuery
            if (res.error && primaryVariantId && isMissingColumnError(res.error, 'primary_variant_id')) {
              const res2 = await supabase
                .from('product_variants')
                .select('*')
                .eq('product_id', item.product_id)
                .eq('unit_type', unitType)
              if (res2.error) throw res2.error
              baseVariantsFinal = res2.data
            } else {
              if (res.error) throw res.error
              baseVariantsFinal = res.data
            }
          }

          const existingVariant = (unitType === 'kilo' || unitType === 'litre')
            ? (baseVariantsFinal || []).find((v: any) => !v.quantity_contained || Number(v.quantity_contained) <= 1 || v.variant_name === unitType)
            : (baseVariantsFinal || [])[0]

          const mainVariantStockDelta = (unitType === 'kilo' || unitType === 'litre')
            ? baseQuantity
            : (Number(item.quantity) || 0)

          if (existingVariant?.id) {
            await supabase
              .from('product_variants')
              .update({
                variant_name: existingVariant.variant_name || unitType,
                unit_type: unitType,
                quantity_contained: baseQtyContained || 1,
                purchase_price: unitPrice,
                stock: (existingVariant.stock || 0) + mainVariantStockDelta,
                alert_threshold: existingVariant.alert_threshold ?? 10,
                is_active: true,
              })
              .eq('id', existingVariant.id)
          } else {
            await supabase
              .from('product_variants')
              .insert({
                product_id: item.product_id,
                primary_variant_id: primaryVariantId || null,
                variant_name: unitType,
                unit_type: unitType,
                quantity_contained: baseQtyContained || 1,
                purchase_price: unitPrice,
                price_a: 0,
                price_b: 0,
                price_c: 0,
                price_d: 0,
                price_e: 0,
                stock: mainVariantStockDelta,
                alert_threshold: 10,
                is_active: true,
                is_default: unitType === 'unit',
              })
          }

          // 3bis) Si achat بالكرتون/الباكيت/الكيس، ضمان وجود متغير "وحدة" بتكلفة/مخزون بالوحدة
          if ((unitType === 'carton' || unitType === 'paquet' || unitType === 'sac') && qtyContained > 1) {
            const perUnitCost = qtyContained > 0 ? unitPrice / qtyContained : unitPrice
            const cartonCount = Number(item.quantity) || 0
            let unitVariant: any = null
            {
              let q = supabase
                .from('product_variants')
                .select('*')
                .eq('product_id', item.product_id)
                .eq('unit_type', 'unit')
              if (primaryVariantId) q = q.eq('primary_variant_id', primaryVariantId)
              const res = await q.maybeSingle()
              if (res.error && primaryVariantId && isMissingColumnError(res.error, 'primary_variant_id')) {
                const res2 = await supabase
                  .from('product_variants')
                  .select('*')
                  .eq('product_id', item.product_id)
                  .eq('unit_type', 'unit')
                  .maybeSingle()
                if (res2.error) throw res2.error
                unitVariant = res2.data
              } else {
                if (res.error) throw res.error
                unitVariant = res.data
              }
            }

            if (unitVariant?.id) {
              await supabase
                .from('product_variants')
                .update({
                  variant_name: unitVariant.variant_name || 'pièce',
                  quantity_contained: 1,
                  purchase_price: perUnitCost,
                  stock: (unitVariant.stock || 0) + (cartonCount * qtyContained),
                })
                .eq('id', unitVariant.id)
            } else {
              await supabase
                .from('product_variants')
                .insert({
                  product_id: item.product_id,
                  primary_variant_id: primaryVariantId || null,
                  variant_name: 'pièce',
                  unit_type: 'unit',
                  quantity_contained: 1,
                  purchase_price: perUnitCost,
                  price_a: 0,
                  price_b: 0,
                  price_c: 0,
                  price_d: 0,
                  price_e: 0,
                  stock: cartonCount * qtyContained,
                  alert_threshold: 10,
                  is_active: true,
                  is_default: true,
                })
            }

            await deleteDerivedKiloVariants(item.product_id, primaryVariantId)
          }

          // 3ter) Achat بالكيلو لكن مع تغليف كرتون => إنشاء/تحديث متغير كرتون + وحدة مشتقة
          if ((unitType === 'kilo' || unitType === 'litre') && packagingMode === 'carton' && item.units_per_carton && item.weight_per_unit) {
            const unitsPerCarton = Number(item.units_per_carton) || 1
            const weightPerUnit = Number(item.weight_per_unit) || 1
            const cartonWeight = unitsPerCarton * weightPerUnit
            const cartonCount = cartonWeight > 0 ? baseQuantity / cartonWeight : 0
            const perCartonPrice = cartonWeight > 0 ? unitPrice * cartonWeight : unitPrice
            const perUnitPrice = unitPrice * weightPerUnit

            // carton variant
            let cartonVariant: any = null
            {
              let q = supabase
                .from('product_variants')
                .select('*')
                .eq('product_id', item.product_id)
                .eq('unit_type', 'carton')
              if (primaryVariantId) q = q.eq('primary_variant_id', primaryVariantId)
              const res = await q.maybeSingle()
              if (res.error && primaryVariantId && isMissingColumnError(res.error, 'primary_variant_id')) {
                const res2 = await supabase
                  .from('product_variants')
                  .select('*')
                  .eq('product_id', item.product_id)
                  .eq('unit_type', 'carton')
                  .maybeSingle()
                if (res2.error) throw res2.error
                cartonVariant = res2.data
              } else {
                if (res.error) throw res.error
                cartonVariant = res.data
              }
            }

            if (cartonVariant?.id) {
              await supabase
                .from('product_variants')
                .update({
                  purchase_price: perCartonPrice,
                  quantity_contained: unitsPerCarton,
                  stock: (cartonVariant.stock || 0) + cartonCount,
                })
                .eq('id', cartonVariant.id)
            } else {
              await supabase
                .from('product_variants')
                .insert({
                  product_id: item.product_id,
                  primary_variant_id: primaryVariantId || null,
                  variant_name: 'كرتون',
                  unit_type: 'carton',
                  quantity_contained: unitsPerCarton,
                  purchase_price: perCartonPrice,
                  price_a: 0,
                  price_b: 0,
                  price_c: 0,
                  price_d: 0,
                  price_e: 0,
                  stock: cartonCount,
                  alert_threshold: 10,
                  is_active: true,
                  is_default: false,
                })
            }

            // derived kilo variant (named by weight) instead of unit
            await deleteDerivedKiloVariants(item.product_id, primaryVariantId)

            const unitPieces = weightPerUnit > 0 ? (baseQuantity / weightPerUnit) : 0
            let unitVariant: any = null
            {
              let q = supabase
                .from('product_variants')
                .select('*')
                .eq('product_id', item.product_id)
                .eq('unit_type', 'unit')
              if (primaryVariantId) q = q.eq('primary_variant_id', primaryVariantId)
              const res = await q.maybeSingle()
              if (res.error && primaryVariantId && isMissingColumnError(res.error, 'primary_variant_id')) {
                const res2 = await supabase
                  .from('product_variants')
                  .select('*')
                  .eq('product_id', item.product_id)
                  .eq('unit_type', 'unit')
                  .maybeSingle()
                if (res2.error) throw res2.error
                unitVariant = res2.data
              } else {
                if (res.error) throw res.error
                unitVariant = res.data
              }
            }

            if (unitVariant?.id) {
              await supabase
                .from('product_variants')
                .update({
                  variant_name: unitVariant.variant_name || 'pièce',
                  quantity_contained: 1,
                  purchase_price: perUnitPrice,
                  stock: (unitVariant.stock || 0) + unitPieces,
                })
                .eq('id', unitVariant.id)
            } else {
              await supabase
                .from('product_variants')
                .insert({
                  product_id: item.product_id,
                  primary_variant_id: primaryVariantId || null,
                  variant_name: 'pièce',
                  unit_type: 'unit',
                  quantity_contained: 1,
                  purchase_price: perUnitPrice,
                  price_a: 0,
                  price_b: 0,
                  price_c: 0,
                  price_d: 0,
                  price_e: 0,
                  stock: unitPieces,
                  alert_threshold: 10,
                  is_active: true,
                  is_default: false,
                })
            }
          }

          await syncVariantBaseFactors(item)
        }
      }

      // Réinitialiser le formulaire
      setPurchaseForm({
        supplier_id: '',
        warehouse_id: warehouses.length > 0 ? warehouses[0].id : '',
        purchase_date: new Date().toISOString().split('T')[0],
        status: 'received',
        tax_rate: '0',
        payment_type: 'cash',
        paid_amount: '',
        received_by: '',
        bank_name: '',
        check_number: '',
        check_date: '',
        check_deposit_date: '',
        credit_due_date: '',
        notes: '',
        driver_name: '',
        vehicle_plate: '',
        transport_enabled: false
      })
      await loadPurchases()
      await loadProducts() // Recharger les produits pour mettre à jour les stocks

      setShowCreatePurchaseModal(false)
      setShowConfirmPurchaseModal(false)
      setPurchaseItems([])
      setSelectedCategory(null)
    } catch (error) {
      console.error('Error creating purchase:', error)
      alert('❌ حدث خطأ أثناء إنشاء الفاتورة')
    } finally {
      setSaving(false)
    }
  }

  // Fonctions pour gérer les paiements
  // Enregistre une ligne d'historique (colonnes récentes retirées si la
  // migration n'est pas encore passée)
  const recordPurchasePayment = async (row: Record<string, any>) => {
    let payload: Record<string, any> = { ...row, created_by: currentUserName || null }
    for (let i = 0; i < 3; i++) {
      const { error } = await supabase.from('purchase_payments').insert(payload)
      if (!error) return true
      const msg = String(error.message || '')
      const missing = ['received_by', 'created_by', 'paid_by_name'].find(c => msg.includes(`'${c}'`) || msg.includes(`"${c}"`))
      if (!missing) {
        console.warn('purchase_payments insert failed', error)
        return false
      }
      const { [missing]: _drop, ...rest } = payload
      payload = rest
    }
    return false
  }

  const loadPaymentHistory = async (purchaseId: string) => {
    setPaymentHistoryLoading(true)
    try {
      const { data, error } = await supabase
        .from('purchase_payments')
        .select('*')
        .eq('purchase_id', purchaseId)
        .order('payment_date', { ascending: true })
        .order('created_at', { ascending: true })
      setPaymentHistory(error ? [] : (data || []))
    } finally {
      setPaymentHistoryLoading(false)
    }
  }

  const openPaymentModal = (purchase: Purchase) => {
    setSelectedPurchase(purchase)
    const remaining = Math.max(0, (Number(purchase.total_amount) || 0) - (Number(purchase.paid_amount) || 0))
    setPaymentForm({
      amount: remaining > 0.009 ? remaining.toFixed(2) : '',
      payment_method: 'cash',
      payment_date: paymentToday(),
      received_by: '',
      paid_by: '',
      notes: ''
    })
    setPaymentHistory([])
    setShowPaymentModal(true)
    loadPaymentHistory(purchase.id)
  }

  // Supprimer un paiement saisi par erreur : le payé de l'achat est réduit d'autant
  const handleDeletePurchasePayment = async (payment: any) => {
    if (!selectedPurchase) return
    if (!confirm(`حذف هذه الدفعة (${Number(payment.amount || 0).toFixed(2)} MAD)؟`)) return
    setSaving(true)
    try {
      const { error: delErr } = await supabase.from('purchase_payments').delete().eq('id', payment.id)
      if (delErr) throw delErr
      const total = Number(selectedPurchase.total_amount) || 0
      const newPaid = Math.round(Math.max(0, (Number(selectedPurchase.paid_amount) || 0) - (Number(payment.amount) || 0)) * 100) / 100
      const newRemaining = Math.round(Math.max(0, total - newPaid) * 100) / 100
      const newStatus = newRemaining <= 0.009 ? 'paid' : (newPaid > 0 ? 'partial' : 'pending')
      await supabase.from('purchases')
        .update({ paid_amount: newPaid, remaining_amount: newRemaining, payment_status: newStatus })
        .eq('id', selectedPurchase.id)
      setSelectedPurchase({ ...selectedPurchase, paid_amount: newPaid, remaining_amount: newRemaining, payment_status: newStatus as any })
      await loadPaymentHistory(selectedPurchase.id)
      await loadPurchases()
    } catch (e) {
      console.error('Error deleting purchase payment:', e)
      alert('❌ تعذر حذف الدفعة')
    } finally {
      setSaving(false)
    }
  }

  const handleAddPayment = async () => {
    if (!selectedPurchase || !paymentForm.amount) return
    if (saving) return
    const amount = Math.round((parseFloat(paymentForm.amount) || 0) * 100) / 100
    const remainingBefore = Math.max(0, (Number(selectedPurchase.total_amount) || 0) - (Number(selectedPurchase.paid_amount) || 0))
    if (amount <= 0) { alert('❌ أدخل مبلغا صحيحا'); return }
    if (amount > remainingBefore + 0.009) { alert(`❌ المبلغ أكبر من المتبقي (${remainingBefore.toFixed(2)} MAD)`); return }
    if (!paymentForm.received_by.trim()) { alert('❌ أدخل اسم مستلم الدفعة'); return }
    setSaving(true)
    try {
      const newPaidAmount = Math.round(((Number(selectedPurchase.paid_amount) || 0) + amount) * 100) / 100
      const newRemainingAmount = Math.round(Math.max(0, selectedPurchase.total_amount - newPaidAmount) * 100) / 100
      // Tolérance d'arrondi (0,1 + 0,2 ≠ 0,3) : sinon l'achat restait « partiel »
      const newPaymentStatus = newRemainingAmount <= 0.009 ? 'paid' : (newPaidAmount > 0 ? 'partial' : 'pending')

      // Mettre à jour la facture
      await supabase
        .from('purchases')
        .update({
          paid_amount: newPaidAmount,
          remaining_amount: newRemainingAmount,
          payment_status: newPaymentStatus
        })
        .eq('id', selectedPurchase.id)

      // Historique : montant, date, mode et nom de la personne qui a reçu
      await recordPurchasePayment({
        purchase_id: selectedPurchase.id,
        amount,
        payment_method: paymentForm.payment_method,
        payment_date: paymentForm.payment_date,
        received_by: paymentForm.received_by.trim(),
        paid_by_name: paymentForm.paid_by.trim() || null,
        notes: paymentForm.notes || null,
      })

      alert('✅ تم إضافة الدفعة بنجاح')
      setShowPaymentModal(false)
      await loadPurchases()
    } catch (error) {
      console.error('Error adding payment:', error)
      alert('❌ حدث خطأ أثناء إضافة الدفعة')
    } finally {
      setSaving(false)
    }
  }

  // Fenêtre des paiements d'un achat : résumé, historique (date, montant,
  // mode, receveur) et ajout d'un paiement partiel ou total
  const renderPaymentModal = () => {
    if (!selectedPurchase) return null
    const total = Number(selectedPurchase.total_amount) || 0
    const paid = Number(selectedPurchase.paid_amount) || 0
    const remaining = Math.max(0, total - paid)
    const historyTotal = paymentHistory.reduce((sum, p) => sum + (Number(p.amount) || 0), 0)
    const untracked = Math.round((paid - historyTotal) * 100) / 100
    const methodLabel = (m: string) => m === 'transfer' ? 'تحويل' : m === 'check' ? 'شيك' : 'نقدي'
    return (
      <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50 p-2" onClick={() => setShowPaymentModal(false)}>
        <div className="bg-white rounded-xl p-5 w-full max-w-2xl max-h-[92vh] overflow-y-auto" onClick={(e) => e.stopPropagation()}>
          <div className="flex items-center justify-between mb-3">
            <h3 className="text-xl font-bold text-gray-800">دفعات الشراء {selectedPurchase.purchase_number}</h3>
            <button onClick={() => setShowPaymentModal(false)} className="text-gray-500 hover:text-gray-700">
              <X size={24} />
            </button>
          </div>
          <p className="text-sm text-gray-600 mb-2">المورد: <span className="font-bold">{selectedPurchase.supplier?.name_ar || '-'}</span></p>

          <div className="grid grid-cols-3 gap-2 mb-4 text-center">
            <div className="bg-gray-50 rounded-lg p-2">
              <p className="text-xs text-gray-500">الإجمالي</p>
              <p className="font-bold">{total.toFixed(2)}</p>
            </div>
            <div className="bg-green-50 rounded-lg p-2">
              <p className="text-xs text-gray-500">المدفوع</p>
              <p className="font-bold text-green-700">{paid.toFixed(2)}</p>
            </div>
            <div className={`${remaining > 0.009 ? 'bg-red-50' : 'bg-green-50'} rounded-lg p-2`}>
              <p className="text-xs text-gray-500">المتبقي</p>
              <p className={`font-bold ${remaining > 0.009 ? 'text-red-600' : 'text-green-700'}`}>{remaining.toFixed(2)}</p>
            </div>
          </div>

          <h4 className="font-bold text-gray-700 mb-2">سجل الدفعات</h4>
          <div className="border rounded-lg overflow-x-auto mb-4">
            <table className="w-full text-sm">
              <thead className="bg-gray-50">
                <tr>
                  <th className="px-2 py-1 text-right">التاريخ</th>
                  <th className="px-2 py-1 text-right">المبلغ</th>
                  <th className="px-2 py-1 text-right">الطريقة</th>
                  <th className="px-2 py-1 text-right">من دفع</th>
                  <th className="px-2 py-1 text-right">المستلم</th>
                  <th className="px-2 py-1 text-right">سجلها</th>
                  <th className="px-2 py-1 text-right">ملاحظات</th>
                  <th className="px-2 py-1"></th>
                </tr>
              </thead>
              <tbody>
                {paymentHistoryLoading ? (
                  <tr><td colSpan={8} className="px-2 py-3 text-center text-gray-500">جاري التحميل...</td></tr>
                ) : (
                  <>
                    {untracked > 0.009 && (
                      <tr className="border-t bg-gray-50 text-gray-500">
                        <td className="px-2 py-1">-</td>
                        <td className="px-2 py-1 font-bold">{untracked.toFixed(2)}</td>
                        <td className="px-2 py-1" colSpan={6}>دفعات سابقة بدون تفاصيل</td>
                      </tr>
                    )}
                    {paymentHistory.map((p) => (
                      <tr key={p.id} className="border-t">
                        <td className="px-2 py-1 whitespace-nowrap">{p.payment_date ? new Date(p.payment_date).toLocaleDateString('ar-MA') : '-'}</td>
                        <td className="px-2 py-1 font-bold text-green-700">{(Number(p.amount) || 0).toFixed(2)}</td>
                        <td className="px-2 py-1">{methodLabel(String(p.payment_method || ''))}</td>
                        <td className="px-2 py-1">{p.paid_by_name || '-'}</td>
                        <td className="px-2 py-1">{p.received_by || '-'}</td>
                        <td className="px-2 py-1">{p.created_by || '-'}</td>
                        <td className="px-2 py-1 text-gray-500">{p.notes || ''}</td>
                        <td className="px-2 py-1">
                          <button
                            type="button"
                            onClick={() => handleDeletePurchasePayment(p)}
                            disabled={saving}
                            className="text-red-500 hover:text-red-700"
                            title="حذف الدفعة"
                          >
                            <Trash2 size={14} />
                          </button>
                        </td>
                      </tr>
                    ))}
                    {paymentHistory.length === 0 && untracked <= 0.009 && (
                      <tr><td colSpan={8} className="px-2 py-3 text-center text-gray-500">لا توجد دفعات</td></tr>
                    )}
                  </>
                )}
              </tbody>
            </table>
          </div>

          {remaining > 0.009 ? (
            <>
              <h4 className="font-bold text-gray-700 mb-2">إضافة دفعة</h4>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-sm font-bold text-gray-700 mb-1">المبلغ *</label>
                  <div className="flex gap-1">
                    <input
                      type="number"
                      min={0}
                      step="0.01"
                      max={remaining}
                      value={paymentForm.amount}
                      onChange={(e) => setPaymentForm({ ...paymentForm, amount: e.target.value })}
                      className="w-full p-2 border rounded-lg"
                      dir="ltr"
                    />
                    <button
                      type="button"
                      onClick={() => setPaymentForm({ ...paymentForm, amount: remaining.toFixed(2) })}
                      className="px-2 rounded-lg bg-gray-100 text-xs font-bold hover:bg-gray-200 whitespace-nowrap"
                    >
                      الكل
                    </button>
                  </div>
                </div>
                <div>
                  <label className="block text-sm font-bold text-gray-700 mb-1">طريقة الدفع</label>
                  <select
                    value={paymentForm.payment_method}
                    onChange={(e) => setPaymentForm({ ...paymentForm, payment_method: e.target.value as any })}
                    className="w-full p-2 border rounded-lg"
                  >
                    <option value="cash">نقدًا</option>
                    <option value="transfer">تحويل</option>
                    <option value="check">شيك</option>
                  </select>
                </div>
                <div>
                  <label className="block text-sm font-bold text-gray-700 mb-1">تاريخ الدفع</label>
                  <input
                    type="date"
                    value={paymentForm.payment_date}
                    onChange={(e) => setPaymentForm({ ...paymentForm, payment_date: e.target.value })}
                    className="w-full p-2 border rounded-lg"
                  />
                </div>
                <div>
                  <label className="block text-sm font-bold text-gray-700 mb-1">اسم مستلم الدفعة *</label>
                  <input
                    type="text"
                    value={paymentForm.received_by}
                    onChange={(e) => setPaymentForm({ ...paymentForm, received_by: e.target.value })}
                    placeholder="مثال: السائق، ممثل المورد..."
                    className="w-full p-2 border rounded-lg"
                  />
                </div>
                <div className="col-span-2">
                  <label className="block text-sm font-bold text-gray-700 mb-1">من دفع؟ <span className="font-normal text-gray-400">(اختياري)</span></label>
                  <input
                    type="text"
                    value={paymentForm.paid_by}
                    onChange={(e) => setPaymentForm({ ...paymentForm, paid_by: e.target.value })}
                    placeholder="الاسم"
                    className="w-full p-2 border rounded-lg"
                  />
                </div>
                <div className="col-span-2">
                  <label className="block text-sm font-bold text-gray-700 mb-1">ملاحظات</label>
                  <textarea
                    value={paymentForm.notes}
                    onChange={(e) => setPaymentForm({ ...paymentForm, notes: e.target.value })}
                    className="w-full p-2 border rounded-lg"
                    rows={2}
                    placeholder="رقم الشيك، مرجع التحويل..."
                  />
                </div>
              </div>
              <div className="flex gap-3 mt-4">
                <button
                  onClick={() => setShowPaymentModal(false)}
                  className="flex-1 bg-gray-200 text-gray-800 py-2 rounded-lg hover:bg-gray-300 font-bold"
                >
                  إلغاء
                </button>
                <SubmitButton
                  onClick={handleAddPayment}
                  loading={saving}
                  className="flex-1 bg-green-600 text-white py-2 rounded-lg hover:bg-green-700 font-bold"
                >
                  إضافة الدفعة
                </SubmitButton>
              </div>
            </>
          ) : (
            <div className="text-center text-green-700 font-bold bg-green-50 rounded-lg p-3">✅ هذا الشراء مدفوع بالكامل</div>
          )}
        </div>
      </div>
    )
  }

  const parsePurchaseItems = (raw: unknown): PurchaseLineItem[] => {
    let parsed = raw
    if (!parsed) return []
    if (typeof parsed === 'string') {
      try {
        parsed = JSON.parse(parsed)
      } catch {
        return []
      }
    }
    if (!Array.isArray(parsed)) return []

    return parsed.map((item: any) => {
      const quantity = Number(item?.quantity) || 0
      const unitPrice = Number(item?.unit_price) || 0
      return {
        product_id: String(item?.product_id || ''),
        primary_variant_id: item?.primary_variant_id || undefined,
        primary_variant_name: item?.primary_variant_name || undefined,
        product_name_ar: String(item?.product_name_ar || item?.name_ar || item?.product_name || 'منتج'),
        product_sku: String(item?.product_sku || item?.sku || ''),
        quantity,
        unit_price: unitPrice,
        line_total: Number(item?.line_total ?? quantity * unitPrice) || 0,
        unit_type: item?.unit_type || 'kilo',
        units_per_carton: item?.units_per_carton ?? null,
        weight_per_unit: item?.weight_per_unit ?? null,
        base_quantity: item?.base_quantity != null ? Number(item.base_quantity) : undefined,
        packaging_mode: item?.packaging_mode || 'none',
      } as PurchaseLineItem
    })
  }

  const getPurchaseUnitLabel = (unitType?: UnitType) =>
    UNIT_TYPE_LABELS[unitType || 'kilo'] || unitType || 'كيلو'

  // Fonctions pour éditer et supprimer une facture
  const openEditPurchaseModal = async (purchase: Purchase) => {
    // Ouverture IMMÉDIATE avec les données déjà chargées dans la liste ; la
    // version la plus récente est relue ensuite en arrière-plan. Avant, la
    // fenêtre attendait la réponse du serveur (lent sur une connexion faible).
    setEditingPurchase(purchase)
    setEditPurchaseItems(parsePurchaseItems(purchase.items).map(resolvePrimaryVariantForItem))
    setShowEditPurchaseModal(true)
    try {
      const { data } = await supabase
        .from('purchases')
        .select('*, supplier:suppliers(*)')
        .eq('id', purchase.id)
        .single()
      if (!data) return
      const fresh = data as Purchase
      // Ne remplacer que si elle a changé entre-temps et que la même fenêtre est ouverte
      if (JSON.stringify(fresh.items) !== JSON.stringify(purchase.items) || fresh.total_amount !== purchase.total_amount || fresh.paid_amount !== purchase.paid_amount) {
        setEditingPurchase(prev => (prev && prev.id === fresh.id ? fresh : prev))
        setEditPurchaseItems(prev => (editingPurchaseIdRef.current === fresh.id ? parsePurchaseItems(fresh.items).map(resolvePrimaryVariantForItem) : prev))
      }
    } catch (error) {
      console.warn('Refresh of purchase for edit failed:', error)
    }
  }

  const calculateBaseQuantityFromLine = (item: PurchaseLineItem) => {
    const safeQuantity = Number(item.quantity) || 0
    const unitType = item.unit_type || 'kilo'
    const unitsPerCarton = item.units_per_carton && item.units_per_carton > 0 ? Number(item.units_per_carton) : 1
    const weightPerUnit = item.weight_per_unit && item.weight_per_unit > 0 ? Number(item.weight_per_unit) : 1

    switch (unitType) {
      case 'carton':
      case 'paquet':
      case 'sac':
        return safeQuantity * unitsPerCarton * weightPerUnit
      case 'litre':
      case 'kilo':
      default:
        return safeQuantity
    }
  }

  // Reprend (décrémente) le stock ajouté par UNE ligne d'achat.
  // Utilisé à la suppression d'une facture ET pour les lignes retirées lors
  // d'une édition. Reflète exactement la logique d'ajout de handleSubmitPurchase
  // (variantes sélectives par unit_type/primary_variant, bonnes unités) et NE
  // touche PAS au cost_price/purchase_price (les supprimer corromprait le coût
  // moyen alors qu'il peut rester du stock d'autres achats).
const updateEditItem = (index: number, field: keyof PurchaseLineItem, value: any) => {
    setEditPurchaseItems(prev => {
      const copy = [...prev]
      const item = { ...copy[index] }
      ;(item as any)[field] = value
      item.line_total = (Number(item.quantity) || 0) * (Number(item.unit_price) || 0)
      copy[index] = item
      return copy
    })
  }

  const resolvePrimaryVariantForItem = (item: PurchaseLineItem) => {
    const pvs = primaryVariantsByProductId[item.product_id] || []
    const byId = pvs.find(v => String(v.id) === String(item.primary_variant_id || ''))
    const byName = !byId && item.primary_variant_name
      ? pvs.find(v => String(v.variant_name || '').trim() === String(item.primary_variant_name || '').trim())
      : undefined
    const defaultPv = pvs.find(v => v.is_default) || pvs[0]
    const resolved = byId || byName || (!item.primary_variant_id && !item.primary_variant_name ? defaultPv : undefined)
    return {
      ...item,
      primary_variant_id: resolved?.id ?? item.primary_variant_id,
      primary_variant_name: item.primary_variant_name || resolved?.variant_name,
    }
  }

  const handleUpdatePurchase = async () => {
    if (editingPurchase?.status === 'cancelled') { alert('هذه الفاتورة محذوفة، لا يمكن تعديلها'); return }
    if (!editingPurchase) return
    if (saving) return
    setSaving(true)
    try {
      const normalizedOldItems = parsePurchaseItems(editingPurchase.items).map(resolvePrimaryVariantForItem)

      const updatedItems = editPurchaseItems.map(item => {
        const resolvedItem = resolvePrimaryVariantForItem(item)
        const quantity = Number(item.quantity) || 0
        const unitPrice = Number(item.unit_price) || 0
        const normalizedItem: PurchaseLineItem = {
          ...resolvedItem,
          quantity,
          unit_price: unitPrice,
          units_per_carton: item.units_per_carton ? Number(item.units_per_carton) : null,
          weight_per_unit: item.weight_per_unit ? Number(item.weight_per_unit) : null,
          packaging_mode: item.packaging_mode || 'none',
          line_total: quantity * unitPrice,
        }

        return {
          ...normalizedItem,
          base_quantity: calculateBaseQuantityFromLine(normalizedItem),
        }
      })

      const subtotalUpdated = updatedItems.reduce((sum, item) => sum + item.line_total, 0)
      const taxRate = editingPurchase.tax_rate || 0
      // Même formule qu'à la création : (sous-total − remise) + TVA + transport.
      // Avant, la modification perdait la remise et le transport enregistrés.
      const keptDiscount = Number((editingPurchase as any).discount_amount) || 0
      const keptTransport = Number((editingPurchase as any).transport_amount) || 0
      const afterDiscount = Math.max(0, subtotalUpdated - keptDiscount)
      const taxAmount = afterDiscount * (taxRate / 100)
      const totalAmount = Math.round((afterDiscount + taxAmount + keptTransport) * 100) / 100
      const paidAmount = editingPurchase.paid_amount || 0
      const remainingAmount = Math.round(Math.max(0, totalAmount - paidAmount) * 100) / 100
      const paymentStatus = remainingAmount <= 0.009 ? 'paid' : (paidAmount > 0 ? 'partial' : 'pending')

      // Ajuster stocks pour chaque produit selon delta
      for (const newItem of updatedItems) {
        if (!newItem.product_id) continue
        const oldItem = normalizedOldItems.find(i =>
          i.product_id === newItem.product_id && (i.primary_variant_id || '') === (newItem.primary_variant_id || '')
        )
        const oldBaseQty = oldItem ? Number(oldItem.base_quantity ?? calculateBaseQuantityFromLine(oldItem)) || 0 : 0
        const newBaseQty = Number(newItem.base_quantity ?? calculateBaseQuantityFromLine(newItem)) || 0
        const unitPrice = Number(newItem.unit_price) || 0
        const unitType = newItem.unit_type || 'kilo'
        const packagingMode = newItem.packaging_mode || 'none'
        const primaryVariantId = newItem.primary_variant_id
        const baseQtyContained = (unitType === 'kilo' || unitType === 'litre')
          ? 1
          : ((unitType === 'carton' || unitType === 'paquet' || unitType === 'sac')
            ? (newItem.units_per_carton ?? 1)
            : 1)
        const qtyContained = newItem.units_per_carton && newItem.units_per_carton > 0
          ? Number(newItem.units_per_carton)
          : (newItem.weight_per_unit && newItem.weight_per_unit > 0 ? Number(newItem.weight_per_unit) : 1)

        // Produit principal (stock + coût moyen)
        const { data: product } = await supabase
          .from('products')
          .select('stock, cost_price')
          .eq('id', newItem.product_id)
          .single()

        if (product) {
          const currentStock = Number(product.stock) || 0
          const currentCost = Number(product.cost_price) || 0
          const stockWithoutOld = Math.max(0, currentStock - oldBaseQty)
          const newStock = Math.max(0, stockWithoutOld + newBaseQty)
          const newCost = newStock > 0
            ? ((stockWithoutOld * currentCost) + ((Number(newItem.quantity) || 0) * unitPrice)) / newStock
            : currentCost

          // Le stock lui-même est aligné plus bas (syncReferenceStock)
          await supabase
            .from('products')
            .update({ cost_price: newCost })
            .eq('id', newItem.product_id)
        }

        // Variante principale (selon unit_type)
        let existingVariants: any[] | null = null
        {
          let q = supabase
            .from('product_variants')
            .select('*')
            .eq('product_id', newItem.product_id)
            .eq('unit_type', unitType)
          if (primaryVariantId) q = q.eq('primary_variant_id', primaryVariantId)
          const res = await q
          if (res.error && primaryVariantId && isMissingColumnError(res.error, 'primary_variant_id')) {
            const res2 = await supabase
              .from('product_variants')
              .select('*')
              .eq('product_id', newItem.product_id)
              .eq('unit_type', unitType)
            if (res2.error) throw res2.error
            existingVariants = res2.data
          } else {
            if (res.error) throw res.error
            existingVariants = res.data
          }
        }

        const existingVariant = (unitType === 'kilo' || unitType === 'litre')
          ? (existingVariants || []).find(v => !v.quantity_contained || Number(v.quantity_contained) <= 1 || v.variant_name === unitType)
          : (existingVariants || [])[0]

        const newMainQty = (unitType === 'kilo' || unitType === 'litre') ? newBaseQty : (Number(newItem.quantity) || 0)
        const oldMainQtySameType = oldItem && (oldItem.unit_type || 'kilo') === unitType
          ? (((unitType === 'kilo' || unitType === 'litre') ? oldBaseQty : (Number(oldItem.quantity) || 0)))
          : 0

        if (existingVariant?.id) {
          await supabase
            .from('product_variants')
            .update({
              purchase_price: unitPrice,
              quantity_contained: baseQtyContained || 1,
              stock: Math.max(0, (existingVariant.stock || 0) - oldMainQtySameType + newMainQty),
            })
            .eq('id', existingVariant.id)
        } else {
          await supabase
            .from('product_variants')
            .insert({
              product_id: newItem.product_id,
              primary_variant_id: primaryVariantId || null,
              variant_name: unitType,
              unit_type: unitType,
              quantity_contained: baseQtyContained || 1,
              purchase_price: unitPrice,
              price_a: 0,
              price_b: 0,
              price_c: 0,
              price_d: 0,
              price_e: 0,
              stock: newMainQty,
              alert_threshold: 10,
              is_active: true,
              is_default: unitType === 'unit',
            })
        }

        if (oldItem && (oldItem.unit_type || 'kilo') !== unitType) {
          const oldUnitType = oldItem.unit_type || 'kilo'
          let oldVariants: any[] | null = null
          {
            let q = supabase
              .from('product_variants')
              .select('*')
              .eq('product_id', newItem.product_id)
              .eq('unit_type', oldUnitType)
            if (primaryVariantId) q = q.eq('primary_variant_id', primaryVariantId)
            const res = await q
            if (res.error && primaryVariantId && isMissingColumnError(res.error, 'primary_variant_id')) {
              const res2 = await supabase
                .from('product_variants')
                .select('*')
                .eq('product_id', newItem.product_id)
                .eq('unit_type', oldUnitType)
              if (res2.error) throw res2.error
              oldVariants = res2.data
            } else {
              if (res.error) throw res.error
              oldVariants = res.data
            }
          }

          const oldVariant = (oldUnitType === 'kilo' || oldUnitType === 'litre')
            ? (oldVariants || []).find(v => !v.quantity_contained || Number(v.quantity_contained) <= 1 || v.variant_name === oldUnitType)
            : (oldVariants || [])[0]

          const oldMainQty = (oldUnitType === 'kilo' || oldUnitType === 'litre') ? oldBaseQty : (Number(oldItem.quantity) || 0)
          if (oldVariant?.id && oldMainQty > 0) {
            const nextOldStock = Math.max(0, (oldVariant.stock || 0) - oldMainQty)
            const oldQtyContained = oldVariant.quantity_contained ? Number(oldVariant.quantity_contained) : 1
            const isBaseKilo = (oldUnitType === 'kilo' || oldUnitType === 'litre') && (!oldVariant.quantity_contained || oldQtyContained <= 1)

            if (nextOldStock === 0 && isBaseKilo) {
              await supabase
                .from('product_variants')
                .delete()
                .eq('id', oldVariant.id)
            } else {
              await supabase
                .from('product_variants')
                .update({
                  stock: nextOldStock,
                })
                .eq('id', oldVariant.id)
            }
          }
        }

        // Variante unité quand achat كرتون/باكيت/كيس
        if ((unitType === 'carton' || unitType === 'paquet' || unitType === 'sac') && qtyContained > 1) {
          const perUnitCost = qtyContained > 0 ? unitPrice / qtyContained : unitPrice
          let unitVariant: any = null
          {
            let q = supabase
              .from('product_variants')
              .select('*')
              .eq('product_id', newItem.product_id)
              .eq('unit_type', 'unit')
            if (primaryVariantId) q = q.eq('primary_variant_id', primaryVariantId)
            const res = await q.maybeSingle()
            if (res.error && primaryVariantId && isMissingColumnError(res.error, 'primary_variant_id')) {
              const res2 = await supabase
                .from('product_variants')
                .select('*')
                .eq('product_id', newItem.product_id)
                .eq('unit_type', 'unit')
                .maybeSingle()
              if (res2.error) throw res2.error
              unitVariant = res2.data
            } else {
              if (res.error) throw res.error
              unitVariant = res.data
            }
          }

          const oldUt = oldItem?.unit_type || 'kilo'
          const oldCartonQty = oldItem && (oldUt === 'carton' || oldUt === 'paquet' || oldUt === 'sac') ? (Number(oldItem.quantity) || 0) : 0
          const newCartonQty = Number(newItem.quantity) || 0
          const perUnitDelta = (newCartonQty - oldCartonQty) * qtyContained

          if (unitVariant?.id) {
            await supabase
              .from('product_variants')
              .update({
                purchase_price: perUnitCost,
                stock: Math.max(0, (unitVariant.stock || 0) + perUnitDelta),
              })
              .eq('id', unitVariant.id)
          }

          await deleteDerivedKiloVariants(newItem.product_id, primaryVariantId)
        }

        // Variante كرتون/وحدة مشتقة عند شراء كيلو/لتر مع تغليف كرتون
        if (
          ((unitType === 'kilo' || unitType === 'litre') && packagingMode === 'carton' && newItem.units_per_carton && newItem.weight_per_unit) ||
          ((oldItem?.unit_type === 'kilo' || oldItem?.unit_type === 'litre') && (oldItem.packaging_mode || 'none') === 'carton' && oldItem.units_per_carton && oldItem.weight_per_unit)
        ) {
          const unitsPerCarton = Number(newItem.units_per_carton) || 1
          const weightPerUnit = Number(newItem.weight_per_unit) || 1
          const cartonWeight = unitsPerCarton * weightPerUnit
          const oldPackagingMode = oldItem?.packaging_mode || 'none'
          const oldUnitsPerCarton = oldItem?.units_per_carton ? Number(oldItem.units_per_carton) : unitsPerCarton
          const oldWeightPerUnit = oldItem?.weight_per_unit ? Number(oldItem.weight_per_unit) : weightPerUnit
          const oldCartonWeight = oldUnitsPerCarton * oldWeightPerUnit
          const newCartonCount = ((unitType === 'kilo' || unitType === 'litre') && packagingMode === 'carton' && cartonWeight > 0)
            ? (newBaseQty / cartonWeight)
            : 0
          const oldCartonCount = ((oldItem?.unit_type === 'kilo' || oldItem?.unit_type === 'litre') && oldPackagingMode === 'carton' && oldCartonWeight > 0)
            ? (oldBaseQty / oldCartonWeight)
            : 0
          const cartonDelta = newCartonCount - oldCartonCount
          const perCartonPrice = cartonWeight > 0 ? unitPrice * cartonWeight : unitPrice
          const perUnitPrice = unitPrice * weightPerUnit

          // carton variant
          let cartonVariant: any = null
          {
            let q = supabase
              .from('product_variants')
              .select('*')
              .eq('product_id', newItem.product_id)
              .eq('unit_type', 'carton')
            if (primaryVariantId) q = q.eq('primary_variant_id', primaryVariantId)
            const res = await q.maybeSingle()
            if (res.error && primaryVariantId && isMissingColumnError(res.error, 'primary_variant_id')) {
              const res2 = await supabase
                .from('product_variants')
                .select('*')
                .eq('product_id', newItem.product_id)
                .eq('unit_type', 'carton')
                .maybeSingle()
              if (res2.error) throw res2.error
              cartonVariant = res2.data
            } else {
              if (res.error) throw res.error
              cartonVariant = res.data
            }
          }

          if (cartonVariant?.id) {
            await supabase
              .from('product_variants')
              .update({
                purchase_price: perCartonPrice,
                quantity_contained: unitsPerCarton,
                stock: Math.max(0, (cartonVariant.stock || 0) + cartonDelta),
              })
              .eq('id', cartonVariant.id)
          } else {
            await supabase
              .from('product_variants')
              .insert({
                product_id: newItem.product_id,
                primary_variant_id: primaryVariantId || null,
                variant_name: 'كرتون',
                unit_type: 'carton',
                quantity_contained: unitsPerCarton,
                purchase_price: perCartonPrice,
                price_a: 0,
                price_b: 0,
                price_c: 0,
                price_d: 0,
                price_e: 0,
                stock: cartonDelta,
                alert_threshold: 10,
                is_active: true,
                is_default: false,
              })
          }

          // unit variant derived
          const unitDelta = cartonDelta * unitsPerCarton
          let unitFromCarton: any = null
          {
            let q = supabase
              .from('product_variants')
              .select('*')
              .eq('product_id', newItem.product_id)
              .eq('unit_type', 'unit')
            if (primaryVariantId) q = q.eq('primary_variant_id', primaryVariantId)
            const res = await q.maybeSingle()
            if (res.error && primaryVariantId && isMissingColumnError(res.error, 'primary_variant_id')) {
              const res2 = await supabase
                .from('product_variants')
                .select('*')
                .eq('product_id', newItem.product_id)
                .eq('unit_type', 'unit')
                .maybeSingle()
              if (res2.error) throw res2.error
              unitFromCarton = res2.data
            } else {
              if (res.error) throw res.error
              unitFromCarton = res.data
            }
          }

          if (unitFromCarton?.id) {
            await supabase
              .from('product_variants')
              .update({
                purchase_price: perUnitPrice,
                stock: Math.max(0, (unitFromCarton.stock || 0) + unitDelta),
              })
              .eq('id', unitFromCarton.id)
          } else {
            await supabase
              .from('product_variants')
              .insert({
                product_id: newItem.product_id,
                primary_variant_id: primaryVariantId || null,
                variant_name: 'pièce',
                unit_type: 'unit',
                quantity_contained: 1,
                purchase_price: perUnitPrice,
                price_a: 0,
                price_b: 0,
                price_c: 0,
                price_d: 0,
                price_e: 0,
                stock: unitDelta,
                alert_threshold: 10,
                is_active: true,
                is_default: false,
              })
          }

          await deleteDerivedKiloVariants(newItem.product_id, primaryVariantId)
        }

        await syncVariantBaseFactors(newItem)
      }

 // Mettre à jour la facture
      const { error: updateError } = await supabase
        .from('purchases')
        .update({
          items: updatedItems,
          subtotal: subtotalUpdated,
          tax_amount: taxAmount,
          total_amount: totalAmount,
          paid_amount: paidAmount,
          remaining_amount: remainingAmount,
          payment_status: paymentStatus,
        })
        .eq('id', editingPurchase.id)

      if (updateError) throw updateError

      // Stock unifié : la base applique seulement la différence entre l'ancien
      // et le nouvel apport de cet achat (lignes ajoutées, modifiées, retirées,
      // doublons, achat "en attente" qui n'apporte rien).
      try {
        await syncReferenceStock({
          referenceType: 'purchase',
          referenceId: String(editingPurchase.id),
          type: 'purchase',
          targets: purchaseStockLines(updatedItems, editingPurchase.status, editingPurchase.warehouse_id),
          baseline: purchaseStockLines(normalizedOldItems, editingPurchase.status, editingPurchase.warehouse_id),
          note: `${editingPurchase.purchase_number} (تعديل)`,
        })
      } catch (stockErr: any) {
        alert(`⚠️ تم تحديث الفاتورة لكن لم يتم تحديث المخزون:
${stockErr?.message || stockErr}
أعد الحفظ بعد قليل.`)
        return
      }

      alert('✅ تم تحديث الفاتورة وتحديث المخزون بنجاح')
      setShowEditPurchaseModal(false)
      setEditingPurchase(null)
      setEditPurchaseItems([])
      await loadPurchases()
      await loadProducts()
    } catch (error) {
      console.error('Error updating purchase:', error)
      alert('❌ حدث خطأ أثناء تحديث الفاتورة')
    } finally {
      setSaving(false)
    }
  }

  // Achats cochés, et fenêtre de confirmation de suppression
  const [selectedIds, setSelectedIds] = useState<string[]>([])
  const [deleteIds, setDeleteIds] = useState<string[] | null>(null)
  const askDelete = (ids: string[]) => {
    const active = ids.filter(id => purchases.some(p => p.id === id && p.status !== 'cancelled'))
    if (active.length === 0) { alert('هذه الفواتير محذوفة من قبل'); return }
    if (active.length > MAX_DELETE) { alert(`يمكن حذف ${MAX_DELETE} كحد أقصى في كل مرة (محدد : ${active.length})`); return }
    setDeleteIds(active)
  }

  const purchaseRemaining = (p: any) => Math.max(0, (Number(p.total_amount) || 0) - (Number(p.paid_amount) || 0))
  const purchasePayState = (p: any): 'paid' | 'partial' | 'pending' => {
    const rem = purchaseRemaining(p)
    if (rem <= 0.009) return 'paid'
    return (Number(p.paid_amount) || 0) > 0.009 ? 'partial' : 'pending'
  }
  const todayLocal = (() => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}` })()
  const setFilterPeriod = (kind: 'today' | 'week' | 'month' | 'year' | 'all') => {
    const d = new Date()
    const fmt = (x: Date) => `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`
    if (kind === 'all') { setFilterFrom(''); setFilterTo(''); return }
    let from = new Date(d)
    if (kind === 'week') from.setDate(d.getDate() - 6)
    if (kind === 'month') from = new Date(d.getFullYear(), d.getMonth(), 1)
    if (kind === 'year') from = new Date(d.getFullYear(), 0, 1)
    setFilterFrom(fmt(from)); setFilterTo(fmt(d))
  }
  const activeFilterCount = [filterSupplier, filterPayStatus, filterPayType, filterWarehouse, filterFrom, filterTo].filter(Boolean).length + (filterOverdue ? 1 : 0)
  const resetPurchaseFilters = () => {
    setFilterSupplier(''); setFilterPayStatus(''); setFilterPayType(''); setFilterWarehouse('')
    setFilterFrom(''); setFilterTo(''); setFilterOverdue(false); setSearchTerm('')
  }

  const filteredPurchases = purchases.filter(purchase => {
    const p: any = purchase
    if (filterSupplier && String(p.supplier_id || '') !== filterSupplier) return false
    // Supprimés : seulement avec le filtre « ملغاة »
    if ((p.status === 'cancelled') !== (filterPayStatus === 'cancelled')) return false
    if (filterPayStatus && filterPayStatus !== 'cancelled' && purchasePayState(p) !== filterPayStatus) return false
    if (filterPayType && String(p.payment_type || 'cash') !== filterPayType) return false
    if (filterWarehouse && String(p.warehouse_id || '') !== filterWarehouse) return false
    const day = String(p.purchase_date || '').slice(0, 10)
    if (filterFrom && day < filterFrom) return false
    if (filterTo && day > filterTo) return false
    if (filterOverdue) {
      // Dette échue : reste à payer et échéance (crédit / chèque) dépassée
      const due = String(p.credit_due_date || p.check_deposit_date || '').slice(0, 10)
      if (!(purchaseRemaining(p) > 0.009 && due && due <= todayLocal)) return false
    }
    if (!searchTerm) return true
    return searchMatches(searchTerm, purchase.purchase_number, purchase.supplier?.name_ar, purchase.supplier?.name_en, purchase.driver_name, purchase.vehicle_plate) ||
      (purchase.items || []).some(item => searchMatches(searchTerm, item.product_name_ar, item.product_sku, purchase.supplier?.name_ar))
  })
  const filteredTotals = filteredPurchases.reduce((acc, p: any) => {
    acc.total += Number(p.total_amount) || 0
    acc.paid += Math.min(Number(p.paid_amount) || 0, Number(p.total_amount) || 0)
    acc.remaining += purchaseRemaining(p)
    return acc
  }, { total: 0, paid: 0, remaining: 0 })

  const getStatusBadge = (status: string) => {
    switch (status) {
      case 'received':
        return (
          <span className="bg-green-100 text-green-700 px-3 py-1 rounded-full font-bold text-sm flex items-center gap-1">
            <CheckCircle size={14} />
            مستلم
          </span>
        )
      case 'pending':
        return (
          <span className="bg-yellow-100 text-yellow-700 px-3 py-1 rounded-full font-bold text-sm flex items-center gap-1">
            <Truck size={14} />
            في الانتظار
          </span>
        )
      case 'cancelled':
        return (
          <span className="bg-red-100 text-red-700 px-3 py-1 rounded-full font-bold text-sm flex items-center gap-1">
            <AlertCircle size={14} />
            ملغي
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

  return (
    <div className="space-y-6" dir="rtl">
      {/* En-tête */}
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-3xl font-bold text-white flex items-center gap-3">
            <ShoppingCart className="text-white" size={36} />
            إدارة المشتريات
          </h1>
          <p className="text-white mt-2">إنشاء وإدارة فواتير الشراء</p>
        </div>
        <div className="flex items-center gap-2">
          <button
            onClick={() => setShowCreatePurchaseModal(true)}
            className="bg-green-600 text-white px-4 py-2 rounded-lg flex items-center gap-2 hover:bg-green-700"
          >
            <Plus className="w-5 h-5" />
            فاتورة شراء جديدة
          </button>
        </div>
      </div>

      {/* Onglets */}
      <div className="flex gap-2">
        {([['invoices', 'فواتير الشراء'], ['history', 'سجل المشتريات']] as const).map(([k, label]) => (
          <button
            key={k}
            type="button"
            onClick={() => setPageTab(k)}
            className={`px-5 py-2.5 rounded-lg font-bold transition-colors ${pageTab === k ? 'bg-white text-green-700 shadow-lg' : 'bg-white/20 text-white hover:bg-white/30'}`}
          >
            {label}
          </button>
        ))}
      </div>

      {pageTab === 'history' && <PurchaseHistory purchases={purchases as any[]} />}

      {pageTab === 'invoices' && (<>
      {/* البحث */}
      <div className={`sticky top-0 z-20 bg-white rounded-xl shadow-lg p-6 phone:p-3 ${phoneFilters ? '' : 'phone-folded'}`}>
        <div className="relative phone-keep">
          <Search className="absolute right-3 top-3 text-gray-400" size={20} />
          <input
            type="text"
            placeholder="ابحث عن فاتورة..."
            className="w-full pr-10 pl-4 py-3 border-2 border-gray-200 rounded-lg focus:border-green-500 focus:outline-none"
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
          />
        </div>

        {/* Filtres */}
        <div className="phone-keep phone:mt-2">
          <PhoneFilterToggle open={phoneFilters} onToggle={() => setPhoneFilters(v => !v)} count={activeFilterCount} />
        </div>
        <div className="grid grid-cols-2 md:grid-cols-4 gap-2 mt-3">
          <select value={filterSupplier} onChange={(e) => setFilterSupplier(e.target.value)} className="p-2 border-2 border-gray-200 rounded-lg text-sm">
            <option value="">كل الموردين</option>
            {suppliers.map(s => <option key={s.id} value={s.id}>{s.name_ar}</option>)}
          </select>
          <select value={filterPayStatus} onChange={(e) => setFilterPayStatus(e.target.value as any)} className="p-2 border-2 border-gray-200 rounded-lg text-sm">
            <option value="">كل حالات الدفع</option>
            <option value="paid">مدفوع</option>
            <option value="partial">مدفوع جزئيا</option>
            <option value="pending">غير مدفوع</option>
            <option value="cancelled">ملغاة</option>
          </select>
          <select value={filterPayType} onChange={(e) => setFilterPayType(e.target.value as any)} className="p-2 border-2 border-gray-200 rounded-lg text-sm">
            <option value="">كل أنواع الدفع</option>
            <option value="cash">نقدي</option>
            <option value="credit">دين</option>
            <option value="check">شيك</option>
            <option value="transfer">تحويل</option>
          </select>
          <select value={filterWarehouse} onChange={(e) => setFilterWarehouse(e.target.value)} className="p-2 border-2 border-gray-200 rounded-lg text-sm">
            <option value="">كل المستودعات</option>
            {warehouses.map(w => <option key={w.id} value={w.id}>{w.name}</option>)}
          </select>
        </div>
        <div className="flex flex-wrap items-center gap-2 mt-2">
          {([['today', 'اليوم'], ['week', '7 أيام'], ['month', 'هذا الشهر'], ['year', 'هذه السنة'], ['all', 'الكل']] as const).map(([k, label]) => (
            <button key={k} type="button" onClick={() => setFilterPeriod(k)} className="px-3 py-1.5 rounded-lg bg-gray-100 hover:bg-green-100 text-sm font-bold">
              {label}
            </button>
          ))}
          <label className="flex items-center gap-1 text-sm">
            من
            <input type="date" value={filterFrom} onChange={(e) => setFilterFrom(e.target.value)} className="p-1.5 border-2 border-gray-200 rounded-lg text-sm" />
          </label>
          <label className="flex items-center gap-1 text-sm">
            إلى
            <input type="date" value={filterTo} onChange={(e) => setFilterTo(e.target.value)} className="p-1.5 border-2 border-gray-200 rounded-lg text-sm" />
          </label>
          <label className="flex items-center gap-1 text-sm font-bold text-red-700 bg-red-50 px-2 py-1.5 rounded-lg cursor-pointer">
            <input type="checkbox" checked={filterOverdue} onChange={(e) => setFilterOverdue(e.target.checked)} />
            ديون متأخرة
          </label>
          {(activeFilterCount > 0 || searchTerm) && (
            <button type="button" onClick={resetPurchaseFilters} className="px-3 py-1.5 rounded-lg bg-red-100 text-red-700 text-sm font-bold hover:bg-red-200">
              مسح الفلاتر
            </button>
          )}
        </div>

        {/* Totaux de la sélection */}
        <div className="phone-keep grid grid-cols-2 md:grid-cols-4 gap-2 mt-3 text-center">
          <div className="bg-gray-50 rounded-lg p-2">
            <p className="text-xs text-gray-500">عدد الفواتير</p>
            <p className="font-bold">{filteredPurchases.length}</p>
          </div>
          <div className="bg-gray-50 rounded-lg p-2">
            <p className="text-xs text-gray-500">الإجمالي</p>
            <p className="font-bold">{filteredTotals.total.toFixed(2)} MAD</p>
          </div>
          <div className="bg-green-50 rounded-lg p-2">
            <p className="text-xs text-gray-500">المدفوع</p>
            <p className="font-bold text-green-700">{filteredTotals.paid.toFixed(2)} MAD</p>
          </div>
          <div className="bg-red-50 rounded-lg p-2">
            <p className="text-xs text-gray-500">المتبقي</p>
            <p className="font-bold text-red-600">{filteredTotals.remaining.toFixed(2)} MAD</p>
          </div>
        </div>
      </div>

      {/* Achats cochés */}
      {selectedIds.length > 0 && (
        <div className="bg-emerald-50 border border-emerald-200 rounded-xl p-3 flex flex-wrap items-center gap-2">
          <span className="font-bold text-emerald-900 ml-2">{selectedIds.length} مشتريات محددة</span>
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

      {/* جدول الفواتير */}
      <div className="bg-white rounded-xl shadow-lg overflow-hidden">
        {loading ? (
          <div className="text-center py-12 text-gray-500">
            جاري التحميل...
          </div>
        ) : filteredPurchases.length === 0 ? (
          <div className="text-center py-12 text-gray-500">
            لا توجد فواتير شراء
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="phone-cards w-full">
              <thead className="bg-white text-black border-b">
                <tr>
                  <th className="px-3 py-4 text-center">
                    <input
                      type="checkbox"
                      className="w-4 h-4 cursor-pointer"
                      title="تحديد الكل"
                      checked={filteredPurchases.every(p => selectedIds.includes(p.id))}
                      onChange={(e) => setSelectedIds(e.target.checked ? filteredPurchases.map(p => p.id) : [])}
                    />
                  </th>
                  <th className="px-6 py-4 text-right font-bold">رقم الفاتورة</th>
                  <th className="px-6 py-4 text-right font-bold">المورد</th>
                  <th className="px-6 py-4 text-right font-bold">التاريخ</th>
                  <th className="px-6 py-4 text-right font-bold">الإجمالي</th>
                  <th className="px-6 py-4 text-right font-bold">المتبقي</th>
                  <th className="px-6 py-4 text-right font-bold">الحالة</th>
                  <th className="px-6 py-4 text-right font-bold">حالة الدفع</th>
                  <th className="px-6 py-4 text-right font-bold">إجراءات</th>
                </tr>
              </thead>
              <tbody>
                {filteredPurchases.map((purchase) => (
                  <tr key={purchase.id} className="border-b hover:bg-gray-50 transition-colors">
                    <td className="px-3 py-4 text-center">
                      <input
                        type="checkbox"
                        className="w-4 h-4 cursor-pointer"
                        checked={selectedIds.includes(purchase.id)}
                        onChange={() => setSelectedIds(prev => prev.includes(purchase.id) ? prev.filter(x => x !== purchase.id) : [...prev, purchase.id])}
                      />
                    </td>
                    <td className="px-6 py-4 font-bold text-gray-800">{purchase.purchase_number}</td>
                    <td className="px-6 py-4 text-gray-700">
                      {purchase.supplier?.name_ar}
                      {(purchase.driver_name || purchase.vehicle_plate) && (
                        <div className="flex flex-wrap items-center gap-2 text-[11px] text-gray-500 mt-0.5">
                          {purchase.driver_name && <span className="flex items-center gap-0.5"><UserRound className="w-3 h-3" />{purchase.driver_name}</span>}
                          {purchase.vehicle_plate && <span className="flex items-center gap-0.5" dir="ltr"><Truck className="w-3 h-3" />{purchase.vehicle_plate}</span>}
                        </div>
                      )}
                    </td>
                    <td className="px-6 py-4 text-gray-700">{new Date(purchase.purchase_date).toLocaleDateString('ar-MA')}</td>
                    <td className="px-6 py-4 font-bold text-gray-800">{purchase.total_amount.toFixed(2)} MAD</td>
                    <td className="px-6 py-4">
                      <span className={`font-bold ${
                        purchase.remaining_amount > 0 ? 'text-red-600' : 'text-green-600'
                      }`}>
                        {purchase.remaining_amount.toFixed(2)} MAD
                      </span>
                    </td>
                    <td className="px-6 py-4">{getStatusBadge(purchase.status)}</td>
                    <td className="px-6 py-4">{purchase.status === 'cancelled' ? '' : getStatusBadge(purchase.payment_status)}</td>
                    <td className="px-6 py-4">
                      <div className="flex items-center justify-center gap-2">
                        {purchase.status !== 'cancelled' && (<>
                        <button
                          type="button"
                          onClick={() => openPaymentModal(purchase)}
                          className={`${purchase.payment_status !== 'paid' ? 'bg-blue-100 text-blue-600 hover:bg-blue-200' : 'bg-gray-100 text-gray-500 hover:bg-gray-200'} p-2 rounded-lg transition-colors`}
                          title={purchase.payment_status !== 'paid' ? 'إضافة دفعة / سجل الدفعات' : 'سجل الدفعات'}
                        >
                          <CreditCard size={16} />
                        </button>
                        <button
                          type="button"
                          onClick={() => openEditPurchaseModal(purchase)}
                          className="bg-green-100 text-green-700 p-2 rounded-lg hover:bg-green-200 transition-colors"
                          title="تعديل الفاتورة"
                        >
                          <Edit size={16} />
                        </button>
                        </>)}
                        <button
                          type="button"
                          onClick={() => openEditPurchaseModal(purchase)}
                          className="bg-gray-100 text-gray-600 p-2 rounded-lg hover:bg-gray-200 transition-colors"
                          title="عرض التفاصيل"
                        >
                          <Eye size={16} />
                        </button>
                        {purchase.status !== 'cancelled' && (
                        <button
                          type="button"
                          onClick={() => askDelete([purchase.id])}
                          className="bg-red-100 text-red-600 p-2 rounded-lg hover:bg-red-200 transition-colors"
                          title="حذف الفاتورة"
                        >
                          <Trash2 size={16} />
                        </button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
      </>)}

      {/* Modal إنشاء فاتورة شراء */}
      {showCreatePurchaseModal && (
        <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50">
          <div className="bg-white w-screen h-screen overflow-hidden flex flex-col">
            <div className="sticky top-0 bg-gradient-to-r from-green-600 to-green-700 text-white p-6 flex items-center justify-between">
              <h2 className="text-2xl font-bold">فاتورة شراء جديدة</h2>
              <div className="flex items-center gap-3">
                <button
                  type="button"
                  onClick={() => {
                    setShowCreatePurchaseModal(false)
                    setPurchaseItems([])
                    setSelectedCategory(null)
                  }}
                  className="bg-white bg-opacity-20 hover:bg-opacity-30 px-4 py-2 rounded-lg font-bold"
                >
                  إلغاء
                </button>
                <button
                  type="button"
                  onClick={handleSubmitPurchase}
                  className="bg-white text-green-700 hover:bg-gray-100 px-4 py-2 rounded-lg font-bold"
                >
                  حفظ الفاتورة
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setShowCreatePurchaseModal(false)
                    setPurchaseItems([])
                    setSelectedCategory(null)
                  }}
                  className="hover:bg-white hover:bg-opacity-20 p-2 rounded-lg"
                >
                  <X size={24} />
                </button>
              </div>
            </div>

            <div className="p-4 flex gap-4 flex-1 min-h-0 overflow-hidden" dir="rtl">
              {/* Panneau panier (facture) — à gauche comme la caisse */}
              <div className="order-2 w-[520px] flex-shrink-0 bg-white rounded-xl shadow-lg p-4 flex flex-col overflow-hidden min-h-0">
                <h3 className="text-xl font-bold text-gray-800 mb-3 flex-shrink-0">فاتورة الشراء</h3>

                {/* Informations de la facture */}
                <div className="grid grid-cols-2 gap-2 mb-3 flex-shrink-0">
                  <div>
                    <label className="block text-sm font-bold text-gray-700 mb-1">المورد *</label>
                    <div className="relative" ref={supplierBoxRef}>
                      <div className="relative">
                        <Search className="absolute right-2 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-400 pointer-events-none" />
                        <input
                          type="text"
                          value={showSupplierDropdown ? supplierSearch : (selectedSupplier?.name_ar || '')}
                          onChange={(e) => { setSupplierSearch(e.target.value); setShowSupplierDropdown(true) }}
                          onFocus={() => { setSupplierSearch(''); setShowSupplierDropdown(true) }}
                          placeholder="ابحث عن المورد..."
                          className="w-full p-2 pr-8 border rounded-lg text-sm"
                        />
                      </div>
                      {showSupplierDropdown && (
                        <div className="absolute z-20 mt-1 w-full bg-white border rounded-lg shadow-lg max-h-60 overflow-y-auto">
                          {suppliers
                            .filter((s) => {
                              if ((s as any).is_active === false && s.id !== purchaseForm.supplier_id) return false
                              const q = normalizeSearch(supplierSearch)
                              if (!q) return true
                              return searchMatches(q, s.name_ar, s.name_en, (s as any).phone, (s as any).contact_person)
                            })
                            .map((supplier) => (
                              <button
                                key={supplier.id}
                                type="button"
                                onClick={() => {
                                  setPurchaseForm({ ...purchaseForm, supplier_id: supplier.id })
                                  setShowSupplierDropdown(false)
                                  setSupplierSearch('')
                                }}
                                className={`w-full text-right px-3 py-2 text-sm hover:bg-blue-50 ${supplier.id === purchaseForm.supplier_id ? 'bg-blue-100 font-bold' : ''}`}
                              >
                                {supplier.name_ar}
                              </button>
                            ))}
                          {suppliers.filter((s) => {
                            const q = normalizeSearch(supplierSearch)
                            if (!q) return true
                            return searchMatches(q, s.name_ar, s.name_en, (s as any).phone, (s as any).contact_person)
                          }).length === 0 && (
                            <div className="px-3 py-2 text-sm text-gray-400">لا يوجد مورد</div>
                          )}
                        </div>
                      )}
                    </div>
                  </div>
                  <div>
                    <label className="block text-sm font-bold text-gray-700 mb-1">المستودع *</label>
                    <select
                      value={purchaseForm.warehouse_id}
                      onChange={(e) => setPurchaseForm({ ...purchaseForm, warehouse_id: e.target.value })}
                      className="w-full p-2 border rounded-lg text-sm"
                    >
                      {warehouses.map((warehouse) => (
                        <option key={warehouse.id} value={warehouse.id}>
                          {warehouse.name}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                {/* Livraison : chauffeur et matricule (facultatifs) */}
                <div className="grid grid-cols-2 gap-2 mb-3 flex-shrink-0">
                  <div>
                    <label className="flex items-center gap-1 text-sm font-bold text-gray-700 mb-1">
                      <UserRound className="w-4 h-4 text-blue-600" />
                      السائق <span className="font-normal text-gray-400">(اختياري)</span>
                    </label>
                    <div className="relative">
                      <UserRound className="absolute right-2 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-400 pointer-events-none" />
                      <input
                        type="text"
                        value={purchaseForm.driver_name}
                        onChange={(e) => setPurchaseForm({ ...purchaseForm, driver_name: e.target.value })}
                        placeholder="اسم السائق"
                        className="w-full p-2 pr-8 border rounded-lg text-sm"
                      />
                    </div>
                  </div>
                  <div>
                    <label className="flex items-center gap-1 text-sm font-bold text-gray-700 mb-1">
                      <Truck className="w-4 h-4 text-blue-600" />
                      الماتريكول <span className="font-normal text-gray-400">(اختياري)</span>
                    </label>
                    <div className="relative">
                      <Truck className="absolute right-2 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-400 pointer-events-none" />
                      <input
                        type="text"
                        dir="ltr"
                        value={purchaseForm.vehicle_plate}
                        onChange={(e) => setPurchaseForm({ ...purchaseForm, vehicle_plate: e.target.value })}
                        placeholder="12345-A-6"
                        className="w-full p-2 pr-8 border rounded-lg text-sm text-right uppercase"
                      />
                    </div>
                  </div>
                </div>

                {/* Lignes produits de la facture */}
                <div className="flex-1 min-h-0 flex flex-col mb-3">
                  <p className="text-sm font-bold text-gray-800 mb-2 flex-shrink-0">
                    المنتجات ({purchaseItems.length})
                  </p>
                  <div className="flex-1 min-h-[400px] overflow-y-auto bg-gray-50 rounded-lg border border-gray-200 p-2">
                    {purchaseItems.length === 0 ? (
                      <div className="text-center text-gray-500 py-8 text-sm">
                        لم يتم إضافة منتجات بعد
                      </div>
                    ) : (
                      <div className="text-xs">
                        <div className="grid grid-cols-12 gap-1 mb-1 pb-1 border-b border-gray-300 font-bold text-gray-700 sticky top-0 bg-gray-50 z-10">
                          <div className="col-span-4">المنتج</div>
                          <div className="col-span-2 text-center">الكمية</div>
                          <div className="col-span-2 text-center">الوحدة</div>
                          <div className="col-span-2 text-center">الثمن</div>
                          <div className="col-span-1 text-center">المجموع</div>
                          <div className="col-span-1 text-center">حذف</div>
                        </div>
                        <div className="space-y-1">
                          {purchaseItems.map((item) => (
                            <div
                              key={`${item.product_id}:${item.primary_variant_id || ''}`}
                              className="grid grid-cols-12 gap-1 p-1.5 bg-white rounded border border-gray-200 items-center hover:border-green-500"
                            >
                              <div className="col-span-4 min-w-0">
                                <button
                                  type="button"
                                  onClick={() => openEditModal(item)}
                                  className="text-right w-full hover:text-blue-600 transition-colors"
                                >
                                  <p className="font-bold text-gray-800 truncate">{item.product_name_ar}</p>
                                  <p className="text-[10px] text-gray-500 truncate">
                                    {getPurchaseUnitLabel(item.unit_type)}
                                    {item.primary_variant_name ? ` · ${item.primary_variant_name}` : ''}
                                  </p>
                                </button>
                              </div>
                              <div className="col-span-2 text-center font-bold text-gray-800">
                                {item.quantity}
                              </div>
                              <div className="col-span-2 text-center text-[10px] text-gray-600">
                                {(Number(item.base_quantity ?? calculateBaseQuantityFromLine(item)) || 0).toFixed(2)}
                              </div>
                              <div className="col-span-2 text-center font-medium">
                                {item.unit_price.toFixed(2)}
                                {(() => {
                                  // Rappel : dernier prix d'achat de ce produit dans cette unité
                                  const last = lastPurchasesOf(purchaseLines, item.product_id, item.unit_type, 1)[0]
                                  if (!last) return null
                                  const d = item.unit_price - last.unitPrice
                                  return (
                                    <p
                                      className={`text-[10px] leading-tight ${Math.abs(d) < 0.005 ? 'text-gray-500' : d > 0 ? 'text-red-600' : 'text-green-600'}`}
                                      title={`آخر شراء: ${last.unitPrice.toFixed(2)} MAD — ${last.date} — ${last.supplier}`}
                                    >
                                      آخر: {last.unitPrice.toFixed(2)}
                                      {Math.abs(d) >= 0.005 && ` (${d > 0 ? '+' : ''}${d.toFixed(2)})`}
                                    </p>
                                  )
                                })()}
                              </div>
                              <div className="col-span-1 text-center font-bold text-green-600">
                                {item.line_total.toFixed(2)}
                              </div>
                              <div className="col-span-1 flex justify-center">
                                <button
                                  type="button"
                                  onClick={() => removeProductFromInvoice(item.product_id, item.primary_variant_id)}
                                  className="text-red-600 hover:text-red-800"
                                >
                                  <Trash2 size={14} />
                                </button>
                              </div>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                </div>

                {/* Bandeau cumul mensuel + palier */}
                {purchaseForm.supplier_id && supplierConfig.discount_tiers && supplierConfig.discount_tiers.length > 0 && (
                  <div className="flex-shrink-0 bg-blue-50 border border-blue-200 rounded-lg p-2 text-xs text-blue-800">
                    الشراء الشهري للمورد: <span className="font-bold">{cumulLive.toFixed(2)} كغ</span>
                    {applicableTier ? (
                      <span className="text-green-700 font-bold"> — خصم نشط {tierLabel(applicableTier)}</span>
                    ) : (
                      <span className="text-gray-500"> — لا خصم بعد (المرحلة القادمة: {supplierConfig.discount_tiers.find(t => t.min_qty > cumulLive)?.min_qty ?? '-'} كغ)</span>
                    )}
                  </div>
                )}

                {/* Bandeau régularisation rétroactive */}
                {retroAdjustment.amount > 0 && (
                  <div className="flex-shrink-0 bg-amber-50 border border-amber-300 rounded-lg p-2 text-xs text-amber-800">
                    ⚠️ تسوية بأثر رجعي: هذا الشراء يرفع المرحلة، يُستحق
                    <span className="font-bold"> {retroAdjustment.amount.toFixed(2)} MAD </span>
                    كإشعار دائن على {retroAdjustment.count} شراء سابق هذا الشهر.
                  </div>
                )}

                {/* Résumé */}
                <div className="flex-shrink-0 bg-gradient-to-br from-green-50 to-green-100 rounded-lg p-2 space-y-1 border-2 border-green-200">
                  <div className="flex justify-between text-xs">
                    <span className="text-gray-700">الإجمالي الفرعي:</span>
                    <span className="font-bold text-gray-800">{subtotal.toFixed(2)} MAD</span>
                  </div>
                  {discountAmount > 0 && (
                    <div className="flex justify-between text-xs text-green-700">
                      <span>الخصم {applicableTier ? `(${tierLabel(applicableTier)})` : ''}:</span>
                      <span className="font-bold">- {discountAmount.toFixed(2)} MAD</span>
                    </div>
                  )}
                  {transportRate > 0 && (
                    <div className="flex justify-between items-center text-xs">
                      <label className="flex items-center gap-1 text-gray-700 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={purchaseForm.transport_enabled}
                          onChange={(e) => setPurchaseForm({ ...purchaseForm, transport_enabled: e.target.checked })}
                        />
                        النقل ({transportRate} د.م/كغ):
                      </label>
                      <span className="font-bold text-gray-800">+ {transportAmount.toFixed(2)} MAD</span>
                    </div>
                  )}
                  <div className="flex justify-between text-xs">
                    <span className="text-gray-700">الضريبة ({taxRate}%):</span>
                    <span className="font-bold text-gray-800">{taxAmount.toFixed(2)} MAD</span>
                  </div>
                  <div className="border-t-2 border-green-300 pt-1 flex justify-between text-sm">
                    <span className="font-bold text-gray-800">الإجمالي:</span>
                    <span className="font-bold text-green-700">{totalAmount.toFixed(2)} MAD</span>
                  </div>
                </div>
              </div>

              {/* Panneau produits — à droite, large, comme la caisse */}
              <div className="order-1 flex-1 min-h-0 bg-white rounded-xl shadow-lg p-4 flex flex-col overflow-hidden">
                <div className="mb-4 flex flex-col sm:flex-row gap-2">
                  <div className="relative flex-1 min-w-0">
                    <Search className="absolute right-3 top-3 text-gray-400" size={18} />
                    <input
                      ref={purchaseSearchInputRef}
                      type="text"
                      placeholder="بحث بالاسم أو SKU أو باركود..."
                      className="w-full pr-9 pl-3 py-2 border-2 border-gray-200 rounded-lg focus:border-green-500 focus:outline-none text-sm"
                      value={purchaseProductQuery}
                      onChange={(e) => { setPurchaseProductQuery(e.target.value); setPurchaseVisibleCount(120) }}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault()
                          scanAddAndOpenEditor(purchaseProductQuery)
                        }
                      }}
                      disabled={purchaseProductLookupLoading}
                    />
                  </div>
                  <div className="flex items-center gap-2 sm:min-w-[220px]">
                    <span className="text-xs font-bold text-gray-700 whitespace-nowrap">العائلة:</span>
                    <select
                      value={selectedCategory ?? '__all__'}
                      onChange={(e) => {
                        const value = e.target.value
                        setSelectedCategory(value === '__all__' ? null : value)
                        setPurchaseVisibleCount(120)
                      }}
                      className="flex-1 min-w-0 p-2 border-2 border-gray-200 rounded-lg text-sm bg-white focus:border-green-500 focus:outline-none"
                    >
                      <option value="__all__">جميع المنتجات</option>
                      <option value="no-family">بدون عائلة</option>
                      {categories.map((category) => (
                        <option key={category.id} value={category.id}>
                          {category.name_ar}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                {/* Affichage des produits */}
                <div className="flex-1 overflow-y-auto">
                  <div>
                    <h3 className="text-lg font-bold text-gray-800 mb-3">
                      {selectedCategory ? 'المنتجات' : 'جميع المنتجات'}
                    </h3>
                    {visiblePurchaseSelectableItems.length === 0 ? (
                      <div className="text-center py-8 text-gray-500">
                        <Package size={48} className="mx-auto mb-4 opacity-50" />
                        <p>لا توجد منتجات في هذه الفئة</p>
                      </div>
                    ) : (
                      <>
                        <div className="mb-2 text-xs text-gray-500">
                          عرض {visiblePurchaseSelectableItems.length} من {purchaseSelectableItems.length} منتج
                        </div>
                        <div className="grid grid-cols-3 sm:grid-cols-4 lg:grid-cols-6 gap-2">
                        {visiblePurchaseSelectableItems.map((item) => (
                          <button
                            key={item.key}
                            type="button"
                            onClick={() => addProductToInvoice(item.product, item.primaryVariant)}
                            className="p-1.5 rounded border bg-white border-gray-200 hover:border-green-500 hover:shadow transition-all text-right"
                          >
                            <div className="w-full h-24 mb-1 flex items-center justify-center bg-gray-50 rounded overflow-hidden">
                              {item.product.image_url ? (
                                <img
                                  src={item.product.image_url}
                                  alt={item.product.name_ar}
                                  className="w-full h-full object-contain rounded"
                                  loading="lazy"
                                  decoding="async"
                                  onError={(e) => {
                                    e.currentTarget.style.display = 'none'
                                    e.currentTarget.parentElement?.classList.add('bg-gray-100')
                                  }}
                                />
                              ) : (
                                <div className="w-full h-full flex items-center justify-center bg-gray-100 rounded">
                                  <Package size={14} className="text-gray-400" />
                                </div>
                              )}
                            </div>
                            <div className="text-[11px] font-bold text-gray-800 leading-tight line-clamp-2 min-h-[30px]">
                              {item.product.name_ar}
                            </div>
                            {item.primaryVariant ? (
                              <div className="text-[10px] text-gray-500 truncate">{item.primaryVariant.variant_name}</div>
                            ) : null}
                            <div className="text-[12px] font-bold text-green-600">
                              {(item.product.cost_price || item.product.price_a).toFixed(2)}
                            </div>
                            <div className="text-[10px] text-gray-500">المخزون: {item.product.stock}</div>
                          </button>
                        ))}
                        </div>
                        {hiddenPurchaseItemsCount > 0 && (
                          <div className="mt-3 flex items-center justify-center gap-2">
                            <button
                              type="button"
                              onClick={() => setPurchaseVisibleCount(c => c + purchaseVisibleStep)}
                              className="px-4 py-2 rounded-lg bg-green-600 text-white text-sm font-bold hover:bg-green-700"
                            >
                              عرض المزيد ({hiddenPurchaseItemsCount})
                            </button>
                            <button
                              type="button"
                              onClick={() => setPurchaseVisibleCount(purchaseSelectableItems.length)}
                              className="px-4 py-2 rounded-lg border-2 border-gray-200 text-gray-700 text-sm font-bold hover:border-green-500"
                            >
                              عرض الكل
                            </button>
                          </div>
                        )}
                      </>
                    )}
                  </div>
                </div>
              </div>
            </div>

            {/* Popup d'ajout de paiement / historique */}
            {showPaymentModal && selectedPurchase && renderPaymentModal()}

            {/* Popup détails de la facture */}
            {showEditPurchaseModal && editingPurchase && (
              <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50">
                <div className="bg-white rounded-xl p-6 w-full max-w-4xl max-h-[90vh] overflow-y-auto">
                  <div className="flex items-center justify-between mb-6">
                    <h3 className="text-xl font-bold text-gray-800">تعديل فاتورة الشراء</h3>
                    <button
                      onClick={() => setShowEditPurchaseModal(false)}
                      className="text-gray-500 hover:text-gray-700"
                    >
                      <X size={24} />
                    </button>
                  </div>
                  
                  <div className="grid grid-cols-2 gap-6 mb-6">
                    <div>
                      <p className="text-sm text-gray-600 mb-1">رقم الفاتورة</p>
                      <p className="font-bold text-gray-800">{editingPurchase.purchase_number}</p>
                    </div>
                    <div>
                      <p className="text-sm text-gray-600 mb-1">المورد</p>
                      <p className="font-bold text-gray-800">{editingPurchase.supplier?.name_ar}</p>
                    </div>
                    <div>
                      <p className="text-sm text-gray-600 mb-1">التاريخ</p>
                      <p className="font-bold text-gray-800">{new Date(editingPurchase.purchase_date).toLocaleDateString('ar-MA')}</p>
                    </div>
                    <div>
                      <p className="text-sm text-gray-600 mb-1">الحالة</p>
                      <div>{getStatusBadge(editingPurchase.status)}</div>
                    </div>
                    {(editingPurchase.driver_name || editingPurchase.vehicle_plate) && (
                      <div className="col-span-2 flex flex-wrap items-center gap-4 text-sm text-gray-700 bg-blue-50 rounded-lg px-3 py-2">
                        {editingPurchase.driver_name && (
                          <span className="flex items-center gap-1"><UserRound className="w-4 h-4 text-blue-600" /> {editingPurchase.driver_name}</span>
                        )}
                        {editingPurchase.vehicle_plate && (
                          <span className="flex items-center gap-1" dir="ltr"><Truck className="w-4 h-4 text-blue-600" /> {editingPurchase.vehicle_plate}</span>
                        )}
                      </div>
                    )}
                  </div>

                  <div className="mb-6">
                    <h4 className="font-bold text-gray-800 mb-3">المنتجات</h4>
                    <div className="overflow-x-auto">
                      <table className="w-full border">
                        <thead className="bg-gray-50">
                          <tr>
                            <th className="px-4 py-2 text-right">المنتج</th>
                            <th className="px-4 py-2 text-center">الكمية</th>
                            <th className="px-4 py-2 text-center">كمية الوحدة</th>
                            <th className="px-4 py-2 text-right">سعر الوحدة</th>
                            <th className="px-4 py-2 text-right">الإجمالي</th>
                          </tr>
                        </thead>
                        <tbody>
                          {editPurchaseItems.length === 0 ? (
                            <tr>
                              <td colSpan={5} className="px-4 py-8 text-center text-gray-500">
                                لا توجد منتجات في هذه الفاتورة
                              </td>
                            </tr>
                          ) : (
                            editPurchaseItems.map((item, index) => (
                              <tr key={index} className="border-t">
                                <td className="px-4 py-2">
                                  <p className="font-bold">{item.product_name_ar}</p>
                                  <p className="text-xs text-gray-500">SKU: {item.product_sku}</p>
                                  <p className="text-[11px] text-gray-500">
                                    {getPurchaseUnitLabel(item.unit_type)}
                                    {item.primary_variant_name ? ` · ${item.primary_variant_name}` : ''}
                                  </p>
                                </td>
                                <td className="px-4 py-2 text-center">
                                  <input
                                    type="number"
                                    className="w-24 p-1 border rounded text-center"
                                    min={0}
                                    step={0.01}
                                    value={item.quantity}
                                    onChange={(e) => updateEditItem(index, 'quantity', parseFloat(e.target.value) || 0)}
                                  />
                                </td>
                                <td className="px-4 py-2 text-center">
                                  <span className="font-bold text-gray-800">
                                    {(Number(item.base_quantity ?? calculateBaseQuantityFromLine(item)) || 0).toFixed(2)}
                                  </span>
                                </td>
                                <td className="px-4 py-2 text-right">
                                  <input
                                    type="number"
                                    className="w-24 p-1 border rounded text-right"
                                    min={0}
                                    step={0.01}
                                    value={item.unit_price}
                                    onChange={(e) => updateEditItem(index, 'unit_price', parseFloat(e.target.value) || 0)}
                                  />
                                </td>
                                <td className="px-4 py-2 text-right font-bold">{item.line_total.toFixed(2)} MAD</td>
                              </tr>
                            ))
                          )}
                        </tbody>
                      </table>
                    </div>
                  </div>

                  <div className="grid grid-cols-3 gap-4 p-4 bg-gray-50 rounded-lg">
                    <div>
                      <p className="text-sm text-gray-600">الإجمالي</p>
                      <p className="font-bold text-gray-800">{editingPurchase.total_amount.toFixed(2)} MAD</p>
                    </div>
                    <div>
                      <p className="text-sm text-gray-600">المدفوع</p>
                      <p className="font-bold text-green-600">{editingPurchase.paid_amount.toFixed(2)} MAD</p>
                    </div>
                    <div>
                      <p className="text-sm text-gray-600">المتبقي</p>
                      <p className="font-bold text-red-600">{editingPurchase.remaining_amount.toFixed(2)} MAD</p>
                    </div>
                  </div>

                  <div className="flex gap-3 mt-6">
                    <button
                      onClick={() => setShowEditPurchaseModal(false)}
                      className="flex-1 bg-gray-200 text-gray-800 py-2 rounded-lg hover:bg-gray-300 font-bold"
                    >
                      إغلاق
                    </button>
                    <SubmitButton
                      onClick={handleUpdatePurchase}
                      loading={saving}
                      className="flex-1 bg-green-600 text-white py-2 rounded-lg hover:bg-green-700 font-bold"
                    >
                      حفظ التعديلات
                    </SubmitButton>
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>
      )}
      {deleteIds && (
        <DeleteSalesModal
          kind="purchase"
          ids={deleteIds}
          onClose={() => setDeleteIds(null)}
          onDone={(done) => {
            setDeleteIds(null)
            setSelectedIds(prev => prev.filter(id => !done.includes(id)))
            loadPurchases()
            loadProducts() // stocks affichés
            alert(`✅ تم حذف ${done.length} مشتريات`)
          }}
        />
      )}
      {/* Modals accessibles حتى عند إغلاق نافذة إنشاء الفاتورة */}
      {!showCreatePurchaseModal && showPaymentModal && selectedPurchase && renderPaymentModal()}

      {!showCreatePurchaseModal && showEditPurchaseModal && editingPurchase && (
        <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50">
          <div className="bg-white rounded-xl p-6 w-full max-w-4xl max-h-[90vh] overflow-y-auto" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between mb-6">
              <h3 className="text-xl font-bold text-gray-800">تعديل فاتورة الشراء</h3>
              <button
                onClick={() => setShowEditPurchaseModal(false)}
                className="text-gray-500 hover:text-gray-700"
              >
                <X size={24} />
              </button>
            </div>
            <div className="grid grid-cols-2 gap-6 mb-6">
              <div>
                <p className="text-sm text-gray-600 mb-1">رقم الفاتورة</p>
                <p className="font-bold text-gray-800">{editingPurchase.purchase_number}</p>
              </div>
              <div>
                <p className="text-sm text-gray-600 mb-1">المورد</p>
                <p className="font-bold text-gray-800">{editingPurchase.supplier?.name_ar}</p>
              </div>
              <div>
                <p className="text-sm text-gray-600 mb-1">التاريخ</p>
                <p className="font-bold text-gray-800">{new Date(editingPurchase.purchase_date).toLocaleDateString('ar-MA')}</p>
              </div>
              <div>
                <p className="text-sm text-gray-600 mb-1">الحالة</p>
                <div>{getStatusBadge(editingPurchase.status)}</div>
              </div>
            </div>

            <div className="mb-6">
              <h4 className="font-bold text-gray-800 mb-3">المنتجات</h4>
              <div className="overflow-x-auto">
                <table className="w-full border">
                  <thead className="bg-gray-50">
                    <tr>
                      <th className="px-4 py-2 text-right">المنتج</th>
                      <th className="px-4 py-2 text-center">الكمية</th>
                      <th className="px-4 py-2 text-center">كمية الوحدة</th>
                      <th className="px-4 py-2 text-right">سعر الوحدة</th>
                      <th className="px-4 py-2 text-right">الإجمالي</th>
                      <th className="px-4 py-2 text-center">إجراء</th>
                    </tr>
                  </thead>
                  <tbody>
                    {editPurchaseItems.length === 0 ? (
                      <tr>
                        <td colSpan={6} className="px-4 py-8 text-center text-gray-500">
                          لا توجد منتجات في هذه الفاتورة
                        </td>
                      </tr>
                    ) : (
                      editPurchaseItems.map((item, index) => (
                      <tr key={index} className="border-t hover:bg-gray-50">
                        <td className="px-4 py-2">
                          <button
                            type="button"
                            className="text-left hover:text-blue-600"
                            onClick={() => openEditModal(item, index)}
                            title="تعديل تفاصيل المنتج (الوحدة، التعبئة...)"
                          >
                            <p className="font-bold">{item.product_name_ar}</p>
                            <p className="text-xs text-gray-500">SKU: {item.product_sku}</p>
                            <p className="text-[11px] text-gray-500">
                              {getPurchaseUnitLabel(item.unit_type)}
                              {item.primary_variant_name ? ` · ${item.primary_variant_name}` : ''}
                            </p>
                          </button>
                        </td>
                        <td className="px-4 py-2 text-center">
                          <input
                            type="number"
                            className="w-24 p-1 border rounded text-center"
                            min={0}
                            step={0.01}
                            value={item.quantity}
                            onChange={(e) => updateEditItem(index, 'quantity', parseFloat(e.target.value) || 0)}
                          />
                        </td>
                        <td className="px-4 py-2 text-center">
                          {(Number(item.base_quantity ?? calculateBaseQuantityFromLine(item)) || 0).toFixed(2)}
                        </td>
                        <td className="px-4 py-2 text-right">
                          <input
                            type="number"
                            className="w-24 p-1 border rounded text-right"
                            min={0}
                            step={0.01}
                            value={item.unit_price}
                            onChange={(e) => updateEditItem(index, 'unit_price', parseFloat(e.target.value) || 0)}
                          />
                        </td>
                        <td className="px-4 py-2 text-right font-bold">{item.line_total.toFixed(2)} MAD</td>
                        <td className="px-4 py-2 text-center">
                          <button
                            type="button"
                            onClick={() => {
                              if (confirm('هل تريد حذف هذا المنتج من الفاتورة؟')) {
                                setEditPurchaseItems(prev => prev.filter((_, i) => i !== index))
                              }
                            }}
                            className="text-red-600 hover:text-red-800"
                            title="حذف السطر"
                          >
                            <Trash2 size={16} />
                          </button>
                        </td>
                      </tr>
                    ))
                    )}
                  </tbody>
                </table>
              </div>
              <p className="text-xs text-gray-500 mt-2">💡 اضغط على اسم المنتج لتعديل تفاصيل الوحدة والتعبئة</p>
            </div>

            {(() => {
              const newSubtotal = editPurchaseItems.reduce((sum, it) => sum + (Number(it.line_total) || 0), 0)
              const taxRate = editingPurchase.tax_rate || 0
              const afterDiscount = Math.max(0, newSubtotal - (Number((editingPurchase as any).discount_amount) || 0))
              const newTax = afterDiscount * (taxRate / 100)
              const newTotal = afterDiscount + newTax + (Number((editingPurchase as any).transport_amount) || 0)
              const paid = editingPurchase.paid_amount || 0
              const newRemaining = Math.max(0, newTotal - paid)
              return (
                <div className="grid grid-cols-4 gap-4 p-4 bg-gray-50 rounded-lg">
                  <div>
                    <p className="text-sm text-gray-600">الإجمالي الفرعي</p>
                    <p className="font-bold text-gray-800">{newSubtotal.toFixed(2)} MAD</p>
                  </div>
                  <div>
                    <p className="text-sm text-gray-600">الإجمالي</p>
                    <p className="font-bold text-gray-800">{newTotal.toFixed(2)} MAD</p>
                  </div>
                  <div>
                    <p className="text-sm text-gray-600">المدفوع</p>
                    <p className="font-bold text-green-600">{paid.toFixed(2)} MAD</p>
                  </div>
                  <div>
                    <p className="text-sm text-gray-600">المتبقي</p>
                    <p className="font-bold text-red-600">{newRemaining.toFixed(2)} MAD</p>
                  </div>
                </div>
              )
            })()}

            <div className="flex gap-3 mt-6">
              <button
                onClick={() => setShowEditPurchaseModal(false)}
                className="flex-1 bg-gray-200 text-gray-800 py-2 rounded-lg hover:bg-gray-300 font-bold"
              >
                إغلاق
              </button>
              <SubmitButton
                onClick={handleUpdatePurchase}
                loading={saving}
                className="flex-1 bg-green-600 text-white py-2 rounded-lg hover:bg-green-700 font-bold"
              >
                حفظ التعديلات
              </SubmitButton>
            </div>
          </div>
        </div>
      )}

      {/* Modal تعديل المنتج متاح عالميًا (للاستخدام من نافذة التعديل أيضًا) */}
      {showEditModal && editingItem && (
        <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50">
          {/* Large : tout tient sur un écran (2 colonnes), sans défilement */}
          <div className="bg-white rounded-2xl p-4 sm:p-5 w-[96vw] max-w-5xl max-h-[96vh] overflow-y-auto shadow-2xl" onClick={(e) => e.stopPropagation()}>
            <div className="flex flex-wrap items-baseline justify-between gap-2 mb-3">
              <h3 className="text-lg font-bold text-gray-800">تعديل المنتج</h3>
              <div className="text-left">
                <p className="font-bold text-gray-800 text-sm">{editingItem.product_name_ar}</p>
                <p className="text-[11px] text-gray-500">SKU: {editingItem.product_sku}</p>
              </div>
            </div>

            {(() => {
              // Rappel : derniers achats de ce produit (toutes unités)
              const recent = purchaseLines.filter(l => l.productId === editingItem.product_id).slice(-3).reverse()
              if (recent.length === 0) return null
              return (
                <div className="mb-3 bg-amber-50 border border-amber-200 rounded-lg p-2 text-[11px] text-amber-900">
                  <p className="font-bold mb-1">آخر المشتريات</p>
                  {recent.map((l, i) => (
                    <div key={i} className="flex justify-between gap-2">
                      <span>{new Date(l.date + 'T00:00:00').toLocaleDateString('ar-MA')} · {l.supplier}</span>
                      <span className="font-bold whitespace-nowrap">{l.quantity} × {l.unitPrice.toFixed(2)} ({getPurchaseUnitLabel(l.unitType as any)})</span>
                    </div>
                  ))}
                </div>
              )
            })()}

            {(primaryVariantsByProductId[editingItem.product_id] || []).filter(v => v?.is_active !== false).length > 1 && (
              <div className="mb-3">
                <label className="block text-xs font-bold text-gray-700 mb-1">المتغير</label>
                <select
                  value={editPrimaryVariantId}
                  onChange={(e) => setEditPrimaryVariantId(e.target.value)}
                  className="w-full p-2 border rounded-lg bg-white"
                >
                  {(primaryVariantsByProductId[editingItem.product_id] || []).filter(v => v?.is_active !== false).map((v) => (
                    <option key={v.id} value={v.id}>
                      {v.variant_name}
                    </option>
                  ))}
                </select>
              </div>
            )}

            <PurchaseLineForm
              value={editForm}
              onChange={setEditForm}
              openPad={inputPad.open}
              suggestion={editSuggestion}
              sizeHint={editSizeHint}
              wide
            />

            <div className="flex gap-2 mt-4 text-sm">
              <button
                onClick={() => setShowEditModal(false)}
                className="flex-1 bg-gray-200 text-gray-800 py-2 rounded-lg hover:bg-gray-300 font-bold"
              >
                إلغاء
              </button>
              <button
                onClick={saveEdit}
                className="flex-1 bg-green-600 text-white py-2 rounded-lg hover:bg-green-700 font-bold"
              >
                حفظ التعديل
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Modal de confirmation d'achat */}
      {showConfirmPurchaseModal && (
        <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50">
          <div className="bg-white rounded-2xl p-6 w-full max-w-md shadow-2xl">
            <h3 className="text-lg font-bold text-gray-800 mb-4">تأكيد الشراء</h3>
            <div className="space-y-4">
              <div>
                <label className="block text-sm font-bold text-gray-700 mb-1">التاريخ</label>
                <input
                  type="date"
                  value={purchaseForm.purchase_date}
                  onChange={(e) => setPurchaseForm({ ...purchaseForm, purchase_date: e.target.value })}
                  className="w-full p-2 border rounded-lg text-sm"
                />
              </div>
              <div>
                <label className="block text-sm font-bold text-gray-700 mb-1">نسبة الضريبة (%)</label>
                <button
                  type="button"
                  onClick={() =>
                    inputPad.open({
                      title: 'نسبة الضريبة (%)',
                      mode: 'decimal',
                      dir: 'ltr',
                      initialValue: purchaseForm.tax_rate || '0',
                      min: 0,
                      onConfirm: (v) => setPurchaseForm({ ...purchaseForm, tax_rate: v }),
                    })
                  }
                  className="w-full p-2 border rounded-lg text-sm text-left"
                >
                  {purchaseForm.tax_rate || '0'}
                </button>
              </div>
              <div>
                <label className="block text-sm font-bold text-gray-700 mb-1">نوع الدفع</label>
                <select
                  value={purchaseForm.payment_type}
                  onChange={(e) => setPurchaseForm({ ...purchaseForm, payment_type: e.target.value as any })}
                  className="w-full p-2 border rounded-lg text-sm"
                >
                  <option value="cash">نقدي</option>
                  <option value="transfer">تحويل</option>
                  <option value="check">شيك</option>
                  <option value="credit">دين</option>
                </select>
              </div>
              {purchaseForm.payment_type !== 'cash' && (
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="block text-sm font-bold text-gray-700 mb-1">
                      {purchaseForm.payment_type === 'credit' ? 'تسبيق مدفوع الآن (اختياري)' : 'المبلغ المدفوع الآن'}
                    </label>
                    <input
                      type="number"
                      min={0}
                      step="0.01"
                      value={purchaseForm.paid_amount}
                      onChange={(e) => setPurchaseForm({ ...purchaseForm, paid_amount: e.target.value })}
                      placeholder="0"
                      className="w-full p-2 border rounded-lg text-sm"
                      dir="ltr"
                    />
                  </div>
                  {purchaseForm.payment_type === 'credit' && (
                    <div>
                      <label className="block text-sm font-bold text-gray-700 mb-1">تاريخ الاستحقاق</label>
                      <input
                        type="date"
                        value={purchaseForm.credit_due_date}
                        onChange={(e) => setPurchaseForm({ ...purchaseForm, credit_due_date: e.target.value })}
                        className="w-full p-2 border rounded-lg text-sm"
                      />
                    </div>
                  )}
                </div>
              )}
              {(purchaseForm.payment_type === 'cash' || (parseFloat(purchaseForm.paid_amount) || 0) > 0) && (
                <div>
                  <label className="block text-sm font-bold text-gray-700 mb-1">اسم مستلم الدفعة</label>
                  <input
                    type="text"
                    value={purchaseForm.received_by}
                    onChange={(e) => setPurchaseForm({ ...purchaseForm, received_by: e.target.value })}
                    placeholder="مثال: السائق، ممثل المورد..."
                    className="w-full p-2 border rounded-lg text-sm"
                  />
                </div>
              )}
              {purchaseForm.payment_type !== 'cash' && (
                <div className="text-xs rounded-lg bg-amber-50 border border-amber-200 text-amber-800 p-2">
                  سيُسجل الباقي ({Math.max(0, totalAmount - Math.min(parseFloat(purchaseForm.paid_amount) || 0, totalAmount)).toFixed(2)} MAD) كدين للمورد، ويمكن إضافة الدفعات لاحقا من زر 💳 في قائمة المشتريات.
                </div>
              )}

              {/* Récapitulatif (remise + transport inclus) */}
              <div className="bg-gray-50 rounded-lg p-3 space-y-1 text-sm border">
                <div className="flex justify-between">
                  <span className="text-gray-600">الإجمالي الفرعي:</span>
                  <span className="font-bold">{subtotal.toFixed(2)} MAD</span>
                </div>
                {discountAmount > 0 && (
                  <div className="flex justify-between text-green-700">
                    <span>الخصم {applicableTier ? `(${tierLabel(applicableTier)})` : ''}:</span>
                    <span className="font-bold">- {discountAmount.toFixed(2)} MAD</span>
                  </div>
                )}
                {transportAmount > 0 && (
                  <div className="flex justify-between">
                    <span className="text-gray-600">النقل:</span>
                    <span className="font-bold">+ {transportAmount.toFixed(2)} MAD</span>
                  </div>
                )}
                <div className="flex justify-between">
                  <span className="text-gray-600">الضريبة ({taxRate}%):</span>
                  <span className="font-bold">{taxAmount.toFixed(2)} MAD</span>
                </div>
                <div className="flex justify-between border-t pt-1 text-base">
                  <span className="font-bold">الإجمالي:</span>
                  <span className="font-bold text-green-700">{totalAmount.toFixed(2)} MAD</span>
                </div>
                {retroAdjustment.amount > 0 && (
                  <div className="text-xs text-amber-700 pt-1">
                    + تسوية بأثر رجعي مستحقة: {retroAdjustment.amount.toFixed(2)} MAD على {retroAdjustment.count} شراء سابق
                  </div>
                )}
              </div>
            </div>
            <div className="flex gap-2 mt-6">
              <button
                onClick={() => setShowConfirmPurchaseModal(false)}
                className="flex-1 bg-gray-200 text-gray-800 py-2 rounded-lg hover:bg-gray-300 font-bold"
              >
                إلغاء
              </button>
              <SubmitButton
                onClick={finalizePurchase}
                loading={saving}
                className="flex-1 bg-green-600 text-white py-2 rounded-lg hover:bg-green-700 font-bold"
              >
                تأكيد
              </SubmitButton>
            </div>
          </div>
        </div>
      )}

      {inputPad.Modal}
    </div>
  )
}
