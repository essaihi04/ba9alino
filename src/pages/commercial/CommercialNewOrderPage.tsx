import { useEffect, useState, useRef, useMemo, useCallback } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { supabase } from '../../lib/supabase'
import { keepRealClients, realClientsOnly } from '../../lib/commercialClients'
import { ArrowLeft, Camera, Plus, Minus, ShoppingCart, User, Check, Package, Navigation, MapPin, Image as ImageIcon, MessageCircle, ChevronDown, Trash2 } from 'lucide-react'
import { useInputPad } from '../../components/useInputPad'
import { normalizeSearch, recordMatches, searchMatches } from '../../utils/searchNormalize'
import ListSearchInput from '../../components/ListSearchInput'
import { CATEGORY_LABELS_AR, getTierShortLabel } from '../../utils/categoryLabels'
import SubmitButton from '../../components/SubmitButton'
import { goBack } from '../../lib/navigation'
import OrderPaymentFields from '../../components/OrderPaymentFields'
import { emptyOrderPay, orderPayDue, orderPayError, recordOrderPayment } from '../../lib/orderPayment'
import { mixedPricingOf } from '../../utils/mixedPrices'
import { fetchClientLastPrices, clientPriceKey, formatPriceDate, type ClientPriceHit } from '../../lib/clientPriceHistory'
import {
  allowsDecimalQuantity,
  availableSaleUnits,
  normalizeUnitType,
  piecesPerSaleUnit,
  pricesForSaleUnit,
  tierPricesOf,
  unitLabel,
} from '../../utils/units'
import { isProductCacheFresh } from '../../lib/productSync'
import { useCatalogSync } from '../../lib/useCatalogSync'
import { idbGet, idbSet } from '../../lib/offline/idb'
import { isBrowserOffline } from '../../lib/offline/network'

// Copie complète (produits, clients, catégories, promotions) gardée sur le
// téléphone : la page « طلب جديد » fonctionne sans connexion
const offlineCopyKey = (commercialId: string) => `commercial_new_order:${commercialId}`
import CategoryChips from '../../components/commercial/CategoryChips'
import { CommercialBottomNav } from '../../components/commercial/CommercialLayout'
import PromoProgress from '../../components/commercial/PromoProgress'
import OrderProductCard from '../../components/commercial/OrderProductCard'
import { compressImage } from '../../lib/imageCompress'

const PAGE_SIZE = 60

interface ProductVariant {
  price_a: number
  price_b: number
  price_c: number
  price_d: number
  price_e: number
  purchase_price?: number
  stock: number
  unit_type: string
  quantity_contained: number
}

interface Product {
  id: string
  name_ar: string
  sku: string
  price: number
  price_a: number
  price_b: number
  price_c: number
  price_d: number
  price_e: number
  stock: number
  category_id?: string
  image_url?: string
  is_active_for_commercial?: boolean
  product_variants?: ProductVariant[]
}

interface Category {
  id: string
  name_ar: string
}

interface Client {
  id: string
  company_name_ar: string
  subscription_tier: string
  contact_person_phone?: string | null
}

interface Promotion {
  id: string
  title: string
  type: 'gift' | 'discount'
  scope: 'global' | 'product'
  product_id: string | null
  min_quantity: number
  unit_type: string | null
  discount_percent: number | null
  gift_product_id: string | null
  gift_quantity: number | null
  is_active: boolean
  starts_at: string | null
  ends_at: string | null
}

interface CartItem extends Product {
  quantity: number
  selectedPrice: number
  /** Unité vendue (unit, carton, kilo…). Absente dans les anciens brouillons = unité de base. */
  sale_unit?: string
  is_gift?: boolean
  promotion_id?: string | null
}

interface NewClientForm {
  company_name_ar: string
  company_name_en: string
  contact_person_name: string
  contact_person_phone: string
  contact_person_email: string
  address: string
  city: string
  subscription_tier: string
  credit_limit: string
  gps_lat: string
  gps_lng: string
  shop_photo_url: string
}

interface CommercialNewOrderCacheEntry {
  ts: number
  commercialId: string
  products: Product[]
  categories: Category[]
  clients: Client[]
  promotions: Promotion[]
}

let commercialNewOrderMemoryCache: CommercialNewOrderCacheEntry | null = null

