import { useEffect, useRef, useState } from 'react'
import { Search, Plus, Package, CheckCircle, Truck, AlertCircle, Trash2, X, ShoppingCart, CreditCard, Edit, Eye } from 'lucide-react'
import { supabase } from '../lib/supabase'
import { useInputPad } from '../components/useInputPad'
import SubmitButton from '../components/SubmitButton'
import { normalizeSearch } from '../utils/searchNormalize'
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

type UnitType = 'kilo' | 'litre' | 'carton' | 'paquet' | 'sac' | 'unit'

const UNIT_TYPE_LABELS: Record<UnitType, string> = {
  kilo: 'كيلو',
  litre: 'لتر',
  carton: 'كرتون',
  paquet: 'باكيت',
  sac: 'كيس',
  unit: 'وحدة',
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
  created_at?: string
}

export default function PurchasesPage() {
  const inputPad = useInputPad()
  const [purchases, setPurchases] = useState<Purchase[]>([])
  const [products, setProducts] = useState<Product[]>([])
  const [primaryVariantsByProductId, setPrimaryVariantsByProductId] = useState<Record<string, ProductPrimaryVariant[]>>({})
  const [categories, setCategories] = useState<Category[]>([])
  const [warehouses, setWarehouses] = useState<Warehouse[]>([])
  const [syncingOldPurchases, setSyncingOldPurchases] = useState(false)
  const [suppliers, setSuppliers] = useState<Supplier[]>([])
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [searchTerm, setSearchTerm] = useState('')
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
    payment_date: new Date().toISOString().split('T')[0],
    notes: ''
  })
  const [showEditPurchaseModal, setShowEditPurchaseModal] = useState(false)
  const [editingPurchase, setEditingPurchase] = useState<Purchase | null>(null)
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
    bank_name: '',
    check_number: '',
    check_date: '',
    check_deposit_date: '',
    credit_due_date: '',
    notes: '',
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

  const loadPurchases = async () => {
    setLoading(true)
    try {
      const { data, error } = await supabase
        .from('purchases')
        .select('*, supplier:suppliers(*)')
        // Les plus récents EN HAUT
        .order('created_at', { ascending: false, nullsFirst: false })
        .order('purchase_date', { ascending: false })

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

  const loadProducts = async () => {
    try {
      // Pagination complète comme dans POSPage pour charger TOUS les produits
      const selectFields = 'id, name_ar, sku, stock, cost_price, price_a, category_id, image_url'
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

      // Charger toutes les variantes actives par pagination (sans filtre IN = pas de limite d'URL)
      let allPrimaryVariants: any[] = []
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
        allPrimaryVariants = allPrimaryVariants.concat(pvPage)
        if (pvPage.length < pvPageSize) break
        pvFrom += pvPageSize
      }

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
        const hay = normalizeSearch(`${p.name_ar || ''} ${p.sku || ''}`)
        if (hay.includes(normalizedPurchaseQuery)) return true
        const pvs = primaryVariantsByProductId[p.id] || []
        return pvs.some(v => normalizeSearch(`${v.variant_name || ''} ${v.barcode || ''}`).includes(normalizedPurchaseQuery))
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
  const calculateBaseQuantity = (form: { quantity: number; unit_type: UnitType; units_per_carton?: number | null; weight_per_unit?: number | null; packaging_mode?: 'none' | 'carton' | 'sachet' }) => {
    const safeQuantity = Number(form.quantity) || 0
    const hasUnitsPerCarton = form.units_per_carton !== null && form.units_per_carton !== undefined && form.units_per_carton > 0
    const hasWeightPerUnit = form.weight_per_unit !== null && form.weight_per_unit !== undefined && form.weight_per_unit > 0
    const unitsPerCarton = hasUnitsPerCarton ? Number(form.units_per_carton) : 1
    const weightPerUnit = hasWeightPerUnit ? Number(form.weight_per_unit) : 1

    switch (form.unit_type) {
      case 'carton':
      case 'paquet':
      case 'sac':
        // Paquet/sac gérés comme le carton: quantité × unités par paquet × poids/unité
        return safeQuantity * unitsPerCarton * weightPerUnit
      case 'litre':
      case 'kilo':
      default:
        return safeQuantity
    }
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
      const unitPrice = product.cost_price || product.price_a
      const defaultForm = {
        quantity: 1,
        unit_type: 'kilo' as UnitType,
        units_per_carton: null as number | null,
        weight_per_unit: null as number | null,
        packaging_mode: 'none' as 'none' | 'carton' | 'sachet'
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

      openEditModal(nextItem)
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
  const openEditModal = (item: PurchaseLineItem, index?: number) => {
    setEditingItem(item)
    setEditingItemIndex(typeof index === 'number' ? index : null)
    const pvs = primaryVariantsByProductId[item.product_id] || []
    const defaultPv = pvs.find(v => v.is_default) || pvs[0]
    setEditPrimaryVariantId(String(item.primary_variant_id || defaultPv?.id || ''))
    setEditForm({
      quantity: item.quantity,
      unit_price: item.unit_price,
      unit_type: item.unit_type || 'kilo',
      units_per_carton: item.units_per_carton ?? 1,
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

    // Validation: obliger إدخال عدد الوحدات والوزن لكل وحدة عند الحاجة
    if (editForm.unit_type === 'carton') {
      if (!editForm.units_per_carton || editForm.units_per_carton <= 0) {
        alert('يرجى إدخال عدد الوحدات في الكرتون')
        return
      }
      if (!editForm.weight_per_unit || editForm.weight_per_unit <= 0) {
        alert('يرجى إدخال وزن/كمية كل وحدة داخل الكرتون')
        return
      }
    }

    if ((editForm.unit_type === 'kilo' || editForm.unit_type === 'litre') && editForm.packaging_mode === 'carton') {
      if (!editForm.units_per_carton || editForm.units_per_carton <= 0) {
        alert('يرجى إدخال عدد الوحدات في الكرتون')
        return
      }
      if (!editForm.weight_per_unit || editForm.weight_per_unit <= 0) {
        alert('يرجى إدخال وزن/كمية كل وحدة داخل الكرتون')
        return
      }
    }

    if (editForm.unit_type === 'paquet' || editForm.unit_type === 'sac') {
      if (!editForm.units_per_carton || editForm.units_per_carton <= 0) {
        alert('يرجى إدخال عدد الوحدات في الباكيت/الكيس')
        return
      }
      if (!editForm.weight_per_unit || editForm.weight_per_unit <= 0) {
        alert('يرجى إدخال الوزن/الكمية لكل وحدة')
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

  const upsertWarehouseStock = async (params: {
    productId: string
    primaryVariantId?: string
    warehouseId: string
    delta: number
    costPrice: number
  }) => {
    const { productId, primaryVariantId, warehouseId, delta, costPrice } = params

    // SELECT en cascade: on essaie successivement des filtres plus restrictifs,
    // sans dépendre du contenu textuel du message d'erreur (Supabase peut renvoyer
    // un 400 sans nommer la colonne manquante).
    const trySelect = async (filters: { primary?: boolean; wh?: boolean }) => {
      let q = supabase.from('stock').select('*').eq('product_id', productId)
      if (filters.wh) q = q.eq('warehouse_id', warehouseId)
      if (filters.primary && primaryVariantId) q = q.eq('primary_variant_id', primaryVariantId)
      return await q.maybeSingle()
    }

    let existingStock: any = null
    {
      let res = await trySelect({ primary: true, wh: true })
      if (res.error) res = await trySelect({ primary: false, wh: true })
      if (res.error) res = await trySelect({ primary: true, wh: false })
      if (res.error) res = await trySelect({ primary: false, wh: false })
      if (res.error) {
        console.warn('stock select failed, will try insert:', res.error.message)
      } else {
        existingStock = res.data
      }
    }

    if (existingStock?.id) {
      const currentInStock = Number(existingStock.quantity_in_stock ?? existingStock.quantity_available ?? 0) || 0
      const nextQty = Math.max(0, currentInStock + delta)

      // UPDATE en cascade: rich → sans cost_price/updated_at → minimal
      const tryUpdate = async (payload: Record<string, any>) =>
        await supabase.from('stock').update(payload).eq('id', existingStock.id)

      let updateRes = await tryUpdate({
        quantity_in_stock: nextQty,
        cost_price: costPrice,
        updated_at: new Date().toISOString(),
      })
      if (updateRes.error) updateRes = await tryUpdate({ quantity_in_stock: nextQty, cost_price: costPrice })
      if (updateRes.error) updateRes = await tryUpdate({ quantity_in_stock: nextQty })
      if (updateRes.error) throw updateRes.error
      return
    }

    // INSERT en cascade: rich → sans timestamps/cost_price → sans warehouse/variant
    const tryInsert = async (payload: Record<string, any>) =>
      await supabase.from('stock').insert(payload)

    const richPayload: Record<string, any> = {
      product_id: productId,
      primary_variant_id: primaryVariantId || null,
      warehouse_id: warehouseId,
      quantity_in_stock: Math.max(0, delta),
      quantity_reserved: 0,
      cost_price: costPrice,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    }

    let insertRes = await tryInsert(richPayload)
    if (insertRes.error) {
      // sans timestamps
      insertRes = await tryInsert({
        product_id: productId,
        primary_variant_id: primaryVariantId || null,
        warehouse_id: warehouseId,
        quantity_in_stock: Math.max(0, delta),
        quantity_reserved: 0,
        cost_price: costPrice,
      })
    }
    if (insertRes.error) {
      // sans cost_price
      insertRes = await tryInsert({
        product_id: productId,
        primary_variant_id: primaryVariantId || null,
        warehouse_id: warehouseId,
        quantity_in_stock: Math.max(0, delta),
        quantity_reserved: 0,
      })
    }
    if (insertRes.error) {
      // sans primary_variant_id
      insertRes = await tryInsert({
        product_id: productId,
        warehouse_id: warehouseId,
        quantity_in_stock: Math.max(0, delta),
        quantity_reserved: 0,
      })
    }
    if (insertRes.error) {
      // sans warehouse_id
      insertRes = await tryInsert({
        product_id: productId,
        quantity_in_stock: Math.max(0, delta),
        quantity_reserved: 0,
      })
    }
    if (insertRes.error) {
      // minimal absolu
      insertRes = await tryInsert({
        product_id: productId,
        quantity_in_stock: Math.max(0, delta),
      })
    }
    if (insertRes.error) throw insertRes.error
  }

  // Backfill: pour chaque achat reçu sans warehouse_id, on l'attribue au premier
  // dépôt (stock 1) et on applique les quantités achetées au stock de ce dépôt.
  const syncOldPurchasesToFirstWarehouse = async () => {
    if (syncingOldPurchases) return
    if (warehouses.length === 0) {
      alert('لا يوجد أي مستودع. أنشئ مستودعاً أولاً.')
      return
    }
    const targetWarehouse = warehouses[0]
    const ok = confirm(
      `سيتم ترحيل جميع المشتريات السابقة بدون مستودع إلى "${targetWarehouse.name}". متابعة؟`
    )
    if (!ok) return

    setSyncingOldPurchases(true)
    try {
      const syncMarker = `[warehouse-sync:${targetWarehouse.id}]`

      // Charger les achats reçus SANS dépôt et non encore synchronisés.
      // Les achats déjà enregistrés sur un dépôt ont crédité warehouse_stock à
      // leur création : les reprendre ici doublait leur stock.
      const { data: oldPurchases, error: fetchErr } = await supabase
        .from('purchases')
        .select('id, items, status, notes, warehouse_id')
        .eq('status', 'received')
        .is('warehouse_id', null)

      if (fetchErr) throw fetchErr

      const list = ((oldPurchases || []) as any[]).filter((p) => !String(p.notes || '').includes(syncMarker))
      if (list.length === 0) {
        alert('لا توجد مشتريات سابقة بحاجة إلى مزامنة.')
        return
      }

      let migratedCount = 0
      for (const p of list) {
        const items = Array.isArray(p.items) ? p.items : []
        for (const it of items) {
          const productId = it.product_id
          if (!productId) continue
          const baseQty = Number(it.base_quantity ?? it.quantity ?? 0) || 0
          if (baseQty <= 0) continue

          // 1) warehouse_stock — source de vérité par dépôt
          // (la table `stock` étant globale avec UNIQUE(product_id), elle n'est
          // plus utilisée ici pour éviter les conflits.)
          try {
            const { data: existingWS } = await supabase
              .from('warehouse_stock')
              .select('id, quantity')
              .eq('warehouse_id', targetWarehouse.id)
              .eq('product_id', productId)
              .maybeSingle()

            if (existingWS?.id) {
              const nextQty = Math.max(0, (Number((existingWS as any).quantity) || 0) + baseQty)
              await supabase
                .from('warehouse_stock')
                .update({ quantity: nextQty, updated_at: new Date().toISOString() })
                .eq('id', (existingWS as any).id)
            } else {
              await supabase
                .from('warehouse_stock')
                .insert({
                  warehouse_id: targetWarehouse.id,
                  product_id: productId,
                  quantity: Math.max(0, baseQty),
                  min_alert_level: 0,
                })
            }
          } catch (e) {
            console.warn('warehouse_stock sync skipped for purchase', p.id, e)
          }
        }

        // Marquer l'achat comme synchronisé pour ne pas le retraiter
        const existingNotes = String(p.notes || '').trim()
        const nextNotes = existingNotes ? `${existingNotes}\n${syncMarker}` : syncMarker
        // Rattacher l'achat au dépôt (il n'est plus « sans dépôt » : une
        // suppression ultérieure retirera le stock de CE dépôt uniquement).
        await supabase
          .from('purchases')
          .update({ notes: nextNotes, warehouse_id: targetWarehouse.id })
          .eq('id', p.id)

        migratedCount += 1
      }

      alert(`✅ تمت مزامنة ${migratedCount} فاتورة شراء إلى "${targetWarehouse.name}"`)
      await loadPurchases()
    } catch (err) {
      console.error('syncOldPurchasesToFirstWarehouse error:', err)
      alert('❌ حدث خطأ أثناء المزامنة. راجع الكونسول.')
    } finally {
      setSyncingOldPurchases(false)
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
        paidAmount = purchaseForm.paid_amount ? parseFloat(purchaseForm.paid_amount) : 0
        paymentStatus = paidAmount >= totalAmount ? 'paid' : (paidAmount > 0 ? 'partial' : 'pending')
      }
      
      const remainingAmount = Math.max(0, totalAmount - paidAmount)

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
        notes: purchaseForm.notes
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

      // Ajouter les produits au stock
      if (purchaseForm.status === 'received' && purchaseForm.warehouse_id) {
        for (const item of purchaseItems) {
          if (!item.product_id || !purchaseForm.warehouse_id) continue
          const baseQuantity = Number(item.base_quantity ?? item.quantity ?? 0) || 0
          const unitPrice = Number(item.unit_price) || 0
          const unitType = item.unit_type || 'kilo'
          const packagingMode = item.packaging_mode || 'none'
          const primaryVariantId = item.primary_variant_id

          // 1) Mettre à jour warehouse_stock — SOURCE DE VÉRITÉ par dépôt
          // (la table `stock` est globale avec UNIQUE(product_id) chez vous,
          // donc inutilisable pour le multi-dépôt; on ne l'écrit plus.)
          try {
            const { data: existingWS } = await supabase
              .from('warehouse_stock')
              .select('id, quantity')
              .eq('warehouse_id', purchaseForm.warehouse_id)
              .eq('product_id', item.product_id)
              .maybeSingle()

            if (existingWS?.id) {
              const nextQty = Math.max(0, (Number((existingWS as any).quantity) || 0) + baseQuantity)
              await supabase
                .from('warehouse_stock')
                .update({ quantity: nextQty, updated_at: new Date().toISOString() })
                .eq('id', (existingWS as any).id)
            } else {
              await supabase
                .from('warehouse_stock')
                .insert({
                  warehouse_id: purchaseForm.warehouse_id,
                  product_id: item.product_id,
                  quantity: Math.max(0, baseQuantity),
                  min_alert_level: 0,
                })
            }
          } catch (wsErr) {
            // table warehouse_stock peut ne pas exister selon le schéma; on ignore proprement
            console.warn('warehouse_stock sync skipped:', wsErr)
          }

          // 2) Mettre à jour le stock total du produit avec coût moyen pondéré
          const { data: product } = await supabase
            .from('products')
            .select('stock, cost_price')
            .eq('id', item.product_id)
            .single()

          if (product) {
            const oldStock = Number(product.stock) || 0
            const oldCost = Number(product.cost_price) || 0
            const newStock = oldStock + baseQuantity
            const newCost = newStock > 0
              ? ((oldStock * oldCost) + ((Number(item.quantity) || 0) * unitPrice)) / newStock
              : oldCost

            await supabase
              .from('products')
              .update({
                stock: newStock,
                cost_price: newCost
              })
              .eq('id', item.product_id)
          }

          // 2bis) Incrémenter stock.quantity_in_stock — SOURCE LUE PAR LA CAISSE.
          // Le POS lit l'affichage du stock depuis cette table (POSPage loadProducts)
          // et la décrémente à chaque vente. On la met à jour ici avec la MÊME
          // résolution de ligne que le POS: variante primaire -> NULL -> première.
          try {
            const { data: stockRows } = await supabase
              .from('stock')
              .select('id, quantity_in_stock, primary_variant_id')
              .eq('product_id', item.product_id)

            let stockRow: any = null
            if (Array.isArray(stockRows) && stockRows.length > 0) {
              stockRow = (primaryVariantId
                ? stockRows.find((r: any) => r.primary_variant_id === primaryVariantId)
                : null)
                || stockRows.find((r: any) => r.primary_variant_id === null)
                || stockRows[0]
            }

            if (stockRow?.id) {
              const nextInStock = Math.max(0, (Number(stockRow.quantity_in_stock) || 0) + baseQuantity)
              await supabase
                .from('stock')
                .update({ quantity_in_stock: nextInStock })
                .eq('id', stockRow.id)
            } else {
              // Aucune ligne: créer en cascade (rich -> minimal) pour tolérer les schémas variés
              const tryInsertStock = async (payload: Record<string, any>) =>
                await supabase.from('stock').insert(payload)
              let ins = await tryInsertStock({
                product_id: item.product_id,
                primary_variant_id: primaryVariantId || null,
                quantity_in_stock: Math.max(0, baseQuantity),
                quantity_reserved: 0,
              })
              if (ins.error) ins = await tryInsertStock({
                product_id: item.product_id,
                quantity_in_stock: Math.max(0, baseQuantity),
              })
              if (ins.error) console.warn('stock.quantity_in_stock insert skipped:', ins.error.message)
            }
          } catch (stockErr) {
            console.warn('stock.quantity_in_stock sync skipped:', stockErr)
          }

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
                  variant_name: unitVariant.variant_name || 'وحدة',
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
                  variant_name: 'وحدة',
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
                  variant_name: unitVariant.variant_name || 'وحدة',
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
                  variant_name: 'وحدة',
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
        bank_name: '',
        check_number: '',
        check_date: '',
        check_deposit_date: '',
        credit_due_date: '',
        notes: '',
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
  const openPaymentModal = (purchase: Purchase) => {
    setSelectedPurchase(purchase)
    setPaymentForm({
      amount: purchase.remaining_amount.toString(),
      payment_method: 'cash',
      payment_date: new Date().toISOString().split('T')[0],
      notes: ''
    })
    setShowPaymentModal(true)
  }

  const handleAddPayment = async () => {
    if (!selectedPurchase || !paymentForm.amount) return
    if (saving) return
    setSaving(true)
    try {
      const amount = parseFloat(paymentForm.amount)
      const newPaidAmount = selectedPurchase.paid_amount + amount
      const newRemainingAmount = Math.max(0, selectedPurchase.total_amount - newPaidAmount)
      const newPaymentStatus = newRemainingAmount === 0 ? 'paid' : (newPaidAmount > 0 ? 'partial' : 'pending')

      // Mettre à jour la facture
      await supabase
        .from('purchases')
        .update({
          paid_amount: newPaidAmount,
          remaining_amount: newRemainingAmount,
          payment_status: newPaymentStatus
        })
        .eq('id', selectedPurchase.id)

      // Ajouter l'enregistrement de paiement
      const { error: paymentInsertError } = await supabase
        .from('purchase_payments')
        .insert({
          purchase_id: selectedPurchase.id,
          amount: amount,
          payment_method: paymentForm.payment_method,
          payment_date: paymentForm.payment_date,
          notes: paymentForm.notes,
          created_at: new Date().toISOString()
        })

      if (paymentInsertError && !['PGRST302', 'PGRST204', 'PGRST205'].includes(paymentInsertError.code)) {
        console.warn('purchase_payments insert failed', paymentInsertError)
      }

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
    try {
      const { data } = await supabase
        .from('purchases')
        .select('*, supplier:suppliers(*)')
        .eq('id', purchase.id)
        .single()

      const fullPurchase = (data as Purchase) || purchase
      setEditingPurchase(fullPurchase)
      setEditPurchaseItems(parsePurchaseItems(fullPurchase.items).map(resolvePrimaryVariantForItem))
      setShowEditPurchaseModal(true)
    } catch (error) {
      console.error('Error loading purchase for edit:', error)
      alert('تعذر تحميل بيانات الفاتورة للتعديل')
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
  const reversePurchaseLineStock = async (item: PurchaseLineItem, warehouseId?: string) => {
    const productId = String(item.product_id || '')
    if (!productId) return
    const baseQty = Number(item.base_quantity ?? calculateBaseQuantityFromLine(item)) || 0
    if (baseQty <= 0) return

    const unitType = item.unit_type || 'kilo'
    const packagingMode = item.packaging_mode || 'none'
    const primaryVariantId = item.primary_variant_id
    const quantity = Number(item.quantity) || 0
    const unitsPerCarton = item.units_per_carton && item.units_per_carton > 0 ? Number(item.units_per_carton) : 1
    const weightPerUnit = item.weight_per_unit && item.weight_per_unit > 0 ? Number(item.weight_per_unit) : 1

    // 1) products.stock (coût laissé inchangé)
    try {
      const { data: product } = await supabase
        .from('products')
        .select('stock')
        .eq('id', productId)
        .single()
      if (product) {
        await supabase
          .from('products')
          .update({ stock: Math.max(0, (Number(product.stock) || 0) - baseQty) })
          .eq('id', productId)
      }
    } catch (e) {
      console.warn('reverse products.stock skipped:', e)
    }

    // 2) stock.quantity_in_stock (source lue par la caisse) — même résolution
    // de ligne que le POS et que la création (variante primaire -> NULL -> première)
    try {
      const { data: stockRows } = await supabase
        .from('stock')
        .select('id, quantity_in_stock, primary_variant_id')
        .eq('product_id', productId)
      if (Array.isArray(stockRows) && stockRows.length > 0) {
        const stockRow = (primaryVariantId
          ? stockRows.find((r: any) => r.primary_variant_id === primaryVariantId)
          : null)
          || stockRows.find((r: any) => r.primary_variant_id === null)
          || stockRows[0]
        if (stockRow?.id) {
          await supabase
            .from('stock')
            .update({ quantity_in_stock: Math.max(0, (Number(stockRow.quantity_in_stock) || 0) - baseQty) })
            .eq('id', stockRow.id)
        }
      }
    } catch (e) {
      console.warn('reverse stock.quantity_in_stock skipped:', e)
    }

    // 3) warehouse_stock (par dépôt, lue par StockPage) — uniquement le dépôt de
    // l'achat. Sans dépôt, l'achat n'a jamais crédité warehouse_stock : avant,
    // on retirait la quantité de CHAQUE dépôt possédant le produit.
    if (!warehouseId) {
      console.warn('reverse warehouse_stock ignoré : achat sans dépôt', productId)
    } else try {
      const { data: wsRows } = await supabase
        .from('warehouse_stock')
        .select('id, quantity')
        .eq('product_id', productId)
        .eq('warehouse_id', warehouseId)
      for (const ws of (wsRows || [])) {
        await supabase
          .from('warehouse_stock')
          .update({
            quantity: Math.max(0, (Number((ws as any).quantity) || 0) - baseQty),
            updated_at: new Date().toISOString(),
          })
          .eq('id', (ws as any).id)
      }
    } catch (e) {
      console.warn('reverse warehouse_stock skipped:', e)
    }

    // 4) product_variants — décrément SÉLECTIF (par unit_type + primary_variant),
    // dans les bonnes unités, en miroir de la création.
    const decVar = async (uType: string, amount: number) => {
      if (!(amount > 0)) return
      let q = supabase
        .from('product_variants')
        .select('*')
        .eq('product_id', productId)
        .eq('unit_type', uType)
      if (primaryVariantId) q = q.eq('primary_variant_id', primaryVariantId)
      let res = await q
      if (res.error && primaryVariantId && isMissingColumnError(res.error, 'primary_variant_id')) {
        res = await supabase
          .from('product_variants')
          .select('*')
          .eq('product_id', productId)
          .eq('unit_type', uType)
      }
      if (res.error) return
      const variants = res.data || []
      const variant = (uType === 'kilo' || uType === 'litre')
        ? variants.find((v: any) => !v.quantity_contained || Number(v.quantity_contained) <= 1 || v.variant_name === uType)
        : variants[0]
      if (variant?.id) {
        await supabase
          .from('product_variants')
          .update({ stock: Math.max(0, (Number(variant.stock) || 0) - amount) })
          .eq('id', variant.id)
      }
    }

    // variante principale (kilo/litre en unités de base, sinon en quantité)
    await decVar(unitType, (unitType === 'kilo' || unitType === 'litre') ? baseQty : quantity)

    // dérivée "unité" quand achat par carton / paquet / sac
    if ((unitType === 'carton' || unitType === 'paquet' || unitType === 'sac') && unitsPerCarton > 1) {
      await decVar('unit', quantity * unitsPerCarton)
    }

    // dérivées "carton" + "unité" quand achat kilo/litre avec emballage carton
    if ((unitType === 'kilo' || unitType === 'litre') && packagingMode === 'carton' && item.units_per_carton && item.weight_per_unit) {
      const cartonWeight = unitsPerCarton * weightPerUnit
      await decVar('carton', cartonWeight > 0 ? baseQty / cartonWeight : 0)
      await decVar('unit', weightPerUnit > 0 ? baseQty / weightPerUnit : 0)
    }
  }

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
      const taxAmount = subtotalUpdated * (taxRate / 100)
      const totalAmount = subtotalUpdated + taxAmount
      const paidAmount = editingPurchase.paid_amount || 0
      const remainingAmount = Math.max(0, totalAmount - paidAmount)
      const paymentStatus = remainingAmount === 0 ? 'paid' : (paidAmount > 0 ? 'partial' : 'pending')

      // Ajuster stocks pour chaque produit selon delta
      for (const newItem of updatedItems) {
        if (!newItem.product_id) continue
        const oldItem = normalizedOldItems.find(i =>
          i.product_id === newItem.product_id && (i.primary_variant_id || '') === (newItem.primary_variant_id || '')
        )
        const oldBaseQty = oldItem ? Number(oldItem.base_quantity ?? calculateBaseQuantityFromLine(oldItem)) || 0 : 0
        const newBaseQty = Number(newItem.base_quantity ?? calculateBaseQuantityFromLine(newItem)) || 0
        const delta = newBaseQty - oldBaseQty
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

        // Stock global (table `stock`, lue par la caisse)
        if (editingPurchase.warehouse_id) {
          await upsertWarehouseStock({
            productId: newItem.product_id,
            primaryVariantId,
            warehouseId: editingPurchase.warehouse_id,
            delta,
            costPrice: unitPrice,
          })
        }

        // Stock par dépôt (table `warehouse_stock`, lue par StockPage et décrémentée
        // par le POS) — ajustée par delta pour rester cohérente avec la vente.
        if (editingPurchase.warehouse_id && delta !== 0) {
          try {
            const { data: existingWS } = await supabase
              .from('warehouse_stock')
              .select('id, quantity')
              .eq('warehouse_id', editingPurchase.warehouse_id)
              .eq('product_id', newItem.product_id)
              .maybeSingle()

            if (existingWS?.id) {
              const nextQty = Math.max(0, (Number((existingWS as any).quantity) || 0) + delta)
              await supabase
                .from('warehouse_stock')
                .update({ quantity: nextQty, updated_at: new Date().toISOString() })
                .eq('id', (existingWS as any).id)
            } else if (delta > 0) {
              await supabase
                .from('warehouse_stock')
                .insert({
                  warehouse_id: editingPurchase.warehouse_id,
                  product_id: newItem.product_id,
                  quantity: Math.max(0, delta),
                  min_alert_level: 0,
                })
            }
          } catch (wsErr) {
            console.warn('warehouse_stock edit sync skipped:', wsErr)
          }
        }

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

          await supabase
            .from('products')
            .update({
              stock: newStock,
              cost_price: newCost
            })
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
                variant_name: 'وحدة',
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
      }

      // Lignes retirées pendant l'édition: reprendre leur stock, sinon la
      // marchandise de la ligne supprimée resterait "fantôme" dans le stock.
      for (const oldItem of normalizedOldItems) {
        const stillPresent = updatedItems.some(n =>
          n.product_id === oldItem.product_id &&
          (n.primary_variant_id || '') === (oldItem.primary_variant_id || '')
        )
        if (!stillPresent) {
          await reversePurchaseLineStock(oldItem, editingPurchase.warehouse_id)
        }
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

  const handleDeletePurchase = async (purchase: Purchase) => {
    if (!confirm(`هل أنت متأكد من حذف فاتورة الشراء ${purchase.purchase_number}؟\nسيتم أيضا خصم الكميات من المخزون!`)) {
      return
    }

    try {
      // Retirer les quantités du stock pour chaque produit de la facture —
      // UNIQUEMENT si la facture avait réellement ajouté du stock (status
      // 'received'). Une facture 'pending'/'cancelled' n'a jamais incrémenté le
      // stock, donc la décrémenter ferait baisser les quantités à tort.
      if (purchase.status === 'received' && purchase.items && purchase.items.length > 0) {
        const warehouseId = String((purchase as any).warehouse_id || '') || undefined
        for (const item of purchase.items) {
          await reversePurchaseLineStock(item, warehouseId)
        }
      }

      // Supprimer les enregistrements de paiement
      const { error: delPaymentsError } = await supabase
        .from('purchase_payments')
        .delete()
        .eq('purchase_id', purchase.id)

      if (delPaymentsError && !['PGRST204', 'PGRST302', 'PGRST205'].includes(delPaymentsError.code)) {
        console.warn('Erreur suppression paiements', delPaymentsError)
      }

      // Supprimer la facture
      await supabase
        .from('purchases')
        .delete()
        .eq('id', purchase.id)

      alert('✅ تم حذف الفاتورة وخصم الكميات من المخزون بنجاح')
      await loadPurchases()
      await loadProducts() // Recharger les produits pour mettre à jour les stocks affichés
    } catch (error) {
      console.error('Error deleting purchase:', error)
      alert('❌ حدث خطأ أثناء حذف الفاتورة')
    }
  }

  const filteredPurchases = purchases.filter(purchase =>
    purchase.items?.some(item => 
      item.product_name_ar?.toLowerCase().includes(searchTerm.toLowerCase()) ||
      item.product_sku?.toLowerCase().includes(searchTerm.toLowerCase())
    ) ||
    purchase.purchase_number?.toLowerCase().includes(searchTerm.toLowerCase()) ||
    purchase.supplier?.name_ar?.toLowerCase().includes(searchTerm.toLowerCase())
  )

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
            onClick={syncOldPurchasesToFirstWarehouse}
            disabled={syncingOldPurchases}
            className="bg-amber-600 text-white px-4 py-2 rounded-lg flex items-center gap-2 hover:bg-amber-700 disabled:opacity-60"
            title="ترحيل المشتريات السابقة بدون مستودع إلى أول مستودع (stock 1)"
          >
            {syncingOldPurchases ? '...' : 'مزامنة المشتريات السابقة'}
          </button>
          <button
            onClick={() => setShowCreatePurchaseModal(true)}
            className="bg-green-600 text-white px-4 py-2 rounded-lg flex items-center gap-2 hover:bg-green-700"
          >
            <Plus className="w-5 h-5" />
            فاتورة شراء جديدة
          </button>
        </div>
      </div>

      {/* البحث */}
      <div className="sticky top-0 z-20 bg-white rounded-xl shadow-lg p-6">
        <div className="relative">
          <Search className="absolute right-3 top-3 text-gray-400" size={20} />
          <input
            type="text"
            placeholder="ابحث عن فاتورة..."
            className="w-full pr-10 pl-4 py-3 border-2 border-gray-200 rounded-lg focus:border-green-500 focus:outline-none"
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
          />
        </div>
      </div>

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
            <table className="w-full">
              <thead className="bg-white text-black border-b">
                <tr>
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
                    <td className="px-6 py-4 font-bold text-gray-800">{purchase.purchase_number}</td>
                    <td className="px-6 py-4 text-gray-700">{purchase.supplier?.name_ar}</td>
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
                    <td className="px-6 py-4">{getStatusBadge(purchase.payment_status)}</td>
                    <td className="px-6 py-4">
                      <div className="flex items-center justify-center gap-2">
                        {purchase.payment_status !== 'paid' && (
                          <button
                            type="button"
                            onClick={() => openPaymentModal(purchase)}
                            className="bg-blue-100 text-blue-600 p-2 rounded-lg hover:bg-blue-200 transition-colors"
                            title="إضافة دفعة"
                          >
                            <CreditCard size={16} />
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => openEditPurchaseModal(purchase)}
                          className="bg-green-100 text-green-700 p-2 rounded-lg hover:bg-green-200 transition-colors"
                          title="تعديل الفاتورة"
                        >
                          <Edit size={16} />
                        </button>
                        <button
                          type="button"
                          onClick={() => openEditPurchaseModal(purchase)}
                          className="bg-gray-100 text-gray-600 p-2 rounded-lg hover:bg-gray-200 transition-colors"
                          title="عرض التفاصيل"
                        >
                          <Eye size={16} />
                        </button>
                        <button
                          type="button"
                          onClick={() => handleDeletePurchase(purchase)}
                          className="bg-red-100 text-red-600 p-2 rounded-lg hover:bg-red-200 transition-colors"
                          title="حذف الفاتورة"
                        >
                          <Trash2 size={16} />
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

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
                              const q = normalizeSearch(supplierSearch)
                              if (!q) return true
                              return normalizeSearch(s.name_ar).includes(q) || normalizeSearch(s.name_en || '').includes(q)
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
                            return normalizeSearch(s.name_ar).includes(q) || normalizeSearch(s.name_en || '').includes(q)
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

            {/* Popup d'édition de produit */}
            {showEditModal && editingItem && (
              <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50">
                <div className="bg-white rounded-2xl p-4 sm:p-5 w-full max-w-[420px] max-h-[92vh] overflow-y-auto shadow-2xl">
                  <h3 className="text-lg font-bold text-gray-800 mb-3">تعديل المنتج</h3>

                  <div className="mb-3">
                    <p className="text-xs text-gray-500 mb-1">المنتج:</p>
                    <p className="font-bold text-gray-800 text-sm">{editingItem.product_name_ar}</p>
                    <p className="text-[11px] text-gray-500">SKU: {editingItem.product_sku}</p>
                  </div>

                  {(primaryVariantsByProductId[editingItem.product_id] || []).length > 0 && (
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

                  <div className="space-y-3 text-sm">
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div>
                        <label className="block text-xs font-bold text-gray-700 mb-1">الكمية</label>
                        <button
                          type="button"
                          onClick={() =>
                            inputPad.open({
                              title: 'الكمية',
                              mode: 'number',
                              dir: 'ltr',
                              initialValue: editForm.quantity.toString(),
                              min: 1,
                              onConfirm: (v) => setEditForm({ ...editForm, quantity: parseInt(v) || 1 }),
                            })
                          }
                          className="w-full p-2 border rounded-lg text-left"
                        >
                          {editForm.quantity}
                        </button>
                      </div>
                      <div>
                        <label className="block text-xs font-bold text-gray-700 mb-1">سعر وحدة الشراء (MAD)</label>
                        <button
                          type="button"
                          onClick={() =>
                            inputPad.open({
                              title: 'سعر وحدة الشراء (MAD)',
                              mode: 'decimal',
                              dir: 'ltr',
                              initialValue: editForm.unit_price.toString(),
                              min: 0,
                              onConfirm: (v) => setEditForm({ ...editForm, unit_price: parseFloat(v) || 0 }),
                            })
                          }
                          className="w-full p-2 border rounded-lg text-left"
                        >
                          {editForm.unit_price}
                        </button>
                      </div>
                    </div>

                    <div>
                      <label className="block text-xs font-bold text-gray-700 mb-1">وحدة الشراء</label>
                      <select
                        value={editForm.unit_type}
                        onChange={(e) => {
                          const newUnit = e.target.value as UnitType
                          setEditForm(prev => ({
                            ...prev,
                            unit_type: newUnit,
                            packaging_mode: (newUnit === 'kilo' || newUnit === 'litre') ? prev.packaging_mode : 'none'
                          }))
                        }}
                        className="w-full p-2 border rounded-lg bg-white"
                      >
                        <option value="kilo">كيلو</option>
                        <option value="litre">لتر</option>
                        <option value="carton">كرتون</option>
                        <option value="paquet">باكيت</option>
                        <option value="sac">كيس</option>
                        <option value="unit">وحدة</option>
                      </select>
                    </div>

                    {(editForm.unit_type === 'kilo' || editForm.unit_type === 'litre') && (
                      <div>
                        <label className="block text-xs font-bold text-gray-700 mb-1">خيارات التعبئة</label>
                        <div className="grid grid-cols-2 gap-2 text-xs">
                          {[
                            { key: 'none', label: 'بدون' },
                            { key: 'carton', label: 'يوجد كرتون' },
                            { key: 'sachet', label: 'يوجد كيس/ساشي' },
                          ].map(option => (
                            <button
                              key={option.key}
                              type="button"
                              onClick={() => setEditForm({ ...editForm, packaging_mode: option.key as 'none' | 'carton' | 'sachet' })}
                              className={`border rounded-lg py-2 ${editForm.packaging_mode === option.key ? 'border-green-500 text-green-600 font-bold' : 'border-gray-200 text-gray-600'}`}
                            >
                              {option.label}
                            </button>
                          ))}
                        </div>
                      </div>
                    )}

                    {(editForm.unit_type === 'carton' || ((editForm.unit_type === 'kilo' || editForm.unit_type === 'litre') && editForm.packaging_mode === 'carton')) && (
                      <div>
                        <div className="flex items-center justify-between mb-1">
                          <label className="block text-xs font-bold text-gray-700">عدد الوحدات في الكرتون (اختياري)</label>
                          {editForm.units_per_carton !== null && (
                            <button
                              type="button"
                              onClick={() => setEditForm({ ...editForm, units_per_carton: null })}
                              className="text-xs text-red-500 hover:underline"
                            >
                              مسح
                            </button>
                          )}
                        </div>
                        <button
                          type="button"
                          onClick={() =>
                            inputPad.open({
                              title: 'عدد الوحدات في الكرتون',
                              mode: 'number',
                              dir: 'ltr',
                              initialValue: editForm.units_per_carton?.toString() || '',
                              min: 1,
                              onConfirm: (v) => {
                                const parsed = parseInt(v)
                                setEditForm({ ...editForm, units_per_carton: Number.isNaN(parsed) ? null : parsed })
                              },
                            })
                          }
                          className="w-full p-2 border rounded-lg text-left"
                        >
                          {editForm.units_per_carton ?? 'غير محدد'}
                        </button>
                      </div>
                    )}

                    {(editForm.unit_type !== 'kilo' && editForm.unit_type !== 'litre' || editForm.packaging_mode !== 'none') && (
                      <div>
                        <div className="flex items-center justify-between mb-1">
                          <label className="block text-xs font-bold text-gray-700">
                            {(editForm.unit_type === 'litre' ? 'سعة/لتر لكل وحدة' : 'وزن الوحدة')} ({(editForm.unit_type === 'carton' || ((editForm.unit_type === 'kilo' || editForm.unit_type === 'litre') && editForm.packaging_mode === 'carton')) ? 'داخل الكرتون' : (editForm.unit_type === 'sac' || ((editForm.unit_type === 'kilo' || editForm.unit_type === 'litre') && editForm.packaging_mode === 'sachet')) ? 'الكيس' : 'الوحدة'}) - اختياري
                          </label>
                          {editForm.weight_per_unit !== null && (
                            <button
                              type="button"
                              onClick={() => setEditForm({ ...editForm, weight_per_unit: null })}
                              className="text-xs text-red-500 hover:underline"
                            >
                              مسح
                            </button>
                          )}
                        </div>
                        <button
                          type="button"
                          onClick={() =>
                            inputPad.open({
                              title: editForm.unit_type === 'litre' ? 'سعة/لتر لكل وحدة' : 'وزن الوحدة (كغ)',
                              mode: 'decimal',
                              dir: 'ltr',
                              initialValue: editForm.weight_per_unit?.toString() || '',
                              min: 0,
                              onConfirm: (v) => {
                                const parsed = parseFloat(v)
                                setEditForm({ ...editForm, weight_per_unit: Number.isNaN(parsed) ? null : parsed })
                              },
                            })
                          }
                          className="w-full p-2 border rounded-lg text-left"
                        >
                          {editForm.weight_per_unit ?? 'غير محدد'}
                        </button>
                        <p className="text-[11px] text-gray-500 mt-1">يمكن تركه فارغًا إذا لم تكن هذه المعلومة متوفرة.</p>
                      </div>
                    )}

                    {(() => {
                      const totalCost = editForm.quantity * editForm.unit_price
                      const baseQty = calculateBaseQuantity(editForm)
                      const baseCost = baseQty > 0 ? totalCost / baseQty : 0
                      let packagingInfo: {
                        packagesLabel: string
                        packagesCount: number
                        unitsCount: number
                        costPerPackage: number
                        costPerUnit: number
                      } | null = null

                      const hasPackagingQuantities = (editForm.units_per_carton ?? 0) > 0 && (editForm.weight_per_unit ?? 0) > 0
                      if ((editForm.unit_type === 'kilo' || editForm.unit_type === 'litre') && editForm.packaging_mode !== 'none' && hasPackagingQuantities) {
                        const kilosPerPackage = (editForm.units_per_carton || 0) * (editForm.weight_per_unit || 0)
                        if (kilosPerPackage > 0) {
                          const packagesCount = editForm.quantity / kilosPerPackage
                          const unitsCount = packagesCount * (editForm.units_per_carton || 0)
                          const costPerPackage = kilosPerPackage * editForm.unit_price
                          const costPerUnit = (editForm.weight_per_unit || 0) * editForm.unit_price
                          packagingInfo = {
                            packagesLabel: editForm.packaging_mode === 'carton' ? 'الكراتين المحسوبة' : 'الأكياس المحسوبة',
                            packagesCount,
                            unitsCount,
                            costPerPackage,
                            costPerUnit,
                          }
                        }
                      }

                      return (
                        <div className="bg-gray-50 rounded-lg p-2.5 space-y-1 text-xs">
                          <div className="flex justify-between">
                            <span className="text-gray-600">المجموع:</span>
                            <span className="font-bold text-green-600">{totalCost.toFixed(2)} MAD</span>
                          </div>
                          <div className="flex justify-between">
                            <span className="text-gray-600">الكمية الأساسية المضافة:</span>
                            <span className="font-bold text-gray-800">{baseQty.toFixed(2)}</span>
                          </div>
                          <div className="flex justify-between">
                            <span className="text-gray-600">التكلفة لكل وحدة أساسية:</span>
                            <span className="font-bold text-gray-800">{baseCost.toFixed(2)} MAD</span>
                          </div>
                          {packagingInfo && (
                            <div className="pt-2 mt-1 border-t border-dashed border-gray-200 space-y-1">
                              <div className="flex justify-between">
                                <span className="text-gray-600">{packagingInfo.packagesLabel}:</span>
                                <span className="font-bold text-gray-800">{packagingInfo.packagesCount.toFixed(2)}</span>
                              </div>
                              <div className="flex justify-between">
                                <span className="text-gray-600">عدد الوحدات/القطع:</span>
                                <span className="font-bold text-gray-800">{packagingInfo.unitsCount.toFixed(2)}</span>
                              </div>
                              <div className="flex justify-between">
                                <span className="text-gray-600">التكلفة لكل {editForm.packaging_mode === 'carton' ? 'كرتون' : 'كيس'}:</span>
                                <span className="font-bold text-gray-800">{packagingInfo.costPerPackage.toFixed(2)} MAD</span>
                              </div>
                              <div className="flex justify-between">
                                <span className="text-gray-600">التكلفة لكل وحدة/قطعة:</span>
                                <span className="font-bold text-gray-800">{packagingInfo.costPerUnit.toFixed(2)} MAD</span>
                              </div>
                            </div>
                          )}
                        </div>
                      )
                    })()}
                  </div>

                  <div className="flex gap-2 mt-5 text-sm">
                    <button
                      onClick={() => setShowEditModal(false)}
                      className="flex-1 bg-gray-200 text-gray-800 py-2 rounded-lg hover:bg-gray-300 font-bold"
                    >
                      إلغاء
                    </button>
                    <button
                      onClick={saveEdit}
                      className="flex-1 bg-blue-600 text-white py-2 rounded-lg hover:bg-blue-700 font-bold"
                    >
                      حفظ
                    </button>
                  </div>
                </div>
              </div>
            )}

            {/* Popup d'ajout de paiement */}
            {showPaymentModal && selectedPurchase && (
              <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50">
                <div className="bg-white rounded-xl p-6 w-full max-w-md">
                  <h3 className="text-xl font-bold text-gray-800 mb-4">إضافة دفعة</h3>
                  
                  <div className="mb-4">
                    <p className="text-sm text-gray-600 mb-2">فاتورة:</p>
                    <p className="font-bold text-gray-800">{selectedPurchase.purchase_number}</p>
                    <p className="text-sm text-gray-600">المورد: {selectedPurchase.supplier?.name_ar}</p>
                    <div className="mt-2 p-3 bg-gray-50 rounded-lg">
                      <div className="flex justify-between text-sm">
                        <span className="text-gray-600">الإجمالي:</span>
                        <span className="font-bold">{selectedPurchase.total_amount.toFixed(2)} MAD</span>
                      </div>
                      <div className="flex justify-between text-sm">
                        <span className="text-gray-600">المدفوع:</span>
                        <span className="font-bold text-green-600">{selectedPurchase.paid_amount.toFixed(2)} MAD</span>
                      </div>
                      <div className="flex justify-between text-sm font-bold">
                        <span className="text-red-600">المتبقي:</span>
                        <span className="text-red-600">{selectedPurchase.remaining_amount.toFixed(2)} MAD</span>
                      </div>
                    </div>
                  </div>

                  <div className="space-y-4">
                    <div>
                      <label className="block text-sm font-bold text-gray-700 mb-1">المبلغ *</label>
                      <button
                        type="button"
                        onClick={() =>
                          inputPad.open({
                            title: 'المبلغ *',
                            mode: 'decimal',
                            dir: 'ltr',
                            initialValue: paymentForm.amount || '0',
                            min: 0.01,
                            max: selectedPurchase.remaining_amount,
                            onConfirm: (v) => setPaymentForm({ ...paymentForm, amount: v }),
                          })
                        }
                        className="w-full p-2 border rounded-lg text-left"
                      >
                        {paymentForm.amount || '0'}
                      </button>
                    </div>

                    <div>
                      <label className="block text-sm font-bold text-gray-700 mb-1">طريقة الدفع *</label>
                      <select
                        value={paymentForm.payment_method}
                        onChange={(e) => setPaymentForm({ ...paymentForm, payment_method: e.target.value as any })}
                        className="w-full p-2 border rounded-lg"
                      >
                        <option value="cash">نقدي</option>
                        <option value="transfer">تحويل بنكي</option>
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
                      <label className="block text-sm font-bold text-gray-700 mb-1">ملاحظات</label>
                      <textarea
                        value={paymentForm.notes}
                        onChange={(e) => setPaymentForm({ ...paymentForm, notes: e.target.value })}
                        className="w-full p-2 border rounded-lg"
                        rows={3}
                        placeholder="ملاحظات إضافية..."
                      />
                    </div>
                  </div>

                  <div className="flex gap-3 mt-6">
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
                </div>
              </div>
            )}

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
      {/* Modals accessibles حتى عند إغلاق نافذة إنشاء الفاتورة */}
      {!showCreatePurchaseModal && showPaymentModal && selectedPurchase && (
        <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50">
          <div className="bg-white rounded-xl p-6 w-full max-w-xl" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between mb-4">
              <h3 className="text-xl font-bold text-gray-800">إضافة دفعة</h3>
              <button onClick={() => setShowPaymentModal(false)} className="text-gray-500 hover:text-gray-700">
                <X size={24} />
              </button>
            </div>

            <div className="grid grid-cols-2 gap-4">
              <div>
                <label className="block text-sm font-bold text-gray-700 mb-1">المبلغ</label>
                <input
                  type="number"
                  value={paymentForm.amount}
                  onChange={(e) => setPaymentForm({ ...paymentForm, amount: e.target.value })}
                  className="w-full p-2 border rounded-lg"
                />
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

              <div className="col-span-2">
                <label className="block text-sm font-bold text-gray-700 mb-1">ملاحظات</label>
                <textarea
                  value={paymentForm.notes}
                  onChange={(e) => setPaymentForm({ ...paymentForm, notes: e.target.value })}
                  className="w-full p-2 border rounded-lg"
                  rows={3}
                  placeholder="ملاحظات إضافية..."
                />
              </div>
            </div>

            <div className="flex gap-3 mt-6">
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
          </div>
        </div>
      )}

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
              const newTax = newSubtotal * (taxRate / 100)
              const newTotal = newSubtotal + newTax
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
          <div className="bg-white rounded-2xl p-4 sm:p-5 w-full max-w-[420px] max-h-[92vh] overflow-y-auto shadow-2xl" onClick={(e) => e.stopPropagation()}>
            <h3 className="text-lg font-bold text-gray-800 mb-3">تعديل المنتج</h3>

            <div className="mb-3">
              <p className="text-xs text-gray-500 mb-1">المنتج:</p>
              <p className="font-bold text-gray-800 text-sm">{editingItem.product_name_ar}</p>
              <p className="text-[11px] text-gray-500">SKU: {editingItem.product_sku}</p>
            </div>

            <div className="space-y-3 text-sm">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-bold text-gray-700 mb-1">الكمية</label>
                  <button
                    type="button"
                    onClick={() =>
                      inputPad.open({
                        title: 'الكمية',
                        mode: 'number',
                        dir: 'ltr',
                        initialValue: editForm.quantity.toString(),
                        min: 1,
                        onConfirm: (v) => setEditForm({ ...editForm, quantity: parseInt(v) || 1 }),
                      })
                    }
                    className="w-full p-2 border rounded-lg text-left"
                  >
                    {editForm.quantity}
                  </button>
                </div>
                <div>
                  <label className="block text-xs font-bold text-gray-700 mb-1">سعر وحدة الشراء (MAD)</label>
                  <button
                    type="button"
                    onClick={() =>
                      inputPad.open({
                        title: 'سعر وحدة الشراء (MAD)',
                        mode: 'decimal',
                        dir: 'ltr',
                        initialValue: editForm.unit_price.toString(),
                        min: 0,
                        onConfirm: (v) => setEditForm({ ...editForm, unit_price: parseFloat(v) || 0 }),
                      })
                    }
                    className="w-full p-2 border rounded-lg text-left"
                  >
                    {editForm.unit_price}
                  </button>
                </div>
              </div>

              <div>
                <label className="block text-xs font-bold text-gray-700 mb-1">وحدة الشراء</label>
                <select
                  value={editForm.unit_type}
                  onChange={(e) => {
                    const newUnit = e.target.value as UnitType
                    setEditForm(prev => ({
                      ...prev,
                      unit_type: newUnit,
                      packaging_mode: (newUnit === 'kilo' || newUnit === 'litre') ? prev.packaging_mode : 'none'
                    }))
                  }}
                  className="w-full p-2 border rounded-lg bg-white"
                >
                  <option value="kilo">كيلو</option>
                  <option value="litre">لتر</option>
                  <option value="carton">كرتون</option>
                  <option value="paquet">باكيت</option>
                  <option value="sac">كيس</option>
                  <option value="unit">وحدة</option>
                </select>
              </div>

              {(editForm.unit_type === 'kilo' || editForm.unit_type === 'litre') && (
                <div>
                  <label className="block text-xs font-bold text-gray-700 mb-1">خيارات التعبئة للكِيلو</label>
                  <div className="grid grid-cols-2 gap-2 text-xs">
                    {[
                      { key: 'none', label: 'بدون' },
                      { key: 'carton', label: 'يوجد كرتون' },
                      { key: 'sachet', label: 'يوجد كيس/ساشي' },
                    ].map(option => (
                      <button
                        key={option.key}
                        type="button"
                        onClick={() => setEditForm(prev => ({ ...prev, packaging_mode: option.key as any }))}
                        className={`p-2 border rounded-lg ${editForm.packaging_mode === option.key ? 'bg-purple-100 border-purple-400' : 'bg-white'}`}
                      >
                        {option.label}
                      </button>
                    ))}
                  </div>

                  {editForm.packaging_mode === 'carton' && (
                    <div className="mt-3">
                      <label className="block text-xs font-bold text-gray-700 mb-1">عدد الوحدات في الكرتون</label>
                      <button
                        type="button"
                        onClick={() =>
                          inputPad.open({
                            title: 'عدد الوحدات في الكرتون',
                            mode: 'number',
                            dir: 'ltr',
                            initialValue: (editForm.units_per_carton || 0).toString(),
                            min: 1,
                            onConfirm: (v) => setEditForm({ ...editForm, units_per_carton: parseInt(v) || 1 }),
                          })
                        }
                        className="w-full p-2 border rounded-lg text-left"
                      >
                        {editForm.units_per_carton || 1}
                      </button>
                      <label className="block text-xs font-bold text-gray-700 mb-1 mt-3">وزن/كمية كل وحدة داخل الكرتون</label>
                      <button
                        type="button"
                        onClick={() =>
                          inputPad.open({
                            title: 'وزن/كمية كل وحدة داخل الكرتون',
                            mode: 'decimal',
                            dir: 'ltr',
                            initialValue: (editForm.weight_per_unit || 0).toString(),
                            min: 0.001,
                            onConfirm: (v) => setEditForm({ ...editForm, weight_per_unit: parseFloat(v) || 1 }),
                          })
                        }
                        className="w-full p-2 border rounded-lg text-left"
                      >
                        {editForm.weight_per_unit || 1}
                      </button>
                    </div>
                  )}

                  {editForm.packaging_mode === 'sachet' && (
                    <div className="mt-3">
                      <label className="block text-xs font-bold text-gray-700 mb-1">عدد/وزن كل كيس</label>
                      <button
                        type="button"
                        onClick={() =>
                          inputPad.open({
                            title: 'عدد/وزن كل كيس',
                            mode: 'decimal',
                            dir: 'ltr',
                            initialValue: (editForm.weight_per_unit || 0).toString(),
                            min: 0.001,
                            onConfirm: (v) => setEditForm({ ...editForm, weight_per_unit: parseFloat(v) || 1 }),
                          })
                        }
                        className="w-full p-2 border rounded-lg text-left"
                      >
                        {editForm.weight_per_unit || 1}
                      </button>
                    </div>
                  )}
                </div>
              )}

              {editForm.unit_type === 'carton' && (
                <div>
                  <label className="block text-xs font-bold text-gray-700 mb-1">عدد الوحدات في الكرتون</label>
                  <button
                    type="button"
                    onClick={() =>
                      inputPad.open({
                        title: 'عدد الوحدات في الكرتون',
                        mode: 'number',
                        dir: 'ltr',
                        initialValue: (editForm.units_per_carton || 0).toString(),
                        min: 1,
                        onConfirm: (v) => setEditForm({ ...editForm, units_per_carton: parseInt(v) || 1 }),
                      })
                    }
                    className="w-full p-2 border rounded-lg text-left"
                  >
                    {editForm.units_per_carton || 1}
                  </button>
                  <label className="block text-xs font-bold text-gray-700 mb-1 mt-3">الوزن/الكمية لكل وحدة</label>
                  <button
                    type="button"
                    onClick={() =>
                      inputPad.open({
                        title: 'الوزن/الكمية لكل وحدة داخل الكرتون',
                        mode: 'decimal',
                        dir: 'ltr',
                        initialValue: (editForm.weight_per_unit || 0).toString(),
                        min: 0.001,
                        onConfirm: (v) => setEditForm({ ...editForm, weight_per_unit: parseFloat(v) || 1 }),
                      })
                    }
                    className="w-full p-2 border rounded-lg text-left"
                  >
                    {editForm.weight_per_unit || 1}
                  </button>
                </div>
              )}
              {(editForm.unit_type === 'paquet' || editForm.unit_type === 'sac') && (
                <div>
                  <label className="block text-xs font-bold text-gray-700 mb-1">عدد الوحدات في الباكيت/الكيس</label>
                  <button
                    type="button"
                    onClick={() =>
                      inputPad.open({
                        title: 'عدد الوحدات في الباكيت/الكيس',
                        mode: 'number',
                        dir: 'ltr',
                        initialValue: (editForm.units_per_carton || 0).toString(),
                        min: 1,
                        onConfirm: (v) => setEditForm({ ...editForm, units_per_carton: parseInt(v) || 1 }),
                      })
                    }
                    className="w-full p-2 border rounded-lg text-left"
                  >
                    {editForm.units_per_carton || 1}
                  </button>
                  <label className="block text-xs font-bold text-gray-700 mb-1 mt-3">الوزن/الكمية لكل وحدة</label>
                  <button
                    type="button"
                    onClick={() =>
                      inputPad.open({
                        title: 'الوزن/الكمية لكل وحدة داخل الباكيت/الكيس',
                        mode: 'decimal',
                        dir: 'ltr',
                        initialValue: (editForm.weight_per_unit || 0).toString(),
                        min: 0.001,
                        onConfirm: (v) => setEditForm({ ...editForm, weight_per_unit: parseFloat(v) || 1 }),
                      })
                    }
                    className="w-full p-2 border rounded-lg text-left"
                  >
                    {editForm.weight_per_unit || 1}
                  </button>
                </div>
              )}

              {/* ملخص الأسعار والكمية الأساسية */}
              {(() => {
                const baseQty = calculateBaseQuantity(editForm)
                const total = editForm.quantity * editForm.unit_price
                const baseUnitCost = baseQty > 0 ? total / baseQty : 0
                const rawUnitsPerCarton = editForm.units_per_carton || 1
                const rawPieceWeight = editForm.weight_per_unit || 1
                const isCartonUnit = editForm.unit_type === 'carton'
                const isPaquetUnit = editForm.unit_type === 'paquet' || editForm.unit_type === 'sac'
                const isKiloCarton = (editForm.unit_type === 'kilo' || editForm.unit_type === 'litre') && editForm.packaging_mode === 'carton'
                const usesPack = isCartonUnit || isPaquetUnit || isKiloCarton

                // Mot de l'emballage (carton / باكيت / كيس) pour les libellés
                const packWord = isPaquetUnit ? (editForm.unit_type === 'sac' ? 'الكيس' : 'الباكيت') : 'الكرتون'
                const packCountLabel = isPaquetUnit
                  ? (editForm.unit_type === 'sac' ? 'عدد الأكياس المشتراة' : 'عدد الباكيتات المشتراة')
                  : 'عدد الكراتين المشتراة'

                const unitsPerCarton = usesPack ? rawUnitsPerCarton : 1
                const pieceWeight = usesPack ? rawPieceWeight : 1
                const cartonWeight = unitsPerCarton * pieceWeight // الوزن/الكمية الإجمالية للعبوة (بـ وحدة الأساس)

                const totalPieces = (isCartonUnit || isPaquetUnit)
                  ? editForm.quantity * unitsPerCarton
                  : (isKiloCarton && pieceWeight > 0 ? (editForm.quantity / pieceWeight) : editForm.quantity)

                const cartonCount = (isCartonUnit || isPaquetUnit)
                  ? editForm.quantity
                  : (isKiloCarton && unitsPerCarton > 0 ? (totalPieces / unitsPerCarton) : null)

                const cartonPrice = (isCartonUnit || isPaquetUnit)
                  ? editForm.unit_price
                  : (isKiloCarton ? editForm.unit_price * cartonWeight : null)

                const unitPriceInsideCarton = (isCartonUnit || isPaquetUnit)
                  ? (unitsPerCarton ? editForm.unit_price / unitsPerCarton : null)
                  : (isKiloCarton && unitsPerCarton > 0 ? (cartonPrice ?? 0) / unitsPerCarton : null)

                const costPerCartonUnit = unitPriceInsideCarton ?? baseUnitCost
                const cartonUnitsDisplay = usesPack ? unitsPerCarton : null
                const costLabel = cartonUnitsDisplay ? `التكلفة لكل وحدة داخل ${packWord}:` : 'التكلفة لكل وحدة:'
                const costValue = cartonUnitsDisplay ? costPerCartonUnit : baseUnitCost

                return (
                  <div className="mt-4 p-3 bg-gray-50 border rounded-lg space-y-2 text-sm">
                    <p className="font-bold text-gray-800">ملخص السعر والكمية</p>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                      <div className="flex justify-between"><span className="text-gray-600">المجموع:</span><span className="font-bold">{total.toFixed(2)} MAD</span></div>
                      <div className="flex justify-between"><span className="text-gray-600">الكمية الأساسية المضافة:</span><span className="font-bold">{baseQty.toFixed(2)}</span></div>
                      <div className="flex justify-between"><span className="text-gray-600">{costLabel}</span><span className="font-bold">{costValue.toFixed(2)} MAD</span></div>
                      {cartonCount !== null && (
                        <div className="flex justify-between"><span className="text-gray-600">{packCountLabel}:</span><span className="font-bold">{cartonCount}</span></div>
                      )}
                      {totalPieces !== null && (
                        <div className="flex justify-between"><span className="text-gray-600">إجمالي القطع/الوحدات:</span><span className="font-bold">{totalPieces}</span></div>
                      )}
                      {(editForm.unit_type === 'kilo' || editForm.unit_type === 'litre') && (
                        <div className="flex justify-between"><span className="text-gray-600">{editForm.unit_type === 'litre' ? 'سعر اللتر:' : 'سعر الكيلو:'}</span><span className="font-bold">{editForm.unit_price.toFixed(2)} MAD</span></div>
                      )}
                      {cartonUnitsDisplay && cartonPrice !== null && (
                        <div className="flex justify-between"><span className="text-gray-600">سعر {packWord}:</span><span className="font-bold">{cartonPrice.toFixed(2)} MAD</span></div>
                      )}
                      {cartonUnitsDisplay && (
                        <div className="flex justify-between"><span className="text-gray-600">عدد الوحدات في {packWord}:</span><span className="font-bold">{cartonUnitsDisplay}</span></div>
                      )}
                      {cartonUnitsDisplay && unitPriceInsideCarton !== null && (
                        <div className="flex justify-between"><span className="text-gray-600">سعر الوحدة داخل {packWord}:</span><span className="font-bold">{unitPriceInsideCarton.toFixed(3)} MAD</span></div>
                      )}
                    </div>
                  </div>
                )
              })()}
            </div>

            <div className="flex gap-2 mt-5 text-sm">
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