export default function CommercialNewOrderPage() {
  const navigate = useNavigate()
  const inputPad = useInputPad()
  const [searchParams] = useSearchParams()
  const preselectedClientId = searchParams.get('client')
  // Hauteur réelle de l'en-tête fixe : la recherche produit se colle JUSTE
  // en dessous (avant, elle se collait à top:0 et cachait l'en-tête).
  const headerRef = useRef<HTMLDivElement>(null)
  const [headerHeight, setHeaderHeight] = useState(0)
  useEffect(() => {
    const el = headerRef.current
    if (!el) return
    const update = () => setHeaderHeight(el.offsetHeight)
    update()
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(update) : null
    ro?.observe(el)
    window.addEventListener('resize', update)
    return () => { ro?.disconnect(); window.removeEventListener('resize', update) }
  }, [])
  // v3 : tous les clients (le cache v2 ne contenait que ceux du vendeur)
  const CACHE_KEY = 'commercial_new_order_cache_v3'
  const CACHE_TTL_MS = 2 * 60 * 1000
  // Brouillon de panier persistant : survit à la fermeture de l'app (WebView
  // détruite par Android). On garde le panier et le client sélectionné.
  const DRAFT_KEY = 'commercial_order_draft'
  
  const [products, setProducts] = useState<Product[]>([])
  const [categories, setCategories] = useState<Category[]>([])
  const [clients, setClients] = useState<Client[]>([])
  const [selectedClient, setSelectedClient] = useState<Client | null>(null)
  const [cart, setCart] = useState<CartItem[]>([])
  // Derniers prix vendus au client choisi (factures + commandes), par produit + unité
  const [clientPrices, setClientPrices] = useState<{ clientId: string | null; byKey: Record<string, ClientPriceHit[]> }>({ clientId: null, byKey: {} })
  const [promotions, setPromotions] = useState<Promotion[]>([])
  const [loading, setLoading] = useState(true)
  const [submitting, setSubmitting] = useState(false)
  const [orderPay, setOrderPay] = useState(() => emptyOrderPay())
  const [searchQuery, setSearchQuery] = useState('')
  const [selectedCategory, setSelectedCategory] = useState<string | null>(null)
  // Unité affichée sur chaque carte produit (carton, pièce, kilo…)
  const [cardUnits, setCardUnits] = useState<Record<string, string>>({})
  const [showClientModal, setShowClientModal] = useState(false)
  const [clientSearch, setClientSearch] = useState('')
  const [showCreateClientModal, setShowCreateClientModal] = useState(false)
  const [visibleCount, setVisibleCount] = useState(PAGE_SIZE)
  const [showCartSummary, setShowCartSummary] = useState(false)
  const [clientForm, setClientForm] = useState<NewClientForm>({
    company_name_ar: '',
    company_name_en: '',
    contact_person_name: '',
    contact_person_phone: '',
    contact_person_email: '',
    address: '',
    city: '',
    subscription_tier: 'E',
    credit_limit: '',
    gps_lat: '',
    gps_lng: '',
    shop_photo_url: ''
  })
  const [locating, setLocating] = useState(false)
  const [uploadingPhoto, setUploadingPhoto] = useState(false)
  const [photoError, setPhotoError] = useState<string | null>(null)
  const cacheDisabledRef = useRef(false)
  const SHOP_PHOTO_BUCKET = import.meta.env.VITE_SHOP_PHOTO_BUCKET || 'magasin'

  const handlePhotoChange = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const pickedFile = event.target.files?.[0]
    // Photo réduite avant l'envoi (les photos de téléphone font 3 à 5 Mo)
    const file = pickedFile ? await compressImage(pickedFile) : undefined
    if (!file) return

    setUploadingPhoto(true)
    setPhotoError(null)
    try {
      if (!SHOP_PHOTO_BUCKET) throw new Error('SHOP_PHOTO_BUCKET not configured')
      const fileExt = file.name.split('.').pop()?.toLowerCase() || 'jpg'
      const uniqueId = typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}`
      const safeName = file.name.replace(/[^a-zA-Z0-9._-]/g, '_')
      const filePath = `shops/${uniqueId}-${safeName}`

      const { error: uploadError } = await supabase.storage
        .from(SHOP_PHOTO_BUCKET)
        .upload(filePath, file, {
          cacheControl: '3600',
          upsert: true,
          contentType: file.type || `image/${fileExt}`,
        })

      if (uploadError) throw uploadError

      const { data: publicUrlData } = supabase.storage
        .from(SHOP_PHOTO_BUCKET)
        .getPublicUrl(filePath)

      if (!publicUrlData?.publicUrl) throw new Error('No public URL returned')

      setClientForm((prev) => ({ ...prev, shop_photo_url: publicUrlData.publicUrl }))
    } catch (error: any) {
      console.error('Error uploading shop photo:', error)
      if (error?.message === 'SHOP_PHOTO_BUCKET not configured') {
        setPhotoError('لم يتم ضبط حاوية صور المتاجر. حدِّد VITE_SHOP_PHOTO_BUCKET.')
      } else {
        setPhotoError('تعذر رفع الصورة، حاول مرة أخرى')
      }
    } finally {
      setUploadingPhoto(false)
    }
  }

  const handleLocate = () => {
    if (!navigator.geolocation) {
      alert('🌍 جهازك لا يدعم تحديد الموقع')
      return
    }
    setLocating(true)
    navigator.geolocation.getCurrentPosition(
      (position) => {
        setClientForm((prev) => ({
          ...prev,
          gps_lat: position.coords.latitude.toFixed(6),
          gps_lng: position.coords.longitude.toFixed(6),
        }))
        setLocating(false)
      },
      () => {
        alert('❌ تعذر الحصول على الموقع الحالي')
        setLocating(false)
      },
      { enableHighAccuracy: true, timeout: 8000 }
    )
  }

  useEffect(() => {
    const commercialId = localStorage.getItem('commercial_id')
    if (!commercialId) {
      navigate('/login')
      return
    }

    loadData(commercialId)
  }, [navigate])

  useEffect(() => {
    if (preselectedClientId && clients.length > 0) {
      const client = clients.find((c) => c.id === preselectedClientId)
      if (client) setSelectedClient(client)
    }
  }, [preselectedClientId, clients])

  useEffect(() => {
    // Check sessionStorage for preloaded cart (more reliable than state)
    const savedCart = sessionStorage.getItem('preloadedCart')
    const savedClient = sessionStorage.getItem('preloadedClient')
    
    if (savedCart) {
      try {
        const cartData = JSON.parse(savedCart)
        if (cartData && cartData.length > 0) {
          setCart(cartData)
          setShowCartSummary(true)
          // Clear sessionStorage after loading
          sessionStorage.removeItem('preloadedCart')
        }
      } catch (error) {
        console.error('Error parsing preloaded cart:', error)
      }
    }
    
    if (savedClient) {
      try {
        const clientData = JSON.parse(savedClient)
        if (clientData && clients.length > 0) {
          const client = clients.find((c) => c.id === clientData.id)
          if (client) setSelectedClient(client)
          // Clear sessionStorage after loading
          sessionStorage.removeItem('preloadedClient')
        }
      } catch (error) {
        console.error('Error parsing preloaded client:', error)
      }
    }
  }, [clients])

  const loadingRef = useRef(false)
  const draftRestoredRef = useRef(false)

  // Restaurer le brouillon de panier (panier + client) après fermeture de l'app
  useEffect(() => {
    if (draftRestoredRef.current) return
    const commercialId = localStorage.getItem('commercial_id')
    if (!commercialId) return
    try {
      const raw = localStorage.getItem(DRAFT_KEY)
      if (!raw) { draftRestoredRef.current = true; return }
      const draft = JSON.parse(raw)
      if (!draft || draft.commercialId !== commercialId) {
        draftRestoredRef.current = true
        return
      }
      // Le panier est autonome : on le restaure tout de suite (sans écraser
      // un panier déjà chargé, ex. flux preloadedCart)
      if (Array.isArray(draft.cart) && draft.cart.length > 0) {
        setCart((prev) => (prev.length > 0 ? prev : draft.cart))
      }
      // Le client nécessite la liste des clients pour être résolu
      if (draft.clientId && clients.length > 0) {
        const client = clients.find((c) => c.id === draft.clientId)
        if (client) setSelectedClient((prev) => prev || client)
        draftRestoredRef.current = true
      } else if (!draft.clientId) {
        draftRestoredRef.current = true
      }
    } catch {
      draftRestoredRef.current = true
    }
  }, [clients])

  // Sauvegarder le brouillon à chaque changement du panier / client.
  // Pas avant la fin de la restauration : sinon, au retour sur la page, la
  // première sauvegarde (panier vide, client pas encore résolu) effaçait le
  // brouillon et le client choisi était perdu.
  useEffect(() => {
    const commercialId = localStorage.getItem('commercial_id')
    if (!commercialId || !draftRestoredRef.current) return
    try {
      if (cart.length > 0) {
        localStorage.setItem(
          DRAFT_KEY,
          JSON.stringify({
            commercialId,
            cart,
            clientId: selectedClient?.id || null,
            ts: Date.now(),
          })
        )
      } else {
        localStorage.removeItem(DRAFT_KEY)
      }
    } catch {}
  }, [cart, selectedClient])

  const applyCachedData = (cache: CommercialNewOrderCacheEntry) => {
    setProducts(cache.products || [])
    setCategories(cache.categories || [])
    setClients(cache.clients || [])
    setPromotions(cache.promotions || [])
  }

  const writeCommercialCache = (cache: CommercialNewOrderCacheEntry) => {
    commercialNewOrderMemoryCache = cache
    idbSet(offlineCopyKey(cache.commercialId), cache)
    if (cacheDisabledRef.current) return

    try {
      const payload = JSON.stringify(cache)
      if (payload.length > 2_500_000) {
        cacheDisabledRef.current = true
        sessionStorage.removeItem(CACHE_KEY)
        return
      }
      sessionStorage.setItem(CACHE_KEY, payload)
    } catch {
      cacheDisabledRef.current = true
      try {
        sessionStorage.removeItem(CACHE_KEY)
      } catch {
      }
    }
  }

  // Produit modifié ailleurs (page Produits, caisse) : recharger sans cache.
  useCatalogSync(() => {
    const cid = localStorage.getItem('commercial_id')
    if (cid) loadData(cid, true, true)
  }, { intervalMs: 120000, isBusy: () => loadingRef.current })

  // Reload on tab focus (debounced via loadingRef)
  useEffect(() => {
    const handleVisibility = () => {
      if (!document.hidden) {
        const cid = localStorage.getItem('commercial_id')
        if (cid) loadData(cid)
      }
    }
    document.addEventListener('visibilitychange', handleVisibility)
    return () => document.removeEventListener('visibilitychange', handleVisibility)
  }, [])

  const loadData = async (commercialId: string, forceRefresh = false, silent = false) => {
    if (loadingRef.current) return
    loadingRef.current = true
    const loadStartedAt = Date.now()
    // `silent` : rafraîchissement automatique, la liste reste affichée
    if (!silent) setLoading(true)
    try {
      if (!forceRefresh) {
        if (
          commercialNewOrderMemoryCache &&
          commercialNewOrderMemoryCache.commercialId === commercialId &&
          isProductCacheFresh(commercialNewOrderMemoryCache.ts, CACHE_TTL_MS)
        ) {
          applyCachedData(commercialNewOrderMemoryCache)
          return
        }

        if (!cacheDisabledRef.current) {
          try {
            const raw = sessionStorage.getItem(CACHE_KEY)
            if (raw) {
              const parsed = JSON.parse(raw) as CommercialNewOrderCacheEntry
              const isValid =
                typeof parsed?.ts === 'number' &&
                parsed?.commercialId === commercialId &&
                isProductCacheFresh(parsed.ts, CACHE_TTL_MS) &&
                Array.isArray(parsed?.products) &&
                Array.isArray(parsed?.categories) &&
                Array.isArray(parsed?.clients) &&
                Array.isArray(parsed?.promotions)

              if (isValid) {
                commercialNewOrderMemoryCache = parsed
                applyCachedData(parsed)
                return
              }
            }
          } catch {
          }
        }
      }

      // Sans connexion : copie gardée sur le téléphone, sans attendre le réseau
      if (isBrowserOffline()) {
        const copy = await idbGet<CommercialNewOrderCacheEntry>(offlineCopyKey(commercialId))
        if (copy && Array.isArray(copy.products)) {
          commercialNewOrderMemoryCache = copy
          applyCachedData(copy)
          return
        }
      }

      // 1) Fetch products, variants, categories, clients, promotions ALL in parallel
      const fetchAllPages = async (table: string, select: string, filters?: { col: string, val: any }[]) => {
        let allData: any[] = []
        let from = 0
        const pageSize = 1000
        while (true) {
          // Ordre stable obligatoire : sans .order(), la pagination .range() peut sauter
          // ou dupliquer des lignes => produits manquants au-delà de 1000.
          let query = supabase.from(table).select(select).order('id', { ascending: true }).range(from, from + pageSize - 1)
          if (filters) for (const f of filters) query = query.eq(f.col, f.val)
          const { data: page, error } = await query
          if (error) throw error
          if (!page || page.length === 0) break
          allData = allData.concat(page)
          if (page.length < pageSize) break
          from += pageSize
        }
        return allData
      }

      const [allProducts, allVariants, catRes, clientsRes, promotionsRes] = await Promise.all([
        fetchAllPages('products', 'id, name_ar, sku, price, price_a, price_b, price_c, price_d, price_e, stock, category_id, image_url, is_active_for_commercial', [{ col: 'is_active', val: true }]),
        fetchAllPages('product_variants', 'id, product_id, price_a, price_b, price_c, price_d, price_e, stock, unit_type, quantity_contained', [{ col: 'is_active', val: true }]),
        supabase.from('product_categories').select('id, name_ar').eq('is_active', true).order('name_ar'),
        supabase.from('clients').select('*').not(...realClientsOnly).order('company_name_ar'),
        supabase.from('promotions').select('*').eq('is_active', true).order('created_at', { ascending: false })
      ])

      // Build variant lookup map
      const variantMap = new Map<string, any[]>()
      for (const raw of allVariants) {
        const v = { ...raw, unit_type: normalizeUnitType(raw.unit_type) }
        const existing = variantMap.get(v.product_id)
        if (!existing) variantMap.set(v.product_id, [v])
        else existing.push(v)
      }

      const visibleProducts = allProducts.filter((p: any) => p.is_active_for_commercial !== false)

      // Enrich products with variant data
      const enriched = visibleProducts.map((p: any) => {
        const vs = variantMap.get(p.id) || []
        // Prix de la pièce (ou du kilo) : ceux du produit ; à défaut ceux de la
        // ligne « unité de base » des unités de vente.
        const own = tierPricesOf(p)
        const hasOwn = Object.values(own).some(x => x > 0)
        const baseRow = vs.find((v: any) => v.unit_type === 'unit') || vs.find((v: any) => allowsDecimalQuantity(v.unit_type)) || vs[0]
        const base = hasOwn ? own : tierPricesOf(baseRow)
        return {
          ...p,
          product_variants: vs,
          ...base,
          // Stock du produit (total) ; à défaut le plus grand stock de ses unités.
          // Avant : celui d'une unité prise au hasard (vs[0]), souvent 0 alors
          // que le produit avait du stock => affiché « نفذ » à tort.
          stock: Number(p.stock) > 0 ? Number(p.stock) : Math.max(0, ...vs.map((v: any) => Number(v.stock) || 0)),
        }
      })

      const categoriesData = (catRes.data || []) as Category[]
      const clientsData = keepRealClients(clientsRes.data as Client[] | null)
      const promotionsData = (promotionsRes.data || []) as Promotion[]

      setProducts(enriched)
      setCategories(categoriesData)
      setClients(clientsData)
      setPromotions(promotionsData)
      writeCommercialCache({
        ts: loadStartedAt,
        commercialId,
        products: enriched,
        categories: categoriesData,
        clients: clientsData,
        promotions: promotionsData,
      })
      console.log('NewOrder loaded:', enriched.length, 'products')
    } catch (error) {
      console.error('Error loading data:', error)
      // Réseau coupé ou liste non gardée : dernière copie complète du téléphone
      try {
        const copy = await idbGet<CommercialNewOrderCacheEntry>(offlineCopyKey(commercialId))
        if (copy && Array.isArray(copy.products)) {
          commercialNewOrderMemoryCache = copy
          applyCachedData(copy)
        }
      } catch {}
    } finally {
      setLoading(false)
      loadingRef.current = false
    }
  }

  const saleUnitsOf = (product: Product) => availableSaleUnits(product.product_variants || [])
  const defaultUnitOf = (product: Product) => {
    const units = saleUnitsOf(product)
    return units.includes('unit') ? 'unit' : units[0] || 'unit'
  }
  const lineKey = (item: { id: string; sale_unit?: string }) => `${item.id}|${normalizeUnitType(item.sale_unit || 'unit')}`

  // Historique des prix du client choisi (rechargé à chaque changement de client)
  useEffect(() => {
    const clientId = selectedClient?.id || null
    if (!clientId) { setClientPrices({ clientId: null, byKey: {} }); return }
    let cancelled = false
    fetchClientLastPrices(clientId)
      .then((byKey) => { if (!cancelled) setClientPrices({ clientId, byKey }) })
      .catch((e) => console.warn('Historique des prix du client non chargé:', e))
    return () => { cancelled = true }
  }, [selectedClient?.id])

  const lastClientPriceFor = (item: CartItem): ClientPriceHit | null => {
    if (!selectedClient?.id || clientPrices.clientId !== selectedClient.id || item.is_gift) return null
    return clientPrices.byKey[clientPriceKey(item.id, item.sale_unit)]?.[0] || null
  }

  // Clic sur « آخر ثمن » : la ligne prend le prix déjà accordé à ce client
  const applyLastClientPrice = (key: string, price: number) => {
    setCart(prev => prev.map(item => (!item.is_gift && lineKey(item) === key ? { ...item, selectedPrice: price } : item)))
  }

  // Prix d'une unité de vente pour un niveau de client (règle commune : utils/units).
  const getPriceForTier = (product: Product, tier: string, unit?: string): number => {
    const normalizedTier = String(tier || '').trim().toUpperCase()
    const safeTier = ['A', 'B', 'C', 'D', 'E'].includes(normalizedTier) ? normalizedTier : 'E'
    const saleUnit = normalizeUnitType(unit || defaultUnitOf(product))
    // Prix détail (E) saisi pour le sac entier : ramené au kilo quand on vend au kilo
    const mix = mixedPricingOf(product.name_ar, saleUnitsOf(product), product)
    const prices = mix && saleUnit === mix.bulk ? mix.bulkPrices : pricesForSaleUnit(saleUnit, product.product_variants || [], product)
    const order = [safeTier, 'E', 'A', 'B', 'C', 'D']
    for (const t of order) {
      const v = Number((prices as any)[`price_${t.toLowerCase()}`]) || 0
      if (v > 0) return v
    }
    return Number(product.price) || 0
  }

  const addToCart = (product: Product, unit?: string) => {
    if (!selectedClient) {
      alert('يرجى اختيار العميل أولاً')
      return
    }


    const saleUnit = normalizeUnitType(unit || defaultUnitOf(product))
    const price = getPriceForTier(product, selectedClient.subscription_tier, saleUnit)
    if (!(price > 0)) {
      alert(`ثمن ${product.name_ar} (${unitLabel(saleUnit)}) غير محدد. يرجى إخبار المسؤول.`)
      return
    }
    const key = lineKey({ id: product.id, sale_unit: saleUnit })
    const existingItem = cart.find(item => !item.is_gift && lineKey(item) === key)

    if (existingItem) {
      setCart(cart.map(item =>
        item === existingItem
          ? { ...item, quantity: item.quantity + 1 }
          : item
      ))
    } else {
      setCart([...cart, { ...product, quantity: 1, selectedPrice: price, sale_unit: saleUnit }])
    }
  }

  // Les lignes sont identifiées par produit + unité (un même produit peut être
  // commandé en cartons et à la pièce).
  // Supprimer une ligne du panier (ou tout le panier) ; le résumé se ferme s'il est vide.
  const removeLine = (key: string, isGift?: boolean) => {
    setCart(prev => {
      const next = prev.filter(item => !(lineKey(item) === key && Boolean(item.is_gift) === Boolean(isGift)))
      if (next.length === 0) setShowCartSummary(false)
      return next
    })
  }
  const clearCartLines = () => {
    if (!confirm('حذف جميع المنتجات من السلة؟')) return
    setCart([])
    setShowCartSummary(false)
  }

  const updateQuantity = (key: string, delta: number) => {
    setCart(prev => prev.map(item => {
      if (lineKey(item) === key) {
        const min = allowsDecimalQuantity(item.sale_unit) ? 0.1 : 1
        const newQuantity = Math.max(min, Number((item.quantity + delta).toFixed(3)))
        return { ...item, quantity: newQuantity }
      }
      return item
    }))
  }

  const setQuantity = (key: string, rawValue: string | number, decimal: boolean) => {
    const parsed = typeof rawValue === 'number' ? rawValue : decimal ? parseFloat(rawValue) : parseInt(rawValue, 10)
    const min = decimal ? 0.001 : 1
    const safeValue = Number.isFinite(parsed) ? Math.max(min, decimal ? Number(parsed.toFixed(3)) : parsed) : 1
    setCart(prev => prev.map(item => (lineKey(item) === key ? { ...item, quantity: safeValue } : item)))
  }

  const openQuantityPad = (item: CartItem) => {
    const decimal = allowsDecimalQuantity(item.sale_unit)
    inputPad.open({
      title: `الكمية (${unitLabel(item.sale_unit || 'unit')}): ${item.name_ar}`,
      mode: decimal ? 'decimal' : 'number',
      dir: 'ltr',
      initialValue: String(item.quantity || 1),
      min: decimal ? 0.001 : 1,
      maxLength: 7,
      showLanguageToggle: false,
      onConfirm: (value) => setQuantity(lineKey(item), value, decimal),
    })
  }

  const applyPromotionToCart = (promo: Promotion, giftProduct: Product | null, targetProduct: Product | null) => {
    if (!selectedClient) {
      alert('الرجاء اختيار العميل أولاً')
      return
    }

    if (promo.type === 'gift' && giftProduct) {
      const giftQty = Number(promo.gift_quantity || 1)
      setCart((prev) => {
        const existingItem = prev.find((item) => item.id === giftProduct.id)
        if (existingItem) {
          return prev.map((item) =>
            item.id === giftProduct.id
              ? {
                  ...item,
                  quantity: item.quantity + giftQty,
                  selectedPrice: 0,
                  is_gift: true,
                  promotion_id: promo.id,
                }
              : item
          )
        }
        return [
          ...prev,
          {
            ...giftProduct,
            quantity: giftQty,
            selectedPrice: 0,
            is_gift: true,
            promotion_id: promo.id,
          },
        ]
      })
      alert(`✅ تم إضافة ${giftQty} ${giftProduct.name_ar} كهدية`)
      return
    }

    if (promo.type === 'discount') {
      if (!targetProduct) {
        alert(`💰 خصم ${promo.discount_percent || 0}% يطبق تلقائياً عند تحقق شروط الطلب`)
        return
      }


      const requiredQty = Math.max(1, Number(promo.min_quantity || 1))
      const unitPrice = getPriceForTier(targetProduct, selectedClient.subscription_tier, 'unit')

      setCart((prev) => {
        const existingItem = prev.find((item) => item.id === targetProduct.id)
        if (existingItem) {
          const missingQty = Math.max(0, requiredQty - existingItem.quantity)
          if (missingQty === 0) return prev
          return prev.map((item) =>
            item.id === targetProduct.id
              ? { ...item, quantity: item.quantity + missingQty }
              : item
          )
        }

        return [...prev, { ...targetProduct, quantity: requiredQty, selectedPrice: unitPrice, sale_unit: 'unit' }]
      })

      alert(`✅ تم إضافة ${requiredQty} من ${targetProduct.name_ar} للاستفادة من العرض`)
    }
  }

  const calculateSubtotal = () => {
    return cart.reduce((sum, item) => sum + (item.selectedPrice * item.quantity), 0)
  }

  const activePromotions = promotions.filter((promo) => {
    if (!promo.is_active) return false
    const now = new Date()
    if (promo.starts_at && new Date(promo.starts_at) > now) return false
    if (promo.ends_at && new Date(promo.ends_at) < now) return false
    return true
  })

  const promotionSummary = (() => {
    const subtotal = calculateSubtotal()
    let discountTotal = 0
    const giftItems: CartItem[] = []

    const totalQuantity = cart.reduce((sum, item) => sum + item.quantity, 0)

    activePromotions.forEach((promo) => {
      const eligibleQuantity = promo.scope === 'global'
        ? totalQuantity
        : cart.find((item) => item.id === promo.product_id)?.quantity || 0

      if (eligibleQuantity < (promo.min_quantity || 1)) return

      if (promo.type === 'discount') {
        const baseAmount = promo.scope === 'global'
          ? subtotal
          : cart
              .filter((item) => item.id === promo.product_id)
              .reduce((sum, item) => sum + item.selectedPrice * item.quantity, 0)
        const percent = Number(promo.discount_percent || 0)
        if (percent > 0) discountTotal += baseAmount * (percent / 100)
      }

      if (promo.type === 'gift' && promo.gift_product_id) {
        const giftProduct = products.find((p) => p.id === promo.gift_product_id)
        if (!giftProduct) return
        giftItems.push({
          ...giftProduct,
          quantity: Number(promo.gift_quantity || 1),
          selectedPrice: 0,
          is_gift: true,
          promotion_id: promo.id,
        })
      }
    })

    return {
      subtotal,
      discountTotal,
      finalTotal: Math.max(0, subtotal - discountTotal),
      giftItems,
    }
  })()

  const handleCreateClient = async (e: React.FormEvent) => {
    e.preventDefault()
    setLoading(true)
    
    try {
      // Récupérer l'ID de l'employé depuis localStorage ou le créer si nécessaire
      const commercialId = localStorage.getItem('commercial_id')
      if (!commercialId) {
        throw new Error('Commercial ID not found')
      }

      // Vérifier si l'employé existe dans la table employees (maybeSingle pour éviter 406)
      const { data: employee } = await supabase
        .from('employees')
        .select('id')
        .eq('id', commercialId)
        .maybeSingle()

      if (!employee) {
        // Créer l'employé s'il n'existe pas, avec un téléphone unique (sinon conflit
        // sur la contrainte employees_phone_key si '0000000000' déjà pris)
        const commercialName = localStorage.getItem('commercial_name') || 'Commercial User'
        const uniqueSuffix = String(commercialId).replace(/[^0-9a-f]/gi, '').slice(0, 8) || String(Date.now()).slice(-8)
        const placeholderPhone = `00${uniqueSuffix}`.slice(0, 15)
        const { error: createEmployeeError } = await supabase
          .from('employees')
          .insert({
            id: commercialId,
            name: commercialName,
            email: `commercial-${commercialId}@ba9alino.com`,
            phone: placeholderPhone,
            role: 'commercial'
          })
        if (createEmployeeError) {
          // Si l'employé a déjà été créé entre-temps (race) ou conflit non bloquant,
          // on continue tant que la ligne existe désormais.
          const { data: retry } = await supabase
            .from('employees')
            .select('id')
            .eq('id', commercialId)
            .maybeSingle()
          if (!retry) throw createEmployeeError
        }
      }

      const name = String(clientForm.company_name_ar || '').trim()
      if (!name) {
        alert('يرجى إدخال اسم العميل')
        setLoading(false)
        return
      }

      const { error } = await supabase
        .from('clients')
        .insert({
          company_name_ar: name,
          company_name_en: name,
          contact_person_name: name,
          contact_person_phone: clientForm.contact_person_phone || null,
          address: clientForm.address || null,
          city: clientForm.city || null,
          subscription_tier: clientForm.subscription_tier || 'E',
          credit_limit: 0,
          gps_lat: clientForm.gps_lat ? parseFloat(clientForm.gps_lat) : null,
          gps_lng: clientForm.gps_lng ? parseFloat(clientForm.gps_lng) : null,
          shop_photo_url: clientForm.shop_photo_url || null,
          created_by: commercialId
        })
        .select()
        .single()

      if (error) throw error
      
      alert('✅ تم إضافة العميل بنجاح')
      setShowCreateClientModal(false)
      setClientForm({
        company_name_ar: '',
        company_name_en: '',
        contact_person_name: '',
        contact_person_phone: '',
        contact_person_email: '',
        address: '',
        city: '',
        subscription_tier: 'E',
        credit_limit: '',
        gps_lat: '',
        gps_lng: '',
        shop_photo_url: ''
      })
      await loadData(commercialId, true)
    } catch (error: any) {
      console.error('Error adding client:', error)
      const msg = error?.message || error?.error_description || error?.details || JSON.stringify(error)
      alert('❌ حدث خطأ أثناء إضافة العميل:\n' + msg)
    } finally {
      setLoading(false)
    }
  }

  const handleSubmitOrder = async () => {
    if (!selectedClient) {
      alert('الرجاء اختيار العميل')
      return
    }

    if (cart.length === 0) {
      alert('الرجاء إضافة منتجات للطلب')
      return
    }

    const commercialId = localStorage.getItem('commercial_id')
    if (!commercialId) return

    const payProblem = orderPayError(orderPay, promotionSummary.finalTotal)
    if (payProblem) { alert(payProblem); return }

    if (submitting) return
    setSubmitting(true)
    try {
      // Générer un numéro de commande unique (même format que la page Commandes).
      // Avant : « dernière commande + 1 », qui retombait toujours sur le même
      // numéro (ex. ORD-1769727242249782) et créait des doublons.
      const orderNumber = `ORD-${Date.now()}${String(Math.floor(Math.random() * 1000)).padStart(3, '0')}`

      // Créer la commande
      const totalAmount = promotionSummary.finalTotal
      const { data: order, error: orderError } = await supabase
        .from('orders')
        .insert({
          order_number: orderNumber,
          client_id: selectedClient.id,
          order_date: new Date().toISOString(),
          status: 'pending',
          subtotal: promotionSummary.subtotal,
          tax_amount: 0,
          total_amount: totalAmount,
          debt_due_date: orderPayDue(orderPay, totalAmount),
          employee_id: commercialId,
          created_by: commercialId,
          source: 'commercial'
        })
        .select()
        .single()

      if (orderError) throw orderError

      // Créer les lignes de commande
      const orderItems = [...cart, ...promotionSummary.giftItems].map(item => ({
        order_id: order.id,
        product_id: item.id,
        quantity: item.quantity,
        unit_price: item.selectedPrice,
        line_total: item.selectedPrice * item.quantity,
        unit_type: normalizeUnitType(item.sale_unit || 'unit'),
      }))

      let { error: itemsError } = await supabase
        .from('order_items')
        .insert(orderItems)

      // Colonne unit_type absente (migration non appliquée) : on réessaie sans elle.
      if (itemsError && String(itemsError.message || '').includes('unit_type')) {
        const retry = await supabase
          .from('order_items')
          .insert(orderItems.map(({ unit_type: _unit, ...rest }) => rest))
        itemsError = retry.error
      }

      if (itemsError) throw itemsError

      // Encaissé à la saisie : la commande existe déjà, un échec ici ne doit pas
      // la faire ressaisir (elle serait en double).
      let payFailed = ''
      if (orderPay.now) {
        try {
          await recordOrderPayment({ id: order.id, client_id: selectedClient.id, total_amount: totalAmount }, orderPay,
            { source: 'commercial', collectedBy: commercialId, fresh: true })
        } catch (payError: any) {
          console.error('Order payment failed:', payError)
          payFailed = payError?.message || 'خطأ غير معروف'
        }
      }

      // Commande créée : on vide le panier et le brouillon persistant
      setCart([])
      try { localStorage.removeItem(DRAFT_KEY) } catch {}

      alert(payFailed
        ? `✅ تم إنشاء الطلب، لكن لم يتم تسجيل التحصيل (${payFailed}).\nسجله من زر «تحصيل» في صفحة الطلبات.`
        : orderPay.now
          ? '✅ تم إنشاء الطلب وتسجيل التحصيل! في انتظار موافقة المسؤول.'
          : '✅ تم إنشاء الطلب بنجاح! في انتظار موافقة المسؤول.')
      navigate('/commercial/orders')
    } catch (error) {
      console.error('Error creating order:', error)
      alert('❌ حدث خطأ أثناء إنشاء الطلب')
    } finally {
      setSubmitting(false)
    }
  }

  const filteredProducts = useMemo(() => {
    const search = normalizeSearch(searchQuery)
    const list = products.filter(p => {
      const matchesSearch = !search || searchMatches(search, p.name_ar, (p as any).name_en, p.sku, (p as any).barcode)
      const matchesCategory = !selectedCategory || p.category_id === selectedCategory
      return matchesSearch && matchesCategory
    })
    // Tri: produits en stock d'abord (quantité décroissante), ruptures à la fin
    return [...list].sort((a, b) => {
      const sa = Number(a.stock) || 0
      const sb = Number(b.stock) || 0
      const aIn = sa > 0 ? 1 : 0
      const bIn = sb > 0 ? 1 : 0
      if (aIn !== bIn) return bIn - aIn // en stock avant rupture
      return sb - sa // stock élevé avant stock faible
    })
  }, [products, searchQuery, selectedCategory])

  useEffect(() => { setVisibleCount(PAGE_SIZE) }, [searchQuery, selectedCategory])

  const displayedProducts = useMemo(() => filteredProducts.slice(0, visibleCount), [filteredProducts, visibleCount])
  const categoryCounts = useMemo(() => {
    const out: Record<string, number> = {}
    for (const p of products) if (p.category_id) out[p.category_id] = (out[p.category_id] || 0) + 1
    return out
  }, [products])

  const hasMore = visibleCount < filteredProducts.length
  const loadMore = useCallback(() => setVisibleCount(prev => prev + PAGE_SIZE), [])

  return (
    <div className="min-h-screen bg-gray-50" dir="rtl">
      {/* Header */}
      <div ref={headerRef} className="bg-white text-gray-800 px-3 py-2.5 shadow-sm sticky top-0 z-30 border-b border-gray-100">
        <div className="flex items-center gap-2">
          <button
            onClick={() => goBack(navigate, '/commercial/orders')}
            className="p-2 rounded-full hover:bg-gray-100 transition-colors"
            aria-label="رجوع"
          >
            <ArrowLeft size={22} />
          </button>
          <button
            type="button"
            onClick={() => setShowClientModal(true)}
            className="flex-1 min-w-0 flex items-center gap-2 rounded-2xl bg-gray-50 border border-gray-100 px-3 py-1.5 text-right"
          >
            <User size={20} className="text-emerald-600 flex-shrink-0" />
            <span className="flex-1 min-w-0">
              <span className="block text-[11px] text-gray-500">طلب جديد · العميل</span>
              <span className="block font-bold text-sm truncate">{selectedClient ? selectedClient.company_name_ar : 'اختر العميل'}</span>
            </span>
            {selectedClient?.subscription_tier && (
              <span className="bg-emerald-100 text-emerald-700 px-2 py-0.5 rounded-full text-xs font-bold">{getTierShortLabel(selectedClient.subscription_tier)}</span>
            )}
            <ChevronDown size={16} className="text-gray-400" />
          </button>
          <button
            type="button"
            onClick={() => setShowCreateClientModal(true)}
            className="w-10 h-10 rounded-full bg-gray-100 hover:bg-gray-200 flex items-center justify-center"
            title="إضافة عميل جديد"
          >
            <Plus size={20} />
          </button>
          {selectedClient?.contact_person_phone && (
            <a
              href={`https://wa.me/${String(selectedClient.contact_person_phone).replace(/\D/g, '').replace(/^0/, '212')}`}
              target="_blank"
              rel="noreferrer"
              className="w-10 h-10 rounded-full bg-emerald-600 text-white flex items-center justify-center"
              title="واتساب العميل"
            >
              <MessageCircle size={20} />
            </a>
          )}
          <button
            type="button"
            onClick={() => cart.length > 0 && setShowCartSummary(v => !v)}
            className="relative w-10 h-10 rounded-full hover:bg-gray-100 flex items-center justify-center"
            title="السلة"
          >
            <ShoppingCart size={22} />
            <span className="absolute -top-0.5 -right-0.5 min-w-[18px] h-[18px] px-1 rounded-full bg-amber-400 text-[11px] font-bold text-gray-900 flex items-center justify-center">
              {cart.length}
            </span>
          </button>
        </div>
      </div>

      {/* Products Search - sticky */}
      <div className="sticky z-20 bg-white px-3 pt-2 pb-2 shadow-sm" style={{ top: headerHeight }}>
        <input
          type="text"
          value={searchQuery}
          onChange={(e) => setSearchQuery(e.target.value)}
          className="w-full px-4 py-2.5 bg-gray-100 border border-transparent rounded-full focus:bg-white focus:border-emerald-400 focus:outline-none"
          placeholder="🔍 ابحث عن منتج..."
        />
      </div>

      {/* Barre de remise (promotions globales) */}
      <PromoProgress
        quantity={cart.reduce((sum, item) => sum + (item.is_gift ? 0 : item.quantity), 0)}
        steps={activePromotions
          .filter(p => p.scope === 'global' && p.type === 'discount')
          .map(p => ({ min: Number(p.min_quantity) || 0, percent: Number(p.discount_percent) || 0 }))}
      />

      {/* Familles */}
      <div className="bg-white border-b border-gray-100">
        <CategoryChips
          categories={categories}
          selected={selectedCategory}
          onSelect={setSelectedCategory}
          counts={categoryCounts}
        />
      </div>

      {/* Active Promotions Banner */}
      {selectedClient && activePromotions.length > 0 && (
        <div className="bg-gradient-to-r from-orange-500 to-red-500 text-white p-3 shadow-md">
          <p className="text-sm font-bold mb-3">🎁 العروض النشطة - اضغط للإضافة التلقائية</p>
          <div className="space-y-3 max-h-48 overflow-y-auto">
            {activePromotions.map((promo) => {
              const giftProduct = promo.type === 'gift' && promo.gift_product_id 
                ? (products.find((p) => p.id === promo.gift_product_id) ?? null)
                : null
              const targetProduct = promo.scope === 'product' && promo.product_id
                ? (products.find((p) => p.id === promo.product_id) ?? null)
                : null
              
              return (
                <button
                  key={promo.id}
                  onClick={() => applyPromotionToCart(promo, giftProduct, targetProduct)}
                  className="w-full bg-white/20 hover:bg-white/30 p-3 rounded-xl text-right transition-colors"
                >
                  <div className="flex items-center gap-3">
                    {/* Gift Product Image */}
                    <div className="w-16 h-16 bg-white rounded-lg flex items-center justify-center flex-shrink-0 overflow-hidden">
                      {promo.type === 'gift' && giftProduct?.image_url ? (
                        <img
                          src={giftProduct.image_url}
                          alt={giftProduct.name_ar}
                          className="w-full h-full object-contain p-1"
                          loading="lazy"
                        />
                      ) : promo.type === 'gift' ? (
                        <Package size={32} className="text-orange-300" />
                      ) : (
                        <div className="w-full h-full flex items-center justify-center bg-green-100 rounded-lg">
                          <span className="text-2xl font-bold text-green-600">%</span>
                        </div>
                      )}
                    </div>
                    
                    {/* Promotion Details */}
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-2 mb-1">
                        <span className="text-lg">{promo.type === 'gift' ? '🎁' : '💰'}</span>
                        <p className="font-bold text-sm truncate">{promo.title}</p>
                      </div>
                      
                      {/* Condition */}
                      <p className="text-xs text-white/90 mb-1">
                        {promo.scope === 'global' 
                          ? `على إجمالي الطلب ≥ ${promo.min_quantity} ${promo.unit_type || 'pièce'}`
                          : `عند شراء ${promo.min_quantity} ${promo.unit_type || targetProduct?.name_ar || 'pièce'}`
                        }
                      </p>
                      
                      {/* Gift or Discount Details */}
                      {promo.type === 'gift' && giftProduct && (
                        <p className="text-xs text-yellow-200 font-semibold">
                          هدية: {giftProduct.name_ar} × {promo.gift_quantity || 1}
                        </p>
                      )}
                      {promo.type === 'discount' && (
                        <p className="text-xs text-green-200 font-semibold">
                          خصم: {promo.discount_percent}% على {promo.scope === 'global' ? 'المجموع' : targetProduct?.name_ar || 'المنتج'}
                        </p>
                      )}
                    </div>
                    
                    {/* Action Arrow */}
                    <div className="text-white/60">
                      <Plus size={24} />
                    </div>
                  </div>
                </button>
              )
            })}
          </div>
        </div>
      )}

      {/* Products Grid - Card View */}
      <div className="p-3 pb-48">
        {loading ? (
          <div className="text-center py-12 text-gray-500">جاري التحميل...</div>
        ) : filteredProducts.length === 0 ? (
          <div className="text-center py-12 text-gray-500">لا توجد منتجات</div>
        ) : (
          <>
          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3">
            {displayedProducts.map((product) => {
              const tier = selectedClient?.subscription_tier || 'E'
              const variants = product.product_variants || []
              const unitList = saleUnitsOf(product)
              // Par défaut le carton (vente en gros), sinon l'unité de base
              const fallbackUnit = unitList.includes('carton') ? 'carton' : defaultUnitOf(product)
              const shownUnit = unitList.includes(cardUnits[product.id]) ? cardUnits[product.id] : fallbackUnit
              const units = unitList.map(un => ({
                unit: un,
                price: getPriceForTier(product, tier, un),
                pieces: piecesPerSaleUnit(un, variants),
              }))
              const inCart = cart.find(item => !item.is_gift && lineKey(item) === lineKey({ id: product.id, sale_unit: shownUnit }))
              const promo = activePromotions.find(pr => pr.scope === 'product' && pr.product_id === product.id)
              const promoText = promo
                ? promo.type === 'discount' ? `خصم ${promo.discount_percent || 0}%` : 'فيه هدية'
                : null
              const guard = () => {
                if (!selectedClient) {
                  alert('الرجاء اختيار العميل أولاً')
                  setShowClientModal(true)
                  return false
                }
                // Produit en rupture : affiché et commandable (signalé « نفذ المخزون »)
                return true
              }
              return (
                <OrderProductCard
                  key={product.id}
                  name={product.name_ar}
                  imageUrl={product.image_url}
                  outOfStock={product.stock === 0}
                  units={units}
                  selectedUnit={shownUnit}
                  onSelectUnit={(un) => setCardUnits(prev => ({ ...prev, [product.id]: un }))}
                  piecePrice={unitList.includes('unit') ? getPriceForTier(product, tier, 'unit') : 0}
                  promoText={promoText}
                  inCartQty={inCart?.quantity || 0}
                  onAdd={() => { if (guard()) addToCart(product, shownUnit) }}
                  onInc={() => inCart && updateQuantity(lineKey(inCart), 1)}
                  onDec={() => inCart && updateQuantity(lineKey(inCart), -1)}
                  onEditQty={() => inCart && openQuantityPad(inCart)}
                />
              )
            })}
          </div>
          {hasMore && (
            <div className="text-center mt-6 mb-4">
              <button
                onClick={loadMore}
                className="bg-green-600 text-white px-8 py-3 rounded-lg font-bold hover:bg-green-700 transition-colors"
              >
                عرض المزيد ({filteredProducts.length - visibleCount} متبقي)
              </button>
            </div>
          )}
          </>
        )}
      </div>

      {/* Floating Cart Button - Clickable to toggle cart */}
      {cart.length > 0 && (
        <button
          onClick={() => setShowCartSummary(!showCartSummary)}
          style={{ bottom: 'calc(5.5rem + var(--edge-bottom, 0px))' }}
          className="fixed right-4 z-50 bg-green-600 text-white rounded-full shadow-xl p-4 flex items-center gap-2 hover:bg-green-700 transition-colors"
        >
          <ShoppingCart size={24} />
          <div className="flex flex-col items-start">
            <span className="text-xs font-medium">{cart.reduce((sum, item) => sum + item.quantity, 0)} منتج</span>
            <span className="font-bold">{promotionSummary.finalTotal.toFixed(0)} DH</span>
          </div>
        </button>
      )}

      {/* Cart Summary - Expandable from floating button */}
      {showCartSummary && cart.length > 0 && (
        <div style={{ bottom: 'calc(10rem + var(--edge-bottom, 0px))', maxHeight: '60dvh' }}
        className="fixed right-4 left-4 md:left-auto md:w-[28rem] bg-white border-2 border-green-200 rounded-xl p-4 shadow-2xl z-40 max-h-[70vh] overflow-y-auto" dir="rtl">
          <div className="flex items-center justify-between mb-3">
            <div className="flex items-center gap-2">
              <ShoppingCart className="text-green-600" size={24} />
              <span className="font-bold text-gray-800">{cart.length} منتج</span>
              <button
                type="button"
                onClick={clearCartLines}
                className="flex items-center gap-1 text-xs font-bold text-red-600 bg-red-50 hover:bg-red-100 rounded-full px-2.5 py-1"
              >
                <Trash2 size={13} /> إفراغ السلة
              </button>
            </div>
            <div className="text-left">
              <p className="text-sm text-gray-600">المجموع</p>
              <p className="text-2xl font-bold text-green-600">{promotionSummary.finalTotal.toFixed(2)} MAD</p>
            </div>
          </div>

          {/* Cart Items List */}
          <div className="border-t border-b border-gray-200 py-3 mb-3 space-y-3 max-h-[35vh] overflow-y-auto">
            {cart.map((item) => (
              <div key={`${lineKey(item)}${item.is_gift ? '|gift' : ''}`} className="flex items-center gap-3 bg-gray-50 rounded-lg p-2">
                {/* Product Image */}
                <div className="w-16 h-16 bg-white rounded-lg flex items-center justify-center flex-shrink-0 overflow-hidden border border-gray-200">
                  {item.image_url ? (
                    <img src={item.image_url} alt={item.name_ar} className="w-full h-full object-contain" />
                  ) : (
                    <Package size={24} className="text-gray-300" />
                  )}
                </div>
                {/* Product Info */}
                <div className="flex-1 min-w-0">
                  <p className="font-semibold text-sm text-gray-800 truncate">{item.name_ar}</p>
                  <p className="text-xs text-gray-500">{item.selectedPrice.toFixed(2)} MAD / {unitLabel(item.sale_unit || 'unit')}</p>
                  {item.is_gift && <span className="text-xs text-orange-600 font-medium">🎁 هدية</span>}
                  {(() => {
                    const last = lastClientPriceFor(item)
                    if (!last) return null
                    const same = Math.abs(last.price - Number(item.selectedPrice || 0)) < 0.005
                    const dateLabel = formatPriceDate(last.date)
                    return (
                      <button
                        type="button"
                        disabled={same}
                        onClick={() => applyLastClientPrice(lineKey(item), last.price)}
                        className={`mt-1 w-full text-right text-[11px] rounded-md px-2 py-1 border ${
                          same
                            ? 'bg-gray-50 text-gray-500 border-gray-200'
                            : 'bg-orange-50 text-orange-800 border-orange-300 active:bg-orange-100 font-bold'
                        }`}
                      >
                        آخر ثمن لهذا الزبون: {last.price.toFixed(2)}{dateLabel ? ` · ${dateLabel}` : ''}{same ? ' ✓' : ' ← تطبيق'}
                      </button>
                    )
                  })()}
                </div>
                {/* Quantity Controls */}
                <div className="flex items-center gap-1 bg-white rounded-lg p-1 border border-gray-200">
                  <button
                    onClick={() => updateQuantity(lineKey(item), -1)}
                    className="w-7 h-7 bg-red-100 text-red-600 rounded hover:bg-red-200 flex items-center justify-center text-sm font-bold"
                  >
                    <Minus size={14} />
                  </button>
                  <button
                    type="button"
                    onClick={() => openQuantityPad(item)}
                    className="w-12 text-center font-bold text-sm border border-gray-200 rounded-lg py-1 hover:bg-gray-50"
                    title="تعديل الكمية"
                  >
                    {item.quantity}
                  </button>
                  <button
                    onClick={() => updateQuantity(lineKey(item), 1)}
                    className="w-7 h-7 bg-green-100 text-green-600 rounded hover:bg-green-200 flex items-center justify-center text-sm font-bold"
                  >
                    <Plus size={14} />
                  </button>
                </div>
                {/* Total + suppression */}
                <div className="flex flex-col items-end gap-1 min-w-[60px]">
                  <p className="font-bold text-green-600 text-sm whitespace-nowrap">{(item.selectedPrice * item.quantity).toFixed(2)} DH</p>
                  <button
                    type="button"
                    onClick={() => removeLine(lineKey(item), item.is_gift)}
                    className="w-8 h-8 rounded-lg bg-red-50 text-red-600 hover:bg-red-100 flex items-center justify-center"
                    aria-label="حذف من السلة"
                    title="حذف من السلة"
                  >
                    <Trash2 size={16} />
                  </button>
                </div>
              </div>
            ))}
          </div>

          {(promotionSummary.discountTotal > 0 || promotionSummary.giftItems.length > 0) && (
            <div className="bg-emerald-50 border border-emerald-200 rounded-lg p-3 mb-3 text-sm text-emerald-800 space-y-1">
              {promotionSummary.discountTotal > 0 && (
                <div className="flex items-center justify-between">
                  <span>خصم العروض</span>
                  <span className="font-semibold">- {promotionSummary.discountTotal.toFixed(2)} MAD</span>
                </div>
              )}
              {promotionSummary.giftItems.length > 0 && (
                <div>
                  <span className="font-semibold">هدايا:</span>
                  <div className="text-emerald-700">
                    {promotionSummary.giftItems.map((gift, idx) => (
                      <div key={`${gift.id}-${idx}`}>• {gift.name_ar} × {gift.quantity}</div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}
          <div className="mb-3">
            <OrderPaymentFields value={orderPay} onChange={setOrderPay} remaining={promotionSummary.finalTotal} />
          </div>
          <SubmitButton
            onClick={handleSubmitOrder}
            loading={submitting}
            className="w-full bg-green-600 text-white py-3 rounded-lg font-bold hover:bg-green-700 transition-colors flex items-center justify-center gap-2"
          >
            <Check size={20} />
            تأكيد الطلب
          </SubmitButton>
        </div>
      )}

      {/* Client Selection Modal */}
      {showClientModal && (
        <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50 p-4">
          <div className="bg-white rounded-xl w-full max-w-md max-h-[80vh] overflow-hidden flex flex-col">
            <div className="bg-gradient-to-r from-blue-600 to-blue-700 text-white p-4">
              <h2 className="text-xl font-bold">اختر العميل</h2>
            </div>
            <div className="p-3 border-b bg-white">
              <ListSearchInput
                value={clientSearch}
                onChange={setClientSearch}
                placeholder="ابحث عن عميل (الاسم، الهاتف، المدينة...)"
                autoFocus
                count={clients.filter(c => recordMatches(c, clientSearch)).length}
              />
            </div>
            <div className="flex-1 overflow-y-auto p-4 space-y-2">
              {clients.filter(c => recordMatches(c, clientSearch)).length === 0 && (
                <p className="text-center text-gray-500 py-6">لا يوجد عميل مطابق</p>
              )}
              {clients.filter(c => recordMatches(c, clientSearch)).map((client) => (
                <button
                  key={client.id}
                  onClick={() => {
                    setSelectedClient(client)
                    setShowClientModal(false)
                    setClientSearch('')
                    setCart([]) // Reset cart when changing client
                  }}
                  className="w-full bg-gray-50 hover:bg-blue-50 border-2 border-gray-200 hover:border-blue-300 rounded-lg p-4 text-right transition-colors"
                >
                  <div className="flex items-center justify-between">
                    <p className="font-bold text-gray-800">{client.company_name_ar}</p>
                    <div className="bg-blue-600 text-white px-3 py-1 rounded-full text-sm font-medium">
                      {getTierShortLabel(client.subscription_tier)}
                    </div>
                  </div>
                </button>
              ))}
            </div>
            <div className="p-4 border-t flex gap-2">
              <button
                onClick={() => setShowCreateClientModal(true)}
                className="flex-1 bg-blue-600 text-white py-2 rounded-lg font-bold hover:bg-blue-700 transition-colors flex items-center justify-center gap-2"
              >
                <Plus size={16} />
                عميل جديد
              </button>
              <button
                onClick={() => setShowClientModal(false)}
                className="flex-1 bg-gray-200 text-gray-700 py-2 rounded-lg font-bold hover:bg-gray-300"
              >
                إلغاء
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Create Client Modal */}
      {showCreateClientModal && (
        <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50 p-4">
          <div className="bg-white rounded-xl w-full max-w-md max-h-[90vh] overflow-y-auto">
            <div className="sticky top-0 bg-gradient-to-r from-blue-600 to-blue-700 text-white p-4 rounded-t-xl">
              <h2 className="text-xl font-bold">إضافة عميل جديد</h2>
            </div>
            
            <form onSubmit={handleCreateClient} className="p-4 space-y-4">
              <div>
                <label className="block text-sm font-medium mb-1">الاسم *</label>
                <input
                  type="text"
                  required
                  value={clientForm.company_name_ar}
                  onChange={(e) => setClientForm({ ...clientForm, company_name_ar: e.target.value })}
                  className="w-full px-3 py-2 border rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500"
                  placeholder="اسم العميل / المتجر..."
                />
              </div>

              <div>
                <label className="block text-sm font-medium mb-1">رقم الهاتف *</label>
                <button
                  type="button"
                  onClick={() =>
                    inputPad.open({
                      title: 'رقم الهاتف *',
                      mode: 'alphanumeric',
                      dir: 'ltr',
                      initialValue: clientForm.contact_person_phone || '',
                      onConfirm: (v) => setClientForm({ ...clientForm, contact_person_phone: v }),
                    })
                  }
                  className="w-full px-3 py-2 border rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500 text-left"
                >
                  {clientForm.contact_person_phone || '06xxxxxxxx'}
                </button>
              </div>

              <div>
                <label className="block text-sm font-medium mb-1">العنوان</label>
                <button
                  type="button"
                  onClick={() =>
                    inputPad.open({
                      title: 'العنوان',
                      mode: 'text',
                      initialValue: clientForm.address || '',
                      onConfirm: (v) => setClientForm({ ...clientForm, address: v }),
                    })
                  }
                  className="w-full px-3 py-2 border rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500 text-right"
                >
                  {clientForm.address || 'العنوان الكامل...'}
                </button>
              </div>

              <div>
                <label className="block text-sm font-medium mb-1">المدينة</label>
                <button
                  type="button"
                  onClick={() =>
                    inputPad.open({
                      title: 'المدينة',
                      mode: 'text',
                      initialValue: clientForm.city || '',
                      onConfirm: (v) => setClientForm({ ...clientForm, city: v }),
                    })
                  }
                  className="w-full px-3 py-2 border rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500 text-right"
                >
                  {clientForm.city || 'المدينة...'}
                </button>
              </div>

              <div>
                <label className="block text-sm font-medium mb-1">الفئة *</label>
                <select
                  value={clientForm.subscription_tier}
                  onChange={(e) => setClientForm({ ...clientForm, subscription_tier: e.target.value })}
                  className="w-full px-3 py-2 border rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500"
                >
                  {Object.entries(CATEGORY_LABELS_AR).map(([key, label]) => (
                    <option key={key} value={key}>{label}</option>
                  ))}
                </select>
              </div>

              {/* Photo du magasin */}
              <div className="bg-gray-50 rounded-xl p-4 space-y-3">
                <div className="flex items-center justify-between">
                  <p className="font-semibold text-gray-800">صورة المتجر</p>
                  {clientForm.shop_photo_url && (
                    <button
                      type="button"
                      onClick={() => setClientForm({ ...clientForm, shop_photo_url: '' })}
                      className="text-xs text-red-600 hover:underline"
                    >
                      إزالة
                    </button>
                  )}
                </div>
                {clientForm.shop_photo_url ? (
                  <img
                    src={clientForm.shop_photo_url}
                    alt="shop"
                    className="w-full h-40 object-cover rounded-lg border"
                  />
                ) : (
                  <label className="flex flex-col items-center justify-center gap-2 border-2 border-dashed border-gray-300 rounded-lg p-6 cursor-pointer hover:border-blue-400 hover:bg-white transition-colors">
                    <ImageIcon size={28} className="text-gray-400" />
                    <span className="text-sm text-gray-600">{uploadingPhoto ? 'جاري الرفع...' : 'اختر صورة'}</span>
                    <input
                      type="file"
                      accept="image/*"
                      className="hidden"
                      onChange={handlePhotoChange}
                      disabled={uploadingPhoto}
                    />
                  </label>
                )}
                {/* Ouvre directement l'appareil photo du téléphone */}
                <label className="flex items-center justify-center gap-2 bg-green-600 text-white font-bold text-sm rounded-lg py-2 cursor-pointer hover:bg-green-700">
                  <Camera size={16} />
                  {uploadingPhoto ? 'جاري الرفع...' : 'التقاط صورة'}
                  <input type="file" accept="image/*" capture="environment" className="hidden" onChange={handlePhotoChange} disabled={uploadingPhoto} />
                </label>
                {photoError && <p className="text-xs text-red-600">{photoError}</p>}
              </div>

              <div className="bg-gray-50 rounded-xl p-4 space-y-3">
                <div className="flex items-center justify-between">
                  <div>
                    <p className="font-semibold text-gray-800">موقع المتجر</p>
                    <p className="text-xs text-gray-500">استخدم GPS أو أدخل الإحداثيات يدوياً</p>
                  </div>
                  <button
                    type="button"
                    onClick={handleLocate}
                    disabled={locating}
                    className="flex items-center gap-1 px-3 py-2 rounded-lg text-sm font-semibold border border-blue-200 text-blue-600 hover:bg-blue-50 disabled:opacity-60"
                  >
                    <Navigation size={16} />
                    {locating ? 'جاري التحديد...' : 'تحديد الموقع'}
                  </button>
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="text-xs text-gray-500">خط العرض (Latitude)</label>
                    <div className="flex items-center gap-2 bg-white border border-gray-200 rounded-lg px-3 py-2 text-sm">
                      <MapPin size={14} className="text-gray-400" />
                      <input
                        type="text"
                        value={clientForm.gps_lat}
                        onChange={(e) => setClientForm({ ...clientForm, gps_lat: e.target.value })}
                        className="flex-1 outline-none"
                        placeholder="35.123456"
                      />
                    </div>
                  </div>
                  <div>
                    <label className="text-xs text-gray-500">خط الطول (Longitude)</label>
                    <div className="flex items-center gap-2 bg-white border border-gray-200 rounded-lg px-3 py-2 text-sm">
                      <MapPin size={14} className="text-gray-400" />
                      <input
                        type="text"
                        value={clientForm.gps_lng}
                        onChange={(e) => setClientForm({ ...clientForm, gps_lng: e.target.value })}
                        className="flex-1 outline-none"
                        placeholder="-6.789012"
                      />
                    </div>
                  </div>
                </div>
                {(clientForm.gps_lat && clientForm.gps_lng) && (
                  <p className="text-xs text-green-600">✅ تم حفظ الإحداثيات ({clientForm.gps_lat}, {clientForm.gps_lng})</p>
                )}
              </div>

              <div className="flex gap-3 pt-4">
                <button
                  type="button"
                  onClick={() => setShowCreateClientModal(false)}
                  className="flex-1 bg-gray-200 text-gray-700 py-3 rounded-lg font-bold hover:bg-gray-300 transition-colors"
                >
                  إلغاء
                </button>
                <SubmitButton
                  type="submit"
                  loading={loading}
                  className="flex-1 bg-blue-600 text-white py-3 rounded-lg font-bold hover:bg-blue-700 transition-colors"
                >
                  حفظ
                </SubmitButton>
              </div>
            </form>
          </div>
        </div>
      )}
      {inputPad.Modal}
      {/* Raccourcis des pages du commercial */}
      <CommercialBottomNav fixed />
    </div>
  )
}
