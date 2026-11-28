import { useEffect, useState, useRef, useMemo, useCallback } from 'react'
import { Search, Plus, Package, Edit2, AlertCircle, TrendingUp, Upload, Barcode, Trash2, Box, ChevronLeft, ChevronRight } from 'lucide-react'
import { getCategoryLabelArabic } from '../utils/categoryLabels'
import { supabase } from '../lib/supabase'
import * as XLSX from 'xlsx'
import { BarcodeScanner } from '../components/BarcodeScanner'
import { useInputPad } from '../components/useInputPad'
import SubmitButton from '../components/SubmitButton'
import { normalizeSearch } from '../utils/searchNormalize'

interface ProductVariant {
  id?: string
  product_id?: string
  primary_variant_id?: string
  variant_name: string
  unit_type: string
  quantity_contained: number
  barcode: string | null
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

interface ProductPrimaryVariant {
  id?: string
  product_id?: string
  variant_name: string
  barcode: string | null
  price_a: number
  price_b: number
  price_c: number
  price_d: number
  price_e: number
  is_active: boolean
  is_default: boolean
}

interface Product {
  id: string
  name_ar: string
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
  created_at?: string
  weight?: number
  weight_unit?: string
  is_active?: boolean
  variants?: ProductVariant[]
}

interface Category {
  id: string
  name_ar: string
  name_en?: string
  description_ar?: string
  description_en?: string
}

interface ProductsCacheEntry {
  ts: number
  products: Product[]
}

let productsMemoryCache: ProductsCacheEntry | null = null

export default function ProductsPage() {
  const inputPad = useInputPad()
  const [products, setProducts] = useState<Product[]>([])
  const [categories, setCategories] = useState<Category[]>([])
  const [loading, setLoading] = useState(true)
  const [searchTerm, setSearchTerm] = useState('')
  const [selectedCategory, setSelectedCategory] = useState<string | null>(null)
  const [stockFilter, setStockFilter] = useState<'all' | 'out' | 'low' | 'available'>('all')
  const [showInactive, setShowInactive] = useState(false)
  const [selectedProductIds, setSelectedProductIds] = useState<Set<string>>(new Set())
  const [bulkTargetCategoryId, setBulkTargetCategoryId] = useState<string>('')
  const [bulkLoading, setBulkLoading] = useState(false)
  const [showEditModal, setShowEditModal] = useState(false)
  const [showStockModal, setShowStockModal] = useState(false)
  const [showAddModal, setShowAddModal] = useState(false)
  const [showEditProductModal, setShowEditProductModal] = useState(false)
  const [selectedProduct, setSelectedProduct] = useState<Product | null>(null)
  const [editingPrice, setEditingPrice] = useState<{ productId: string; field: string; value: string } | null>(null)
  const [editPrice, setEditPrice] = useState('')
  const [stockQuantity, setStockQuantity] = useState('')
  const [isSavingProduct, setIsSavingProduct] = useState(false)
  const [formData, setFormData] = useState({
    name_ar: '',
    sku: '',
    category_id: '',
    category_name: '', // Ajout pour la modification de catégorie lors du scan
    cost_price: '',
    price_a: '',
    price_b: '',
    price_c: '',
    price_d: '',
    price_e: '',
    quantity_in_stock: '0',
    image_url: '',
  })
  const [variants, setVariants] = useState<ProductVariant[]>([])
  const [primaryVariants, setPrimaryVariants] = useState<ProductPrimaryVariant[]>([])

  const [barcodeInput, setBarcodeInput] = useState('')
  const [barcodeLookupLoading, setBarcodeLookupLoading] = useState(false)
  const [barcodeLookupError, setBarcodeLookupError] = useState<string | null>(null)
  const [barcodeLookupResult, setBarcodeLookupResult] = useState<null | {
    name: string
    category: string
    image: string
    brand?: string
    size?: string
  }>(null)
  const [imagePreview, setImagePreview] = useState<string>('')
  const [isUploading, setIsUploading] = useState(false)
  const barcodeInputRef = useRef<HTMLInputElement | null>(null)

  // Pagination
  const PRODUCTS_PER_PAGE = 30
  const PRODUCTS_CACHE_KEY = 'products_page_cache'
  const PRODUCTS_CACHE_TTL_MS = 2 * 60 * 1000
  const [currentPage, setCurrentPage] = useState(1)
  const [debouncedSearch, setDebouncedSearch] = useState('')
  const lastLoadRef = useRef<number>(0)
  const productsCacheDisabledRef = useRef(false)

  // Import Excel progress
  const [importProgress, setImportProgress] = useState<{ current: number; total: number; added: number; duplicates: number; noBarcode: number; noName: number; errors: number } | null>(null)
  
  // Barcode scanner
  const [showBarcodeScanner, setShowBarcodeScanner] = useState(false)

  useEffect(() => {
    loadProducts()
    loadCategories()
  }, [])

  useEffect(() => {
    loadProducts(true)
  }, [showInactive])

  // Debounce search input (300ms)
  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedSearch(searchTerm)
      setCurrentPage(1)
    }, 300)
    return () => clearTimeout(timer)
  }, [searchTerm])

  // Reset page when category changes
  useEffect(() => {
    setCurrentPage(1)
  }, [selectedCategory])

  // Recharger les données lorsque la page devient visible (throttled: max once per 60s)
  useEffect(() => {
    const handleVisibilityChange = () => {
      if (!document.hidden && Date.now() - lastLoadRef.current > 60000) {
        console.log('Page became visible, reloading products...')
        loadProducts()
      }
    }

    const handleFocus = () => {
      if (Date.now() - lastLoadRef.current > 60000) {
        console.log('Page gained focus, reloading products...')
        loadProducts()
      }
    }

    document.addEventListener('visibilitychange', handleVisibilityChange)
    window.addEventListener('focus', handleFocus)

    return () => {
      document.removeEventListener('visibilitychange', handleVisibilityChange)
      window.removeEventListener('focus', handleFocus)
    }
  }, [])

  useEffect(() => {
    if (!showAddModal) return
    // autofocus for USB barcode scanners (they type then press Enter)
    setTimeout(() => barcodeInputRef.current?.focus(), 50)
  }, [showAddModal])

  // Auto lookup on barcode scan/type in add modal
  useEffect(() => {
    if (!showAddModal) return
    const trimmed = barcodeInput.trim()
    if (trimmed.length < 6) return
    const timeout = setTimeout(() => handleBarcodeLookup(trimmed), 250)
    return () => clearTimeout(timeout)
  }, [barcodeInput, showAddModal])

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

  const writeProductsCache = (productsToCache: Product[]) => {
    productsMemoryCache = { ts: Date.now(), products: productsToCache }

    if (productsCacheDisabledRef.current) return

    try {
      const payload = JSON.stringify(productsMemoryCache)

      // Prevent quota overflow in browsers with strict sessionStorage limits.
      if (payload.length > 2_500_000) {
        productsCacheDisabledRef.current = true
        sessionStorage.removeItem(PRODUCTS_CACHE_KEY)
        return
      }

      sessionStorage.setItem(PRODUCTS_CACHE_KEY, payload)
    } catch (error) {
      const domErr = error as DOMException
      const isQuotaError =
        domErr?.name === 'QuotaExceededError' ||
        domErr?.name === 'NS_ERROR_DOM_QUOTA_REACHED'

      if (isQuotaError) {
        productsCacheDisabledRef.current = true
        try {
          sessionStorage.removeItem(PRODUCTS_CACHE_KEY)
        } catch {
        }
      }
    }
  }

  const loadProducts = async (forceRefresh = false) => {
    setLoading(true)
    try {
      const startedAt = performance.now()

      if (!forceRefresh) {
        if (
          productsMemoryCache &&
          Date.now() - productsMemoryCache.ts < PRODUCTS_CACHE_TTL_MS
        ) {
          setProducts(productsMemoryCache.products || [])
          lastLoadRef.current = Date.now()
          return
        }

        try {
          const rawCache = sessionStorage.getItem(PRODUCTS_CACHE_KEY)
          if (rawCache) {
            const parsed = JSON.parse(rawCache) as { ts?: number; products?: Product[] }
            const isValid =
              typeof parsed?.ts === 'number' &&
              Date.now() - parsed.ts < PRODUCTS_CACHE_TTL_MS &&
              Array.isArray(parsed?.products)

            if (isValid) {
              setProducts(parsed.products || [])
              productsMemoryCache = { ts: parsed.ts as number, products: parsed.products || [] }
              lastLoadRef.current = Date.now()
              return
            }
          }
        } catch (cacheError) {
          console.warn('Products cache parse error, ignoring cache:', cacheError)
        }
      }

      // Helper: batch .in() queries in PARALLEL — keep batch small to avoid URL length limit
      const BATCH_IN_SIZE = 300
      const batchInParallel = async (table: string, select: string, column: string, ids: string[], extraFilters?: (q: any) => any) => {
        const chunks: string[][] = []
        for (let i = 0; i < ids.length; i += BATCH_IN_SIZE) {
          chunks.push(ids.slice(i, i + BATCH_IN_SIZE))
        }
        const results = await Promise.all(
          chunks.map(chunk => {
            let q = supabase.from(table).select(select).in(column, chunk)
            if (extraFilters) q = extraFilters(q)
            return q
          })
        )
        let allRows: any[] = []
        for (const { data, error } of results) {
          if (error) throw error
          allRows = allRows.concat(data || [])
        }
        return allRows
      }

      // Paginate to fetch ALL products (sequential — safe with Supabase)
      const fetchProductsStartedAt = performance.now()
      let allData: any[] = []
      let from = 0
      const pageSize = 1000
      while (true) {
        let productsQuery = supabase
          .from('products')
          .select('id, name_ar, sku, cost_price, price_a, price_b, price_c, price_d, price_e, stock, category_id, image_url, created_at, weight, weight_unit, is_active')
          // Les produits ajoutés récemment apparaissent EN HAUT de la liste
          // (demande client : un nouveau produit se perdait en bas / au milieu).
          .order('created_at', { ascending: false, nullsFirst: false })
          // Tiebreaker unique: évite les lignes sautées/dupliquées en pagination
          // .range() quand des created_at sont à égalité (au-delà de 1000 produits).
          .order('id', { ascending: true })
          .range(from, from + pageSize - 1)
        if (!showInactive) productsQuery = productsQuery.eq('is_active', true)
        const { data: page, error: pageError } = await productsQuery
        if (pageError) throw pageError
        if (!page || page.length === 0) break
        allData = allData.concat(page)
        if (page.length < pageSize) break
        from += pageSize
      }
      console.log('⏱️ fetch products:', (performance.now() - fetchProductsStartedAt).toFixed(2), 'ms')
      console.log('Produits récupérés:', allData.length, 'produits')

      if (allData.length > 0) {
        const fetchVariantsStartedAt = performance.now()
        // Fetch ALL active variants via pagination (no IN filter = no URL length issues)
        const variants: any[] = []
        let varFrom = 0
        const varPageSize = 1000
        while (true) {
          const { data: varPage, error: varErr } = await supabase
            .from('product_variants')
            .select('product_id, primary_variant_id, unit_type, quantity_contained, stock')
            .eq('is_active', true)
            // Ordre stable pour une pagination .range() fiable (sinon variantes
            // manquantes => stock "unités" faussé sur certains produits).
            .order('id', { ascending: true })
            .range(varFrom, varFrom + varPageSize - 1)
          if (varErr) { console.warn('Error loading product variants:', varErr); break }
          if (!varPage || varPage.length === 0) break
          variants.push(...varPage)
          if (varPage.length < varPageSize) break
          varFrom += varPageSize
        }
        console.log('⏱️ fetch variants:', (performance.now() - fetchVariantsStartedAt).toFixed(2), 'ms')

        const byProduct = new Map<string, any[]>()
        variants.forEach(v => {
          const list = byProduct.get(v.product_id) || []
          list.push(v)
          byProduct.set(v.product_id, list)
        })

        const enriched = allData.map(p => {
          const vs = byProduct.get(p.id) || []
          const unitPieces = vs
            .filter(v => v.unit_type === 'unit')
            .reduce((sum: number, v: any) => sum + (Number(v.stock) || 0), 0)

          const cartonPieces = vs
            .filter(v => v.unit_type === 'carton')
            .reduce((sum: number, v: any) => {
              const unitsPerCarton = Number(v.quantity_contained) || 0
              const cartons = Number(v.stock) || 0
              if (unitsPerCarton <= 0 || cartons <= 0) return sum
              return sum + (cartons * unitsPerCarton)
            }, 0)

          const displayPieces = unitPieces > 0
            ? unitPieces
            : (cartonPieces > 0 ? cartonPieces : (p.stock || 0))

          return {
            ...p,
            stock: displayPieces,
          }
        })

        setProducts(enriched)
        writeProductsCache(enriched)
      } else {
        setProducts([])
        productsMemoryCache = { ts: Date.now(), products: [] }
        sessionStorage.removeItem(PRODUCTS_CACHE_KEY)
      }
      lastLoadRef.current = Date.now()
      console.log('⏱️ Products loadProducts total:', (performance.now() - startedAt).toFixed(2), 'ms')
    } catch (error) {
      if (!isAbortError(error)) {
        console.error('Error loading products:', error)
      }
    } finally {
      setLoading(false)
    }
  }

  const openAddModal = () => {
    setSelectedProduct(null)
    setFormData({
      name_ar: '',
      sku: '',
      category_id: '',
      category_name: '',
      cost_price: '',
      price_a: '',
      price_b: '',
      price_c: '',
      price_d: '',
      price_e: '',
      quantity_in_stock: '0',
      image_url: '',
    })
    setVariants([])
    setPrimaryVariants([])
    setImagePreview('')
    setBarcodeInput('')
    setBarcodeLookupError(null)
    setBarcodeLookupResult(null)
    setShowAddModal(true)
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
      if (!isAbortError(error)) {
        console.error('Error loading categories:', error)
      }
    }
  }

  const normalizeCategoryName = (name: string) => String(name || '').trim()

  const simplifyAndTranslateCategory = (raw: string) => {
    const input = String(raw || '').trim()
    if (!input) return ''

    // If categories come like "A,B,C", take the last (most specific)
    const last = input
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
      .slice(-1)[0] || input

    const key = last.toLowerCase()
    const map: Record<string, string> = {
      'beverages': 'مشروبات',
      'waters': 'مياه',
      'water': 'مياه',
      'mineral waters': 'مياه معدنية',
      'natural mineral waters': 'مياه معدنية طبيعية',
      'spring waters': 'مياه الينابيع',
      'juice': 'عصير',
      'juices': 'عصائر',
      'milk': 'حليب',
      'yogurt': 'ياغورت',
      'tea': 'شاي',
      'coffee': 'قهوة',
      'soft drinks': 'مشروبات غازية',
      'carbonated drinks': 'مشروبات غازية',
    }

    return map[key] || last
  }

  const ensureCategoryId = async (name: string): Promise<string | null> => {
    const categoryName = normalizeCategoryName(name)
    if (!categoryName) return null

    const local = categories.find((c) => String(c.name_ar || '').trim().toLowerCase() === categoryName.toLowerCase())
    if (local?.id) return local.id

    const { data: existing, error: findErr } = await supabase
      .from('product_categories')
      .select('id, name_ar')
      .eq('name_ar', categoryName)
      .limit(1)
      .maybeSingle()

    if (!findErr && existing?.id) {
      // refresh local list lazily
      setCategories((prev) => {
        if (prev.some((c) => c.id === existing.id)) return prev
        return [...prev, existing as any]
      })
      return existing.id
    }

    const { data: created, error: createErr } = await supabase
      .from('product_categories')
      .insert({ name_ar: categoryName })
      .select('id, name_ar')
      .single()

    if (createErr) {
      console.error('Error creating category:', createErr)
      return null
    }

    setCategories((prev) => [...prev, created as any])
    return created?.id || null
  }

  const fetchGoUpcProduct = async (barcode: string) => {
    const fetchOpenFoodFacts = async () => {
      try {
        const response = await fetch(`https://world.openfoodfacts.org/api/v2/product/${barcode}.json`)
        if (!response.ok) return null
        const data = await response.json()
        if (data.status !== 1 || !data.product) return null
        const product = data.product

        const offQuantity = String(product.quantity || '').trim()
        const offQtyNum = product.product_quantity ? Number(product.product_quantity) : NaN
        const offQtyUnit = String(product.product_quantity_unit || '').trim()
        const offSize = offQuantity || ((Number.isFinite(offQtyNum) && offQtyUnit) ? `${offQtyNum} ${offQtyUnit}` : '')

        return {
          name_ar: String(product.product_name_ar || '').trim(),
          name: String(product.product_name || '').trim(),
          category: String(product.categories || product.categories_tags?.[0] || '').trim(),
          image: String(product.image_front_url || product.image_url || '').trim(),
          brand: product.brands ? String(product.brands).trim() : undefined,
          size: offSize,
        }
      } catch (openFoodError) {
        console.warn('Open Food Facts API failed:', openFoodError)
        return null
      }
    }

    let edgeProduct: { name: string; category: string; image: string; brand?: string; size?: string } | null = null

    // Try Supabase Edge Function first
    try {
      const { data, error } = await supabase.functions.invoke('go-upc-scrape', {
        body: { barcode }
      })

      if (!error) {
        const ok = Boolean((data as any)?.success)
        if (ok) {
          const p = (data as any)?.product || {}
          edgeProduct = {
            name: String(p?.name || '').trim(),
            category: String(p?.category || '').trim(),
            image: String(p?.image || '').trim(),
            brand: p?.brand ? String(p.brand).trim() : undefined,
            size: p?.size ? String(p.size).trim() : undefined,
          }
        }
      }
    } catch (edgeFunctionError) {
      console.warn('Edge Function failed, trying fallback API:', edgeFunctionError)
    }

    // Always try OpenFoodFacts to get Arabic name if available (no external translation)
    const off = await fetchOpenFoodFacts()
    if (edgeProduct) {
      return {
        ...edgeProduct,
        name: off?.name_ar || edgeProduct.name || off?.name || '',
        category: edgeProduct.category || off?.category || '',
        image: edgeProduct.image || off?.image || '',
        brand: edgeProduct.brand || off?.brand,
        size: edgeProduct.size || off?.size || undefined,
      }
    }

    // If Edge Function fails, fallback to OpenFoodFacts
    if (off) {
      return {
        name: off.name_ar || off.name || '',
        category: off.category || '',
        image: off.image || '',
        brand: off.brand,
        size: off.size || undefined,
      }
    }

    // Second fallback: UPCItemDB API
    try {
      const response = await fetch(`https://api.upcitemdb.com/prod/trial/lookup?upc=${barcode}`)
      if (response.ok) {
        const data = await response.json()
        if (data.code === 'OK' && data.items && data.items.length > 0) {
          const item = data.items[0]
          return {
            name: String(item.title || '').trim(),
            category: String(item.category || '').trim(),
            image: String(item.image || '').trim(),
            brand: item.brand ? String(item.brand).trim() : undefined,
            size: undefined,
          }
        }
      }
    } catch (upcItemError) {
      console.warn('UPCItemDB API failed:', upcItemError)
    }

    // If all APIs fail, throw error
    throw new Error('Product not found in any database')
  }

  const parseSizeToVariantFields = (size?: string): { unit_type: string; quantity_contained: number; variant_name: string } => {
    const raw = String(size || '').trim()
    if (!raw) {
      return { unit_type: 'unit', quantity_contained: 1, variant_name: 'وحدة' }
    }

    const formatQtyAr = (n: number) => {
      const rounded = Math.round(n * 1000) / 1000
      const s = String(rounded)
      const trimmed = s.includes('.') ? s.replace(/0+$/, '').replace(/\.$/, '') : s
      return trimmed.replace('.', ',')
    }

    const toVariantNameAr = (qty: number, unitType: string, original?: string) => {
      if (!Number.isFinite(qty) || qty <= 0) return original || raw
      if (unitType === 'litre') return `الكمية: ${formatQtyAr(qty)} لتر`
      if (unitType === 'kg') return `الكمية: ${formatQtyAr(qty)} كيلو`
      return original || raw
    }

    // Examples: "1 Kg", "1,5 L", "500 g", "330 ml", "1.5L"
    const normalized = raw.replace(/\s+/g, ' ').trim()
    const m = normalized.match(/^\s*([0-9]+(?:[\.,][0-9]+)?)\s*([a-zA-Z]+)\b/)
    if (!m) {
      return { unit_type: 'unit', quantity_contained: 1, variant_name: raw }
    }

    const qtyRaw = String(m[1] || '').replace(',', '.')
    const qty = Number(qtyRaw)
    const unit = String(m[2] || '').toLowerCase()
    if (!Number.isFinite(qty) || qty <= 0) {
      return { unit_type: 'unit', quantity_contained: 1, variant_name: raw }
    }

    // Mass
    if (unit === 'kg' || unit === 'kgs' || unit === 'kilogram' || unit === 'kilograms') {
      return { unit_type: 'kg', quantity_contained: qty, variant_name: toVariantNameAr(qty, 'kg', raw) }
    }
    if (unit === 'g' || unit === 'gr' || unit === 'gram' || unit === 'grams') {
      const kg = qty / 1000
      return { unit_type: 'kg', quantity_contained: kg, variant_name: toVariantNameAr(kg, 'kg', raw) }
    }

    // Volume
    if (unit === 'l' || unit === 'lt' || unit === 'liter' || unit === 'litre' || unit === 'liters' || unit === 'litres') {
      return { unit_type: 'litre', quantity_contained: qty, variant_name: toVariantNameAr(qty, 'litre', raw) }
    }
    if (unit === 'ml') {
      const l = qty / 1000
      return { unit_type: 'litre', quantity_contained: l, variant_name: toVariantNameAr(l, 'litre', raw) }
    }
    if (unit === 'cl') {
      const l = qty / 100
      return { unit_type: 'litre', quantity_contained: l, variant_name: toVariantNameAr(l, 'litre', raw) }
    }
    if (unit === 'dl') {
      const l = qty / 10
      return { unit_type: 'litre', quantity_contained: l, variant_name: toVariantNameAr(l, 'litre', raw) }
    }

    return { unit_type: 'unit', quantity_contained: 1, variant_name: raw }
  }

  const handleImageUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    if (file) {
      // Validate file type
      if (!file.type.startsWith('image/')) {
        alert('يرجى اختيار ملف صورة صالح')
        return
      }
      
      // Validate file size (max 5MB)
      if (file.size > 5 * 1024 * 1024) {
        alert('حجم الصورة يجب أن لا يتجاوز 5 ميجابايت')
        return
      }
      
      try {
        setIsUploading(true)
        
        // Upload to Supabase Storage
        const fileName = `products/${Date.now()}-${file.name}`
        const { data: uploadData, error: uploadError } = await supabase.storage
          .from('product-images')
          .upload(fileName, file, {
            cacheControl: '3600',
            upsert: true
          })
        
        if (uploadError) {
          console.error('Upload error:', uploadError)
          alert('فشل رفع الصورة. يرجى المحاولة مرة أخرى.')
          return
        }
        
        // Get public URL
        const { data: { publicUrl } } = supabase.storage
          .from('product-images')
          .getPublicUrl(uploadData.path)
        
        // Update form with public URL
        setImagePreview(publicUrl)
        setFormData({ ...formData, image_url: publicUrl })
        
        console.log('Image uploaded successfully:', publicUrl)
      } catch (error) {
        console.error('Error uploading image:', error)
        alert('حدث خطأ أثناء رفع الصورة')
      } finally {
        setIsUploading(false)
      }
    }
  }

  const handleBarcodeLookup = async (barcodeRaw?: string) => {
    const barcode = String(barcodeRaw ?? barcodeInput).trim()
    if (!barcode) return

    // Ignore archived products — they can be reactivated on add
    const existingProduct = products.find((p) => String(p.sku || '').trim() === barcode && (p as any).is_active !== false)
    if (existingProduct) {
      setBarcodeLookupError('هذا المنتج مُسجّل مسبقاً في لائحة المنتجات')
      setBarcodeLookupResult(null)
      setBarcodeInput('')
      setFormData((prev) => ({ ...prev, sku: '' }))
      setTimeout(() => barcodeInputRef.current?.focus(), 50)
      return
    }

    setBarcodeLookupLoading(true)
    setBarcodeLookupError(null)
    setBarcodeLookupResult(null)

    try {
      const product = await fetchGoUpcProduct(barcode)
      setBarcodeLookupResult(product)

      setFormData((prev) => ({
        ...prev,
        name_ar: product.name || prev.name_ar,
        sku: barcode,
        // category_id intentionally left as-is (filled later from purchases)
        image_url: product.image || prev.image_url,
      }))

      // Set image preview if image found from barcode lookup
      if (product.image) {
        setImagePreview(product.image)
      }
    } catch (err: any) {
      console.error('Barcode lookup error:', err)
      setBarcodeLookupError('لم يتم العثور على المنتج لهذا الباركود')
    } finally {
      setBarcodeLookupLoading(false)
    }
  }

  const filteredProducts = useMemo(() => {
    const search = normalizeSearch(debouncedSearch)
    return products.filter(product => {
      if (search) {
        const nameMatch = normalizeSearch(product.name_ar).includes(search)
        const skuMatch = normalizeSearch(product.sku).includes(search)
        if (!nameMatch && !skuMatch) return false
      }
      if (stockFilter === 'out' && product.stock !== 0) return false
      if (stockFilter === 'low' && !(product.stock > 0 && product.stock < 10)) return false
      if (stockFilter === 'available' && product.stock < 10) return false
      if (selectedCategory === null) return true
      if (selectedCategory === 'no-family') return !product.category_id
      return product.category_id === selectedCategory
    })
  }, [products, debouncedSearch, selectedCategory, stockFilter, showInactive])

  const totalPages = Math.max(1, Math.ceil(filteredProducts.length / PRODUCTS_PER_PAGE))
  const safePage = Math.min(currentPage, totalPages)
  const paginatedProducts = useMemo(() => {
    const start = (safePage - 1) * PRODUCTS_PER_PAGE
    return filteredProducts.slice(start, start + PRODUCTS_PER_PAGE)
  }, [filteredProducts, safePage, PRODUCTS_PER_PAGE])

  const allFilteredSelected = filteredProducts.length > 0 && filteredProducts.every((p) => selectedProductIds.has(p.id))

  const toggleProductSelection = (id: string, nextChecked?: boolean) => {
    setSelectedProductIds((prev) => {
      const next = new Set(prev)
      const shouldSelect = typeof nextChecked === 'boolean' ? nextChecked : !next.has(id)
      if (shouldSelect) next.add(id)
      else next.delete(id)
      return next
    })
  }

  const clearSelection = () => setSelectedProductIds(new Set())

  const selectAllFiltered = () => {
    setSelectedProductIds(new Set(filteredProducts.map((p) => p.id)))
  }

  const handleBulkMoveToFamily = async () => {
    const ids = Array.from(selectedProductIds)
    if (ids.length === 0) return

    const target = bulkTargetCategoryId
    if (!target) {
      alert('⚠️ اختر عائلة أولاً')
      return
    }

    const categoryId = target === 'no-family' ? null : target

    setBulkLoading(true)
    try {
      const { error } = await supabase
        .from('products')
        .update({ category_id: categoryId })
        .in('id', ids)

      if (error) throw error
      await loadProducts(true)
      await loadCategories()
      clearSelection()
      setBulkTargetCategoryId('')
      alert('✅ تم نقل المنتجات بنجاح')
    } catch (e) {
      console.error('Error bulk moving products:', e)
      alert('❌ حدث خطأ أثناء نقل المنتجات')
    } finally {
      setBulkLoading(false)
    }
  }

  const archiveProducts = async (ids: string[]) => {
    if (ids.length === 0) return
    const ok = confirm(`حذف/أرشفة ${ids.length} منتج؟`)
    if (!ok) return

    setBulkLoading(true)
    try {
      {
        const { error } = await supabase
          .from('products')
          .update({ is_active: false } as any)
          .in('id', ids)

        if (error) throw error
      }

      {
        const { error } = await supabase
          .from('product_variants')
          .update({ is_active: false, is_default: false } as any)
          .in('product_id', ids)
        if (error) throw error
      }

      {
        const { error } = await supabase
          .from('product_primary_variants')
          .update({ is_active: false, is_default: false } as any)
          .in('product_id', ids)
        if (error) throw error
      }

      await loadProducts(true)
      clearSelection()
      alert('✅ تم حذف/أرشفة المنتجات')
    } catch (e) {
      console.error('Error archiving products:', e)
      alert('❌ حدث خطأ أثناء حذف/أرشفة المنتجات')
    } finally {
      setBulkLoading(false)
    }
  }

  const handleBulkArchive = async () => {
    const ids = Array.from(selectedProductIds)
    await archiveProducts(ids)
  }

  const handleArchiveOne = async (product: Product) => {
    await archiveProducts([product.id])
  }

  const getStockStatus = (stock: number) => {
    if (stock === 0) {
      return { text: 'نفذ المخزون', color: 'text-red-700 bg-red-100' }
    } else if (stock < 10) {
      return { text: 'منخفض', color: 'text-orange-700 bg-orange-100' }
    } else if (stock < 50) {
      return { text: 'متوسط', color: 'text-yellow-700 bg-yellow-100' }
    } else {
      return { text: 'جيد', color: 'text-green-700 bg-green-100' }
    }
  }

  // Propage un prix modifié dans la page Produits vers les variantes utilisées
  // à la vente : la variante primaire par défaut (lue par la caisse/POS) et la
  // variante d'unité de base (quantity_contained <= 1, lue par le commercial).
  // Sans cela, changer le prix ici ne se reflète pas en caisse ni chez le commercial.
  const propagatePriceToVariants = async (
    productId: string,
    field: 'price_a' | 'price_b' | 'price_c' | 'price_d' | 'price_e',
    priceVal: number
  ) => {
    try {
      // Variante primaire par défaut → prix affiché en caisse (POS)
      const { data: primaries } = await supabase
        .from('product_primary_variants')
        .select('id, is_default')
        .eq('product_id', productId)
        .eq('is_active', true)
      if (primaries && primaries.length > 0) {
        const target = (primaries as any[]).find(v => v.is_default) || primaries[0]
        await supabase
          .from('product_primary_variants')
          .update({ [field]: priceVal } as any)
          .eq('id', (target as any).id)
      }

      // Variante(s) d'unité de base → prix lu par le commercial (on ne touche
      // pas aux variantes d'emballage type carton, quantity_contained > 1)
      const { data: variants } = await supabase
        .from('product_variants')
        .select('id, quantity_contained')
        .eq('product_id', productId)
        .eq('is_active', true)
      const baseIds = (variants as any[] || [])
        .filter(v => !v.quantity_contained || Number(v.quantity_contained) <= 1)
        .map(v => v.id)
      if (baseIds.length > 0) {
        await supabase
          .from('product_variants')
          .update({ [field]: priceVal } as any)
          .in('id', baseIds)
      }
    } catch (error) {
      console.error('Error propagating price to variants:', error)
    }
  }

  const handleEditPrice = async () => {
    if (!selectedProduct || !editPrice) return

    try {
      await supabase
        .from('products')
        .update({ price_a: parseFloat(editPrice) })
        .eq('id', selectedProduct.id)

      await propagatePriceToVariants(selectedProduct.id, 'price_a', parseFloat(editPrice))

      await loadProducts(true)
      setShowEditModal(false)
      setSelectedProduct(null)
      setEditPrice('')
      alert('✅ تم تحديث السعر بنجاح')
    } catch (error) {
      console.error('Error updating price:', error)
      alert('❌ حدث خطأ')
    }
  }

  const handlePriceClick = (product: Product, field: 'name_ar' | 'stock' | 'price_a' | 'price_b' | 'price_c' | 'price_d' | 'price_e') => {
    const currentValue = product[field]
    setEditingPrice({ productId: product.id, field, value: currentValue ? currentValue.toString() : '' })
  }

  const handlePriceSave = async (moveToNext: boolean = false) => {
    if (!editingPrice) return
    const { productId, field, value } = editingPrice
    
    // Don't save if value is empty for name field
    if (field === 'name_ar' && (!value || value.trim() === '')) {
      setEditingPrice(null)
      return
    }
    
    try {
      // Determine the new value based on field type
      let newValue: string | number
      if (field === 'name_ar') {
        newValue = value.trim()
      } else if (field === 'stock') {
        newValue = parseInt(value) || 0
      } else {
        // Price fields
        newValue = parseFloat(value) || 0
      }
      
      const { error } = await supabase
        .from('products')
        .update({ [field]: newValue })
        .eq('id', productId)
      
      if (error) throw error

      // Répercuter le prix sur les variantes vendues (caisse + commercial)
      if (field !== 'name_ar' && field !== 'stock') {
        await propagatePriceToVariants(
          productId,
          field as 'price_a' | 'price_b' | 'price_c' | 'price_d' | 'price_e',
          newValue as number
        )
      }

      // Update local state
      setProducts(products.map(p => p.id === productId ? { ...p, [field]: newValue } : p))
      
      if (moveToNext) {
        // Navigation order: name_ar -> stock -> price_a -> price_b -> price_c -> price_d -> price_e
        const fields: ('name_ar' | 'stock' | 'price_a' | 'price_b' | 'price_c' | 'price_d' | 'price_e')[] = ['name_ar', 'stock', 'price_a', 'price_b', 'price_c', 'price_d', 'price_e']
        const typedField = field as 'name_ar' | 'stock' | 'price_a' | 'price_b' | 'price_c' | 'price_d' | 'price_e'
        const currentIndex = fields.indexOf(typedField)
        const nextField = fields[currentIndex + 1]
        
        if (nextField) {
          const currentProduct = products.find(p => p.id === productId)
          const nextValue = currentProduct?.[nextField]
          setEditingPrice({ productId, field: nextField, value: nextValue ? nextValue.toString() : '' })
        } else {
          setEditingPrice(null)
        }
      } else {
        setEditingPrice(null)
      }
    } catch (error) {
      console.error('Error updating:', error)
      alert('❌ حدث خطأ أثناء التحديث')
      setEditingPrice(null)
    }
  }

  const handleAddStock = async () => {
    if (!selectedProduct || !stockQuantity) return

    try {
      await supabase
        .from('products')
        .update({ 
          stock: selectedProduct.stock + parseInt(stockQuantity)
        })
        .eq('id', selectedProduct.id)

      await loadProducts(true)
      setShowStockModal(false)
      setSelectedProduct(null)
      setStockQuantity('')
      alert('✅ تم إضافة المخزون بنجاح')
    } catch (error) {
      console.error('Error adding stock:', error)
      alert('❌ حدث خطأ')
    }
  }

  const handleEditProduct = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!selectedProduct) return

    setIsSavingProduct(true)
    try {
      const packagingManagedByPurchases = true
      const activePrimary = primaryVariants.filter(v => v.is_active !== false)
      const normalizedPrimary = activePrimary.length > 0
        ? (() => {
            const hasDefault = activePrimary.some(v => v.is_default)
            if (hasDefault) return activePrimary
            const copy = [...activePrimary]
            copy[0] = { ...copy[0], is_default: true }
            return copy
          })()
        : [{
            variant_name: 'افتراضي',
            barcode: cleanBarcode(formData.sku),
            price_a: parsePrice(formData.price_a),
            price_b: parsePrice(formData.price_b),
            price_c: parsePrice(formData.price_c),
            price_d: parsePrice(formData.price_d),
            price_e: parsePrice(formData.price_e),
            is_active: true,
            is_default: true,
          } as ProductPrimaryVariant]

      const defaultPrimaryVariant = normalizedPrimary.find(v => v.is_default) || normalizedPrimary[0]
      const productData: any = {
        name_ar: formData.name_ar,
        sku: formData.sku,
        category_id: formData.category_id || null,
        cost_price: parsePrice(formData.cost_price),
        price_a: defaultPrimaryVariant?.price_a ?? parsePrice(formData.price_a),
        price_b: defaultPrimaryVariant?.price_b ?? parsePrice(formData.price_b),
        price_c: defaultPrimaryVariant?.price_c ?? parsePrice(formData.price_c),
        price_d: defaultPrimaryVariant?.price_d ?? parsePrice(formData.price_d),
        price_e: defaultPrimaryVariant?.price_e ?? parsePrice(formData.price_e),
        // PAS de `stock` : champ en lecture seule, valeur pré-remplie depuis une
        // autre source (stock calculé des variantes) → l'écrire faussait products.stock.
        image_url: formData.image_url || null,
      }

      let { error } = await supabase
        .from('products')
        .update(productData)
        .eq('id', selectedProduct.id)

      if (error) {
        const msg = String((error as any)?.message || '')
        const code = String((error as any)?.code || '')
        const missingBarcode = code === '42703' || msg.includes('barcode')
        if (missingBarcode) {
          delete productData.barcode
          const retry = await supabase
            .from('products')
            .update(productData)
            .eq('id', selectedProduct.id)
          error = retry.error
        }
      }

      if (error) throw error

      {
        const { data: existingPrimary } = await supabase
          .from('product_primary_variants')
          .select('id')
          .eq('product_id', selectedProduct.id)

        const existingIds = (existingPrimary || []).map((v: any) => v.id)
        const currentIds = normalizedPrimary.filter(v => v.id).map(v => v.id)

        const toDelete = existingIds.filter((id: string) => !currentIds.includes(id))
        if (toDelete.length > 0) {
          const { error: deactErr } = await supabase
            .from('product_primary_variants')
            .update({ is_active: false, is_default: false })
            .in('id', toDelete)
          if (deactErr) throw deactErr
        }

        // Les variantes primaires vivent dans la TABLE product_primary_variants
        // (table à part en prod, PAS une vue de product_variants) : c'est cette
        // ligne que la caisse lit pour le prix affiché.
        for (const pv of normalizedPrimary.filter(v => v.id)) {
          const { data: pvRows, error: pvErr } = await supabase
            .from('product_primary_variants')
            .update({
              variant_name: pv.variant_name,
              barcode: cleanBarcode(pv.barcode),
              price_a: pv.price_a,
              price_b: pv.price_b,
              price_c: pv.price_c,
              price_d: pv.price_d,
              price_e: pv.price_e,
              is_active: pv.is_active,
              is_default: pv.is_default,
            })
            .eq('id', pv.id)
            .select('id')
          if (pvErr) throw pvErr
          if (!pvRows || pvRows.length === 0) {
            throw new Error(`variante ${pv.variant_name || pv.id}: 0 ligne mise à jour (RLS/permissions) — le prix n'a pas été enregistré`)
          }
        }

        const newPrimary = normalizedPrimary.filter(v => !v.id)
        if (newPrimary.length > 0) {
          await supabase
            .from('product_primary_variants')
            .insert(
              newPrimary.map(v => ({
                product_id: selectedProduct.id,
                variant_name: v.variant_name,
                barcode: cleanBarcode(v.barcode),
                price_a: v.price_a,
                price_b: v.price_b,
                price_c: v.price_c,
                price_d: v.price_d,
                price_e: v.price_e,
                is_active: v.is_active,
                is_default: v.is_default,
              }))
            )
        }
      }

      // Handle variants: delete removed, update existing, insert new
      // Note: stock/purchase_price are managed by purchases, so in that mode we avoid overwriting them.
      {
        const { data: existingVariants } = await supabase
          .from('product_variants')
          .select('id')
          .eq('product_id', selectedProduct.id)

        const existingIds = (existingVariants || []).map(v => v.id)
        const currentIds = variants.filter(v => v.id).map(v => v.id)

        // Delete variants that were removed
        const toDelete = existingIds.filter(id => !currentIds.includes(id))
        if (toDelete.length > 0) {
          await supabase
            .from('product_variants')
            .delete()
            .in('id', toDelete)
        }

        // Update existing variants
        // IMPORTANT: product_primary_variants est une VUE (sans filtre) de
        // product_variants → les lignes de `primaryVariants` ET `variants` sont
        // PHYSIQUEMENT LES MÊMES. La passe "variantes primaires" a déjà écrit prix /
        // nom / barcode / actif / défaut. Cette passe-ci ne doit écrire QUE les
        // champs de structure d'emballage (unité / contenu / lien / seuil), sinon
        // elle réécraserait les prix primaires avec l'état `variants` non modifié.
        for (const variant of variants.filter(v => v.id)) {
          const payload: any = {
            unit_type: variant.unit_type,
            quantity_contained: variant.quantity_contained,
            primary_variant_id: variant.primary_variant_id || null,
            alert_threshold: variant.alert_threshold,
          }

          if (!packagingManagedByPurchases) {
            payload.purchase_price = variant.purchase_price
            payload.stock = variant.stock
          }

          await supabase
            .from('product_variants')
            .update(payload)
            .eq('id', variant.id)
        }

        // Insert new variants
        const newVariants = variants.filter(v => !v.id)
        if (newVariants.length > 0) {
          const variantsToInsert = newVariants.map(v => {
            const payload: any = {
              product_id: selectedProduct.id,
              variant_name: v.variant_name,
              unit_type: v.unit_type,
              quantity_contained: v.quantity_contained,
              barcode: cleanBarcode(v.barcode),
              primary_variant_id: v.primary_variant_id || null,
              price_a: v.price_a,
              price_b: v.price_b,
              price_c: v.price_c,
              price_d: v.price_d,
              price_e: v.price_e,
              alert_threshold: v.alert_threshold,
              is_active: v.is_active,
              is_default: v.is_default,
            }
            if (!packagingManagedByPurchases) {
              payload.purchase_price = v.purchase_price || parsePrice(formData.cost_price)
              payload.stock = v.stock
            }
            return payload
          })

          const { error: insertError } = await supabase
            .from('product_variants')
            .insert(variantsToInsert)

          if (insertError) throw insertError
        }
      }

      // Synchroniser le prix d'achat du produit principal avec les variants
      const productCostPrice = parsePrice(formData.cost_price)
      if (!packagingManagedByPurchases) {
        if (productCostPrice > 0) {
          await supabase
            .from('product_variants')
            .update({ purchase_price: productCostPrice })
            .eq('product_id', selectedProduct.id)
        }
      }

      await loadProducts(true)
      setFormData({
        name_ar: '',
        sku: '',
        category_id: '',
        category_name: '',
        cost_price: '',
        price_a: '',
        price_b: '',
        price_c: '',
        price_d: '',
        price_e: '',
        quantity_in_stock: '0',
        image_url: '',
      })
      setVariants([])
      setPrimaryVariants([])
      setImagePreview('')
      setShowEditProductModal(false)
      alert('✅ تم تحديث المنتج بنجاح')
    } catch (error) {
      console.error('Error updating product:', error)
      alert(`❌ حدث خطأ: ${error instanceof Error ? error.message : 'Erreur inconnue'}`)
    } finally {
      setIsSavingProduct(false)
    }
  }

  const openEditModal = async (product: Product) => {
    setSelectedProduct(product)
    setFormData({
      name_ar: product.name_ar,
      sku: product.sku,
      category_id: product.category_id || '',
      category_name: '',
      cost_price: product.cost_price?.toString() || '',
      price_a: product.price_a.toString(),
      price_b: product.price_b.toString(),
      price_c: product.price_c.toString(),
      price_d: product.price_d.toString(),
      price_e: product.price_e.toString(),
      quantity_in_stock: product.stock.toString(),
      image_url: product.image_url || '',
    })
    setImagePreview(product.image_url || '')
    setShowEditProductModal(true)
    let normalizedPrimary: ProductPrimaryVariant[] = []

    try {
      const { data: primaryData, error: primaryError } = await supabase
        .from('product_primary_variants')
        .select('id, product_id, variant_name, barcode, price_a, price_b, price_c, price_d, price_e, is_active, is_default')
        .eq('product_id', product.id)
        .eq('is_active', true)
        .order('is_default', { ascending: false })

      if (!primaryError && primaryData) {
        normalizedPrimary = (primaryData as any[]).map(v => ({
          ...v,
          is_active: v.is_active !== false,
          is_default: Boolean(v.is_default),
        })) as ProductPrimaryVariant[]
      }
    } catch (err) {
      console.error('Error loading primary variants:', err)
    }
    
    // Load variants for this product
    let normalizedVariants: ProductVariant[] = []
    try {
      const { data: variantsData, error } = await supabase
        .from('product_variants')
        .select('*')
        .eq('product_id', product.id)
        .order('is_default', { ascending: false })
      
      if (!error && variantsData) {
        const filtered = variantsData.filter(v => {
          if (v.unit_type !== 'kilo') return true
          const qc = v.quantity_contained === null || v.quantity_contained === undefined ? null : Number(v.quantity_contained)
          if (!qc) return true
          return !(qc > 0 && qc < 1)
        })

        normalizedVariants = filtered.map(v => {
          if (v.unit_type === 'kilo' && v.quantity_contained && (!v.variant_name || v.variant_name === 'kilo')) {
            return {
              ...v,
              variant_name: `${v.quantity_contained}`
            }
          }
          return v
        })
      }
    } catch (err) {
      console.error('Error loading variants:', err)
    }

    if (normalizedPrimary.length === 0 && normalizedVariants.length > 0) {
      const defaultPrimary: ProductPrimaryVariant = {
        variant_name: 'افتراضي',
        barcode: cleanBarcode(product.sku),
        price_a: product.price_a ?? 0,
        price_b: product.price_b ?? 0,
        price_c: product.price_c ?? 0,
        price_d: product.price_d ?? 0,
        price_e: product.price_e ?? 0,
        is_active: true,
        is_default: true,
      }

      const { data: createdPrimary, error: createError } = await supabase
        .from('product_primary_variants')
        .insert([{ ...defaultPrimary, product_id: product.id }])
        .select()
        .single()

      if (!createError && createdPrimary) {
        normalizedPrimary = [{
          ...createdPrimary,
          is_active: createdPrimary.is_active !== false,
          is_default: Boolean(createdPrimary.is_default),
        } as ProductPrimaryVariant]

        const variantIdsToUpdate = normalizedVariants
          .filter(v => !v.primary_variant_id && v.id)
          .map(v => v.id as string)

        if (variantIdsToUpdate.length > 0) {
          await supabase
            .from('product_variants')
            .update({ primary_variant_id: createdPrimary.id })
            .in('id', variantIdsToUpdate)

          normalizedVariants = normalizedVariants.map(v =>
            v.primary_variant_id ? v : { ...v, primary_variant_id: createdPrimary.id }
          )
        }
      }
    }

    if (normalizedPrimary.length > 0 && !normalizedPrimary.some(v => v.is_default)) {
      const withDefault = [...normalizedPrimary]
      withDefault[0] = { ...withDefault[0], is_default: true }
      normalizedPrimary = withDefault
    }

    if (normalizedVariants.length > 0 && !normalizedVariants.some(v => v.is_default)) {
      const withDefault = [...normalizedVariants]
      withDefault[0] = { ...withDefault[0], is_default: true }
      normalizedVariants = withDefault
    }

    const defaultPrimaryVariant = normalizedPrimary.find(v => v.is_default) || normalizedPrimary[0]
    if (defaultPrimaryVariant) {
      setFormData(prev => ({
        ...prev,
        price_a: String(defaultPrimaryVariant.price_a ?? product.price_a ?? 0),
        price_b: String(defaultPrimaryVariant.price_b ?? product.price_b ?? 0),
        price_c: String(defaultPrimaryVariant.price_c ?? product.price_c ?? 0),
        price_d: String(defaultPrimaryVariant.price_d ?? product.price_d ?? 0),
        price_e: String(defaultPrimaryVariant.price_e ?? product.price_e ?? 0),
      }))
    }

    setPrimaryVariants(normalizedPrimary)
    setVariants(normalizedVariants)
  }

  const addVariant = () => {
    const newVariant: ProductVariant = {
      variant_name: '',
      unit_type: 'unit',
      quantity_contained: 1,
      barcode: '',
      purchase_price: 0,
      price_a: 0,
      price_b: 0,
      price_c: 0,
      price_d: 0,
      price_e: 0,
      stock: 0,
      alert_threshold: 10,
      is_active: true,
      is_default: variants.length === 0,
    }
    setVariants([...variants, newVariant])
  }

  const addPrimaryVariant = () => {
    const newVariant: ProductPrimaryVariant = {
      variant_name: '',
      barcode: '',
      price_a: parsePrice(formData.price_a),
      price_b: parsePrice(formData.price_b),
      price_c: parsePrice(formData.price_c),
      price_d: parsePrice(formData.price_d),
      price_e: parsePrice(formData.price_e),
      is_active: true,
      is_default: primaryVariants.length === 0,
    }
    setPrimaryVariants([...primaryVariants, newVariant])
  }

  const updatePrimaryVariant = (index: number, field: keyof ProductPrimaryVariant, value: any) => {
    const updated = [...primaryVariants]
    updated[index] = { ...updated[index], [field]: value }
    if (field === 'is_default' && value === true) {
      updated.forEach((v, i) => {
        if (i !== index) v.is_default = false
      })
    }
    setPrimaryVariants(updated)
  }

  const removePrimaryVariant = (index: number) => {
    const updated = primaryVariants.filter((_, i) => i !== index)
    if (primaryVariants[index]?.is_default && updated.length > 0) {
      updated[0] = { ...updated[0], is_default: true }
    }
    setPrimaryVariants(updated)
  }

  const updateVariant = (index: number, field: keyof ProductVariant, value: any) => {
    const updated = [...variants]
    updated[index] = { ...updated[index], [field]: value }
    
    // If setting as default, unset others
    if (field === 'is_default' && value === true) {
      updated.forEach((v, i) => {
        if (i !== index) v.is_default = false
      })
    }
    
    setVariants(updated)
  }

  const removeVariant = (index: number) => {
    const updated = variants.filter((_, i) => i !== index)
    // If removed variant was default, set first one as default
    if (variants[index].is_default && updated.length > 0) {
      updated[0].is_default = true
    }
    setVariants(updated)
  }

  const unitTypes = [
    { value: 'unit', label: 'وحدة' },
    { value: 'kilo', label: 'كيلو' },
    { value: 'kg', label: 'كيلو' },
    { value: 'litre', label: 'لتر' },
    { value: 'carton', label: 'كرتون' },
    { value: 'pack', label: 'باك' },
    { value: 'palette', label: 'بالط' },
    { value: 'sac', label: 'كيس' },
  ]

  const lowStockCount = products.filter(p => p.stock < 10).length
  const outOfStockCount = products.filter(p => p.stock === 0).length

  const parsePrice = (value: string) => {
    const n = Number(value)
    return Number.isFinite(n) ? n : 0
  }

  // Code-barres optionnel : on renvoie null si vide pour ne pas violer la
  // contrainte UNIQUE (plusieurs '' entreraient en collision).
  const cleanBarcode = (value: any): string | null => {
    const s = String(value ?? '').trim()
    return s === '' ? null : s
  }

  const parseQuantity = (value: string) => {
    const n = Number.parseInt(value, 10)
    return Number.isFinite(n) ? n : 0
  }

  const handleAddProduct = async (e: React.FormEvent) => {
    e.preventDefault()
    if (isSavingProduct) return
    setIsSavingProduct(true)
    try {
      const packagingManagedByPurchases = true
      // Prevent duplicate SKU
      const skuToCheck = String(formData.sku || '').trim()
      if (skuToCheck) {
        const { data: existingSku } = await supabase
          .from('products')
          .select('id, is_active')
          .eq('sku', skuToCheck)
          .maybeSingle()

        if (existingSku) {
          // If archived, offer to reactivate it with new data
          if ((existingSku as any).is_active === false) {
            const reactivate = confirm('يوجد منتج مؤرشف بنفس الكود. هل تريد إعادة تفعيله وتحديثه بالبيانات الجديدة؟')
            if (reactivate) {
              const updateData: any = {
                name_ar: formData.name_ar,
                category_id: formData.category_id || null,
                cost_price: parsePrice(formData.cost_price),
                price_a: parsePrice(formData.price_a),
                price_b: parsePrice(formData.price_b),
                price_c: parsePrice(formData.price_c),
                price_d: parsePrice(formData.price_d),
                price_e: parsePrice(formData.price_e),
                stock: parseQuantity(formData.quantity_in_stock),
                image_url: formData.image_url || null,
                is_active: true,
              }
              const { error: updErr } = await supabase
                .from('products')
                .update(updateData)
                .eq('id', (existingSku as any).id)
              if (updErr) throw updErr
              // Reactivate related variants
              await supabase
                .from('product_primary_variants')
                .update({ is_active: true })
                .eq('product_id', (existingSku as any).id)
              alert('✅ تم إعادة تفعيل المنتج بنجاح')
              setShowAddModal(false)
              setBarcodeInput('')
              setBarcodeLookupError(null)
              setBarcodeLookupResult(null)
              await loadProducts(true)
              return
            } else {
              return
            }
          }
          alert('❌ هذا الكود موجود مسبقًا، يرجى اختيار كود/باركود آخر')
          return
        }
      }

      const productData: any = {
        name_ar: formData.name_ar,
        sku: formData.sku,
        category_id: formData.category_id || null,
        cost_price: parsePrice(formData.cost_price),
        price_a: parsePrice(formData.price_a),
        price_b: parsePrice(formData.price_b),
        price_c: parsePrice(formData.price_c),
        price_d: parsePrice(formData.price_d),
        price_e: parsePrice(formData.price_e),
        stock: parseQuantity(formData.quantity_in_stock),
        image_url: formData.image_url || null,
        is_active: true,
      }

      let { data: productResult, error } = await supabase
        .from('products')
        .insert([productData])
        .select()
        .single()

      if (error) {
        const msg = String((error as any)?.message || '')
        const code = String((error as any)?.code || '')
        const missingBarcode = code === '42703' || msg.includes('barcode')
        if (missingBarcode) {
          delete productData.barcode
          const retry = await supabase
            .from('products')
            .insert([productData])
            .select()
            .single()
          productResult = retry.data
          error = retry.error
        }
      }

      if (error) throw error

      setProducts(prev => [productResult as Product, ...prev])

      const activePrimary = primaryVariants.filter(v => v.is_active !== false)
      const normalizedPrimary = activePrimary.length > 0
        ? (() => {
            const hasDefault = activePrimary.some(v => v.is_default)
            if (hasDefault) return activePrimary
            const copy = [...activePrimary]
            copy[0] = { ...copy[0], is_default: true }
            return copy
          })()
        : [{
            variant_name: 'افتراضي',
            barcode: cleanBarcode(formData.sku),
            price_a: parsePrice(formData.price_a),
            price_b: parsePrice(formData.price_b),
            price_c: parsePrice(formData.price_c),
            price_d: parsePrice(formData.price_d),
            price_e: parsePrice(formData.price_e),
            is_active: true,
            is_default: true,
          } as ProductPrimaryVariant]

      if (productResult?.id && normalizedPrimary.length > 0) {
        await supabase
          .from('product_primary_variants')
          .insert(
            normalizedPrimary.map(v => ({
              product_id: productResult.id,
              variant_name: v.variant_name,
              barcode: cleanBarcode(v.barcode),
              price_a: v.price_a,
              price_b: v.price_b,
              price_c: v.price_c,
              price_d: v.price_d,
              price_e: v.price_e,
              is_active: v.is_active,
              is_default: v.is_default,
            }))
          )
      }
      
      // Save variants if any
      if (!packagingManagedByPurchases) {
        if (variants.length > 0 && productResult) {
          const variantsToInsert = variants.map(v => ({
            product_id: productResult.id,
            variant_name: v.variant_name,
            unit_type: v.unit_type,
            quantity_contained: v.quantity_contained,
            barcode: cleanBarcode(v.barcode),
            purchase_price: v.purchase_price,
            price_a: v.price_a,
            price_b: v.price_b,
            price_c: v.price_c,
            price_d: v.price_d,
            price_e: v.price_e,
            stock: v.stock,
            alert_threshold: v.alert_threshold,
            is_active: v.is_active,
            is_default: v.is_default,
          }))
          
          const { error: variantsError } = await supabase
            .from('product_variants')
            .insert(variantsToInsert)
          
          if (variantsError) {
            console.error('Error saving variants:', variantsError)
          }
        }
      }

      // Reset form
      setFormData({
        name_ar: '',
        sku: '',
        category_id: '',
        category_name: '',
        cost_price: '',
        price_a: '',
        price_b: '',
        price_c: '',
        price_d: '',
        price_e: '',
        quantity_in_stock: '0',
        image_url: '',
      })
      setVariants([])
      setPrimaryVariants([])
      setImagePreview('')
      setShowAddModal(false)
      setBarcodeInput('')
      setBarcodeLookupError(null)
      setBarcodeLookupResult(null)
      
      alert('✅ تم إضافة المنتج بنجاح')
      await loadProducts(true)
    } catch (error) {
      console.error('Error adding product:', error)
      alert(`❌ حدث خطأ: ${error instanceof Error ? error.message : 'Erreur inconnue'}`)
    } finally {
      setIsSavingProduct(false)
    }
  }

  // Édition des prix directement dans le tableau.
  // - L'écran se met à jour à chaque frappe, mais l'écriture en base est
  //   temporisée (600 ms après la dernière frappe) : sinon taper « 17.5 »
  //   envoyait 4 requêtes (1, 17, 17., 17.5) qui pouvaient arriver dans le
  //   désordre et laisser « 17 » en base.
  // - Le prix est propagé à la variante (lue par la caisse) : avant, seul
  //   products.price_* changeait et la caisse affichait toujours l'ancien prix.
  const priceSaveTimersRef = useRef<Record<string, ReturnType<typeof setTimeout>>>({})
  const handlePriceUpdate = (productId: string, priceField: 'price_a' | 'price_b' | 'price_c' | 'price_d' | 'price_e', value: string) => {
    const numValue = parseFloat(value)
    if (isNaN(numValue) || numValue < 0) return

    setProducts(prev => prev.map(p =>
      p.id === productId ? { ...p, [priceField]: numValue } : p
    ))

    const key = `${productId}:${priceField}`
    if (priceSaveTimersRef.current[key]) clearTimeout(priceSaveTimersRef.current[key])
    priceSaveTimersRef.current[key] = setTimeout(async () => {
      delete priceSaveTimersRef.current[key]
      try {
        const { error } = await supabase
          .from('products')
          .update({ [priceField]: numValue })
          .eq('id', productId)

        if (error) {
          console.error('Error updating price:', error)
          alert(`❌ خطأ في تحديث السعر: ${error.message}`)
          return
        }

        await propagatePriceToVariants(productId, priceField, numValue)

        // La caisse garde les produits en cache (sessionStorage) : l'invalider
        try {
          Object.keys(sessionStorage).forEach(k => {
            if (k.includes('pos_products_cache')) sessionStorage.removeItem(k)
          })
        } catch {}
      } catch (error) {
        console.error('Error updating price:', error)
        alert(`❌ خطأ في تحديث السعر: ${error instanceof Error ? error.message : 'Erreur inconnue'}`)
      }
    }, 600)
  }

  const handlePriceKeyDown = (e: React.KeyboardEvent<HTMLInputElement>, productId: string, currentField: 'price_a' | 'price_b' | 'price_c' | 'price_d' | 'price_e') => {
    if (e.key === 'Enter') {
      e.preventDefault()
      
      // Define field order
      const fieldOrder: ('price_a' | 'price_b' | 'price_c' | 'price_d' | 'price_e')[] = ['price_a', 'price_b', 'price_c', 'price_d', 'price_e']
      const currentIndex = fieldOrder.indexOf(currentField)
      
      // Find current product index in filtered/paginated list
      const currentProductIndex = paginatedProducts.findIndex(p => p.id === productId)
      
      let nextField: 'price_a' | 'price_b' | 'price_c' | 'price_d' | 'price_e' | null = null
      let nextProductId: string | null = null
      
      if (currentIndex < fieldOrder.length - 1) {
        // Move to next price field in same product
        nextField = fieldOrder[currentIndex + 1]
        nextProductId = productId
      } else if (currentProductIndex < paginatedProducts.length - 1) {
        // Move to first price field of next product
        nextField = fieldOrder[0]
        nextProductId = paginatedProducts[currentProductIndex + 1].id
      }
      
      if (nextField && nextProductId) {
        // Focus next input
        setTimeout(() => {
          const nextInput = document.querySelector(`input[data-product-id="${nextProductId}"][data-field="${nextField}"]`) as HTMLInputElement
          if (nextInput) {
            nextInput.focus()
            nextInput.select()
          }
        }, 10)
      }
    }
  }

  const handleImportExcel = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    if (!file) return

    try {
      const data = await file.arrayBuffer()
      const workbook = XLSX.read(data, { type: 'array' })
      const sheetName = workbook.SheetNames[0]
      const sheet = workbook.Sheets[sheetName]
      const jsonData = XLSX.utils.sheet_to_json(sheet, { header: 1 }) as any[][]

      // Structure: A=الاسم, B=الفئة, C=السعر, D=الباركود, E=رابط الصورة
      // Skip header row
      const rows = jsonData.slice(1).filter(row => row.length > 0)

      // Fetch ALL existing barcodes from DB (paginated)
      const existingBarcodes = new Set<string>()
      let bFrom = 0
      const bPageSize = 1000
      while (true) {
        const { data: page } = await supabase
          .from('products')
          .select('sku')
          .eq('is_active', true)
          .range(bFrom, bFrom + bPageSize - 1)
        if (!page || page.length === 0) break
        page.forEach(p => {
          const sku = String(p.sku || '').trim()
          if (sku) existingBarcodes.add(sku)
        })
        if (page.length < bPageSize) break
        bFrom += bPageSize
      }

      let createdCategories: { [key: string]: string } = {}
      let added = 0
      let duplicates = 0
      let noBarcode = 0
      let noName = 0
      let errors = 0
      const total = rows.length

      setImportProgress({ current: 0, total, added: 0, duplicates: 0, noBarcode: 0, noName: 0, errors: 0 })

      // Process in batches of 50 for performance
      const BATCH_SIZE = 50
      for (let i = 0; i < rows.length; i += BATCH_SIZE) {
        const batch = rows.slice(i, i + BATCH_SIZE)
        const toInsert: any[] = []

        for (const row of batch) {
          const name = row[0]?.toString().trim() || ''
          const family = row[1]?.toString().trim() || ''
          const price = parseFloat(row[2]?.toString().replace(/[^\d.]/g, '')) || 0
          const barcode = row[3]?.toString().trim() || ''
          const imageUrl = row[4]?.toString().trim() || ''

          if (!barcode) { noBarcode++; continue }
          if (existingBarcodes.has(barcode)) { duplicates++; continue }
          if (!name) { noName++; continue }

          // Créer ou récupérer la catégorie
          let categoryId: string | null = null
          if (family) {
            categoryId = createdCategories[family] || null
            if (!categoryId) {
              try {
                const { data: existingCategory } = await supabase
                  .from('product_categories')
                  .select('id')
                  .eq('name_ar', family)
                  .maybeSingle()

                if (existingCategory) {
                  categoryId = existingCategory.id
                } else {
                  const { data: newCategory } = await supabase
                    .from('product_categories')
                    .insert({ name_ar: family })
                    .select()
                    .single()
                  categoryId = newCategory?.id || null
                }
                if (categoryId) createdCategories[family] = categoryId
              } catch { /* ignore category errors */ }
            }
          }

          const productData: any = {
            name_ar: name,
            sku: barcode,
            price_a: price,
            price_b: 0,
            price_c: 0,
            price_d: 0,
            price_e: 0,
            stock: 0,
            category_id: categoryId,
          }
          if (imageUrl) productData.image_url = imageUrl

          toInsert.push(productData)
          existingBarcodes.add(barcode)
        }

        // Batch insert
        if (toInsert.length > 0) {
          try {
            const { error: insertError } = await supabase.from('products').insert(toInsert)
            if (insertError) {
              // Fallback: insert one by one
              for (const item of toInsert) {
                try {
                  await supabase.from('products').insert(item)
                  added++
                } catch { errors++ }
              }
            } else {
              added += toInsert.length
            }
          } catch {
            errors += toInsert.length
          }
        }

        const current = Math.min(i + BATCH_SIZE, total)
        setImportProgress({ current, total, added, duplicates, noBarcode, noName, errors })
      }

      setImportProgress(null)
      await loadProducts(true)
      await loadCategories()

      let msg = `📊 ملخص الاستيراد:\n`
      msg += `━━━━━━━━━━━━━━━━━━\n`
      msg += `📄 إجمالي الصفوف: ${total}\n`
      msg += `✅ تم إضافة: ${added} منتج\n`
      msg += `🔁 باركود مكرر (مرفوض): ${duplicates}\n`
      msg += `⛔ بدون باركود (مرفوض): ${noBarcode}\n`
      msg += `⛔ بدون اسم (مرفوض): ${noName}\n`
      if (errors > 0) msg += `❌ أخطاء: ${errors}\n`
      alert(msg)
    } catch (error) {
      console.error('Error importing Excel:', error)
      setImportProgress(null)
      alert('❌ حدث خطأ أثناء استيراد الملف')
    }
  }

  return (
    <div className="h-screen flex flex-col overflow-hidden" dir="rtl">
      {/* Import Progress Bar */}
      {importProgress && (
        <div className="fixed inset-0 bg-black bg-opacity-60 flex items-center justify-center z-50">
          <div className="bg-white rounded-xl p-6 w-full max-w-md shadow-2xl" dir="rtl">
            <h3 className="text-lg font-bold text-gray-800 mb-4 text-center">جاري استيراد المنتجات...</h3>
            <div className="w-full bg-gray-200 rounded-full h-5 mb-3 overflow-hidden">
              <div
                className="bg-purple-600 h-5 rounded-full transition-all duration-300 flex items-center justify-center text-white text-xs font-bold"
                style={{ width: `${importProgress.total > 0 ? Math.round((importProgress.current / importProgress.total) * 100) : 0}%` }}
              >
                {importProgress.total > 0 ? Math.round((importProgress.current / importProgress.total) * 100) : 0}%
              </div>
            </div>
            <p className="text-sm text-gray-600 text-center mb-4">
              {importProgress.current} / {importProgress.total} صف
            </p>
            <div className="grid grid-cols-2 gap-2 text-sm">
              <div className="bg-green-50 rounded-lg p-2 text-center">
                <span className="font-bold text-green-700">✅ {importProgress.added}</span>
                <p className="text-green-600 text-xs">تم إضافته</p>
              </div>
              <div className="bg-yellow-50 rounded-lg p-2 text-center">
                <span className="font-bold text-yellow-700">🔁 {importProgress.duplicates}</span>
                <p className="text-yellow-600 text-xs">باركود مكرر</p>
              </div>
              <div className="bg-red-50 rounded-lg p-2 text-center">
                <span className="font-bold text-red-700">⛔ {importProgress.noBarcode}</span>
                <p className="text-red-600 text-xs">بدون باركود</p>
              </div>
              <div className="bg-orange-50 rounded-lg p-2 text-center">
                <span className="font-bold text-orange-700">⛔ {importProgress.noName}</span>
                <p className="text-orange-600 text-xs">بدون اسم</p>
              </div>
            </div>
            {importProgress.errors > 0 && (
              <div className="mt-2 bg-red-50 rounded-lg p-2 text-center">
                <span className="font-bold text-red-700">❌ {importProgress.errors} أخطاء</span>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Statistiques rapides */}
      <div className="flex-none grid grid-cols-2 md:grid-cols-4 gap-1.5 px-4 py-1.5 bg-gray-50 border-b">
        <button
          type="button"
          onClick={() => { setStockFilter('all'); setCurrentPage(1) }}
          className={`bg-gradient-to-br from-purple-500 to-purple-600 text-white rounded-lg px-2 py-1.5 shadow-sm text-right transition-all hover:brightness-110 ${stockFilter === 'all' ? 'ring-2 ring-offset-1 ring-purple-700 scale-[1.02]' : ''}`}
        >
          <div className="flex items-center justify-between">
            <div>
              <p className="text-purple-100 text-xs">إجمالي المنتجات</p>
              <p className="text-base font-bold leading-tight">{products.length}</p>
            </div>
            <Package size={14} className="text-purple-200" />
          </div>
        </button>

        <button
          type="button"
          onClick={() => { setStockFilter(stockFilter === 'out' ? 'all' : 'out'); setCurrentPage(1) }}
          className={`bg-gradient-to-br from-red-500 to-red-600 text-white rounded-lg px-2 py-1.5 shadow-sm text-right transition-all hover:brightness-110 ${stockFilter === 'out' ? 'ring-2 ring-offset-1 ring-red-700 scale-[1.02]' : ''}`}
        >
          <div className="flex items-center justify-between">
            <div>
              <p className="text-red-100 text-xs">نفذ المخزون</p>
              <p className="text-base font-bold leading-tight">{outOfStockCount}</p>
            </div>
            <AlertCircle size={14} className="text-red-200" />
          </div>
        </button>

        <button
          type="button"
          onClick={() => { setStockFilter(stockFilter === 'low' ? 'all' : 'low'); setCurrentPage(1) }}
          className={`bg-gradient-to-br from-orange-500 to-orange-600 text-white rounded-lg px-2 py-1.5 shadow-sm text-right transition-all hover:brightness-110 ${stockFilter === 'low' ? 'ring-2 ring-offset-1 ring-orange-700 scale-[1.02]' : ''}`}
        >
          <div className="flex items-center justify-between">
            <div>
              <p className="text-orange-100 text-xs">منخفض المخزون</p>
              <p className="text-base font-bold leading-tight">{lowStockCount}</p>
            </div>
            <TrendingUp size={14} className="text-orange-200" />
          </div>
        </button>

        <button
          type="button"
          onClick={() => { setStockFilter(stockFilter === 'available' ? 'all' : 'available'); setCurrentPage(1) }}
          className={`bg-gradient-to-br from-green-500 to-green-600 text-white rounded-lg px-2 py-1.5 shadow-sm text-right transition-all hover:brightness-110 ${stockFilter === 'available' ? 'ring-2 ring-offset-1 ring-green-700 scale-[1.02]' : ''}`}
        >
          <div className="flex items-center justify-between">
            <div>
              <p className="text-green-100 text-xs">متوفر</p>
              <p className="text-base font-bold leading-tight">{products.length - lowStockCount}</p>
            </div>
            <Package size={14} className="text-green-200" />
          </div>
        </button>
      </div>

      {/* Barre compacte : actions + catégories + recherche */}
      <div className="flex-none bg-gray-50 border-b px-4 py-1">
        <div className="flex items-center gap-2 flex-wrap">
          {/* Actions */}
          <div className="flex items-center gap-1">
            <label className="bg-green-600 hover:bg-green-700 text-white px-2 py-1 rounded font-bold text-xs transition-all duration-200 flex items-center gap-1 cursor-pointer">
              <Upload size={12} />
              استيراد Excel
              <input
                type="file"
                accept=".xlsx,.xls"
                onChange={handleImportExcel}
                className="hidden"
              />
            </label>
            <button
              onClick={openAddModal}
              className="bg-purple-600 hover:bg-purple-700 text-white px-2 py-1 rounded font-bold text-xs transition-all duration-200 flex items-center gap-1"
            >
              <Plus size={12} />
              منتج جديد
            </button>
          </div>

          <button
            onClick={() => { setShowInactive(v => !v); productsMemoryCache = null; sessionStorage.removeItem('ba9alino_products_v3') }}
            className={`px-2 py-1 rounded font-bold text-xs transition-all duration-200 flex items-center gap-1 border ${
              showInactive
                ? 'bg-gray-700 text-white border-gray-700'
                : 'bg-white text-gray-600 border-gray-300 hover:bg-gray-100'
            }`}
          >
            {showInactive ? '● إخفاء غير النشطة' : '○ عرض غير النشطة'}
          </button>

          {/* Séparateur */}
          <div className="w-px h-4 bg-gray-300"></div>

          {/* Catégories */}
          <div className="flex items-center gap-1">
            <span className="text-xs font-bold text-gray-700 whitespace-nowrap">العائلات:</span>
            <select
              value={selectedCategory ?? '__all__'}
              onChange={(e) => {
                const value = e.target.value
                setSelectedCategory(value === '__all__' ? null : value)
              }}
              className="text-xs border border-gray-300 rounded px-1.5 py-0.5 min-w-[140px] bg-white focus:border-purple-500 focus:outline-none"
            >
              <option value="__all__">جميع ({products.length})</option>
              <option value="no-family">بدون ({products.filter(p => !p.category_id).length})</option>
              {categories.map((category) => {
                const productCount = products.filter(p => p.category_id === category.id).length
                return (
                  <option key={category.id} value={category.id}>
                    {category.name_ar} ({productCount})
                  </option>
                )
              })}
            </select>
            {selectedCategory && selectedCategory !== 'no-family' && (
              <button
                onClick={() => setSelectedCategory(null)}
                className="text-xs text-blue-600 hover:text-blue-800 whitespace-nowrap"
              >
                إلغاء التصفية
              </button>
            )}
          </div>

          {/* Séparateur */}
          <div className="w-px h-4 bg-gray-300"></div>

          {/* Recherche */}
          <div className="flex-1 min-w-[200px]">
            <div className="relative">
              <Search className="absolute right-2 top-1 text-gray-400" size={12} />
              <input
                type="text"
                placeholder="ابحث عن منتج..."
                className="w-full pr-6 pl-2 py-1 border border-gray-200 rounded focus:border-purple-500 focus:outline-none text-xs"
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
              />
            </div>
          </div>

          {/* Bouton refresh */}
          <button
            onClick={() => {
              console.log('Manual refresh triggered')
              loadProducts(true)
            }}
            className="bg-blue-600 text-white px-2 py-1 rounded hover:bg-blue-700 transition-colors flex items-center gap-1 text-xs"
            title="تحديث البيانات"
          >
            <Package size={12} />
            تحديث
          </button>
        </div>
      </div>

      {/* Tableau des produits - scrollable area */}
      <div className="flex-1 overflow-hidden bg-white">
        {loading ? (
          <div className="text-center py-12 text-gray-500">
            جاري التحميل...
          </div>
        ) : filteredProducts.length === 0 ? (
          <div className="text-center py-12 text-gray-500">
            لا توجد منتجات
          </div>
        ) : (
          <div className="h-full flex flex-col">
            {selectedProductIds.size > 0 && (
              <div className="flex-none p-2 border-b bg-purple-50">
                <div className="flex flex-col md:flex-row md:items-center gap-2">
                  <div className="font-bold text-gray-800 text-sm">{selectedProductIds.size} منتجات محددة</div>
                  <div className="flex flex-wrap items-center gap-1">
                    <button
                      onClick={allFilteredSelected ? clearSelection : selectAllFiltered}
                      className="bg-white border border-gray-200 px-2 py-1 rounded text-xs font-bold hover:bg-gray-50"
                      disabled={bulkLoading}
                    >
                      {allFilteredSelected ? 'إلغاء التحديد' : 'تحديد الكل'}
                    </button>

                    {selectedProductIds.size === 1 && (
                      <button
                        onClick={() => {
                          const selectedId = Array.from(selectedProductIds)[0]
                          const product = products.find((p) => p.id === selectedId)
                          if (product) openEditModal(product)
                        }}
                        className="bg-purple-600 text-white px-2 py-1 rounded text-xs font-bold hover:bg-purple-700"
                      >
                        تعديل
                      </button>
                    )}

                    <select
                      value={bulkTargetCategoryId}
                      onChange={(e) => setBulkTargetCategoryId(e.target.value)}
                      className="border border-gray-300 rounded px-2 py-1 text-xs"
                      disabled={bulkLoading}
                    >
                      <option value="">اختر عائلة...</option>
                      <option value="no-family">بدون عائلة</option>
                      {categories.map((c) => (
                        <option key={c.id} value={c.id}>{c.name_ar}</option>
                      ))}
                    </select>

                    <button
                      onClick={handleBulkMoveToFamily}
                      disabled={bulkLoading}
                      className="bg-blue-600 text-white px-2 py-1 rounded text-xs font-bold hover:bg-blue-700 disabled:opacity-50"
                    >
                      نقل
                    </button>

                    <button
                      onClick={handleBulkArchive}
                      disabled={bulkLoading}
                      className="bg-red-600 text-white px-2 py-1 rounded text-xs font-bold hover:bg-red-700 disabled:opacity-50"
                    >
                      حذف
                    </button>
                  </div>
                </div>
              </div>
            )}
            <div className="flex-1 overflow-auto">
            <table className="w-full border border-gray-200 border-collapse">
              <thead className="bg-gray-100 text-black sticky top-0 z-10">
                <tr>
                  <th className="px-2 py-1 text-right font-bold text-xs border border-gray-200">
                    <input
                      type="checkbox"
                      checked={allFilteredSelected}
                      onChange={(e) => e.target.checked ? selectAllFiltered() : clearSelection()}
                      className="h-3 w-3"
                    />
                  </th>
                  <th className="px-2 py-1 text-right font-bold text-xs border border-gray-200">صورة</th>
                  <th className="px-2 py-1 text-right font-bold text-xs border border-gray-200">اسم</th>
                  <th className="px-2 py-1 text-right font-bold text-xs border border-gray-200">باركود</th>
                  <th className="px-2 py-1 text-right font-bold text-xs border border-gray-200">سعر زبون خاص</th>
                  <th className="px-2 py-1 text-right font-bold text-xs border border-gray-200">سعر الجملة</th>
                  <th className="px-2 py-1 text-right font-bold text-xs border border-gray-200">سعر نصف الجملة</th>
                  <th className="px-2 py-1 text-right font-bold text-xs border border-gray-200">سعر مول الحانوت</th>
                  <th className="px-2 py-1 text-right font-bold text-xs border border-gray-200">سعر التقسيط</th>
                  <th className="px-2 py-1 text-right font-bold text-xs border border-gray-200">مخزون</th>
                  <th className="px-2 py-1 text-right font-bold text-xs border border-gray-200">حالة</th>
                  <th className="px-2 py-1 text-right font-bold text-xs border border-gray-200">إجراءات</th>
                </tr>
              </thead>
              <tbody>
                {paginatedProducts.map((product) => {
                  const stockStatus = getStockStatus(product.stock)
                  const totalValue = product.price_a * product.stock
                  
                  return (
                    <tr
                      key={product.id}
                      className="border-b hover:bg-purple-50 transition-colors"
                    >
                      <td className="p-2">
                        <input
                          type="checkbox"
                          checked={selectedProductIds.has(product.id)}
                          onChange={(e) => toggleProductSelection(product.id, e.target.checked)}
                          className="h-4 w-4"
                        />
                      </td>
                      <td className="p-2">
                        <div className="w-12 h-12 bg-gray-100 rounded flex items-center justify-center overflow-hidden">
                          {product.image_url ? (
                            <img 
                              src={product.image_url} 
                              alt={product.name_ar}
                              className="w-full h-full object-cover rounded"
                              onError={(e) => { (e.target as HTMLImageElement).style.display='none' }}
                            />
                          ) : (
                            <Package size={18} className="text-gray-400" />
                          )}
                        </div>
                      </td>
                      <td className="p-2 max-w-[200px]">
                        <div className="font-medium text-gray-900 text-sm truncate" title={product.name_ar}>{product.name_ar}</div>
                      </td>
                      <td className="p-2 text-gray-600 text-xs">{product.sku}</td>
                      <td className="p-2">
                        <input
                          type="number"
                          step="0.01"
                          min="0"
                          value={product.price_a || ''}
                          onChange={(e) => handlePriceUpdate(product.id, 'price_a', e.target.value)}
                          onKeyDown={(e) => handlePriceKeyDown(e, product.id, 'price_a')}
                          data-product-id={product.id}
                          data-field="price_a"
                          className="w-16 px-1 py-0.5 text-xs border border-gray-300 rounded focus:border-purple-500 focus:outline-none text-right"
                          placeholder="0.00"
                        />
                      </td>
                      <td className="p-2">
                        <input
                          type="number"
                          step="0.01"
                          min="0"
                          value={product.price_b || ''}
                          onChange={(e) => handlePriceUpdate(product.id, 'price_b', e.target.value)}
                          onKeyDown={(e) => handlePriceKeyDown(e, product.id, 'price_b')}
                          data-product-id={product.id}
                          data-field="price_b"
                          className="w-16 px-1 py-0.5 text-xs border border-gray-300 rounded focus:border-purple-500 focus:outline-none text-right"
                          placeholder="0.00"
                        />
                      </td>
                      <td className="p-2">
                        <input
                          type="number"
                          step="0.01"
                          min="0"
                          value={product.price_c || ''}
                          onChange={(e) => handlePriceUpdate(product.id, 'price_c', e.target.value)}
                          onKeyDown={(e) => handlePriceKeyDown(e, product.id, 'price_c')}
                          data-product-id={product.id}
                          data-field="price_c"
                          className="w-16 px-1 py-0.5 text-xs border border-gray-300 rounded focus:border-purple-500 focus:outline-none text-right"
                          placeholder="0.00"
                        />
                      </td>
                      <td className="p-2">
                        <input
                          type="number"
                          step="0.01"
                          min="0"
                          value={product.price_d || ''}
                          onChange={(e) => handlePriceUpdate(product.id, 'price_d', e.target.value)}
                          onKeyDown={(e) => handlePriceKeyDown(e, product.id, 'price_d')}
                          data-product-id={product.id}
                          data-field="price_d"
                          className="w-16 px-1 py-0.5 text-xs border border-gray-300 rounded focus:border-purple-500 focus:outline-none text-right"
                          placeholder="0.00"
                        />
                      </td>
                      <td className="p-2">
                        <input
                          type="number"
                          step="0.01"
                          min="0"
                          value={product.price_e || ''}
                          onChange={(e) => handlePriceUpdate(product.id, 'price_e', e.target.value)}
                          onKeyDown={(e) => handlePriceKeyDown(e, product.id, 'price_e')}
                          data-product-id={product.id}
                          data-field="price_e"
                          className="w-16 px-1 py-0.5 text-xs border border-gray-300 rounded focus:border-purple-500 focus:outline-none text-right"
                          placeholder="0.00"
                        />
                      </td>
                      <td className="p-2">
                        <div className={`font-semibold text-sm ${product.stock > 10 ? 'text-green-600' : product.stock > 0 ? 'text-orange-500' : 'text-red-500'}`}>
                          {product.stock}
                        </div>
                      </td>
                      <td className="p-2">
                        <span className={`px-2 py-0.5 rounded-full font-bold text-xs ${stockStatus.color}`}>
                          {stockStatus.text}
                        </span>
                      </td>
                      <td className="p-2">
                        <div className="flex items-center gap-1">
                          <button
                            onClick={() => openEditModal(product)}
                            className="bg-purple-100 hover:bg-purple-200 text-purple-700 px-1.5 py-0.5 rounded text-xs font-bold transition-colors"
                          >
                            <Edit2 size={12} />
                          </button>
                          <button
                            onClick={() => handleArchiveOne(product)}
                            className="bg-red-100 hover:bg-red-200 text-red-700 px-1.5 py-0.5 rounded text-xs font-bold transition-colors"
                            disabled={bulkLoading}
                            title="حذف/أرشفة المنتج"
                          >
                            <Trash2 size={12} />
                          </button>
                        </div>
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
            </div>

            {/* Pagination */}
            {filteredProducts.length > PRODUCTS_PER_PAGE && (
              <div className="flex items-center justify-between px-4 py-3 bg-gray-50 border-t">
                <div className="text-sm text-gray-600">
                  عرض {((safePage - 1) * PRODUCTS_PER_PAGE) + 1} - {Math.min(safePage * PRODUCTS_PER_PAGE, filteredProducts.length)} من {filteredProducts.length} منتج
                </div>
                <div className="flex items-center gap-1">
                  <button
                    onClick={() => setCurrentPage(1)}
                    disabled={safePage <= 1}
                    className="px-2 py-1 rounded text-xs font-bold bg-gray-200 hover:bg-gray-300 disabled:opacity-40 disabled:cursor-not-allowed"
                  >
                    الأولى
                  </button>
                  <button
                    onClick={() => setCurrentPage(p => Math.max(1, p - 1))}
                    disabled={safePage <= 1}
                    className="p-1 rounded bg-gray-200 hover:bg-gray-300 disabled:opacity-40 disabled:cursor-not-allowed"
                  >
                    <ChevronRight size={16} />
                  </button>
                  {(() => {
                    const pages: number[] = []
                    const start = Math.max(1, safePage - 2)
                    const end = Math.min(totalPages, safePage + 2)
                    for (let i = start; i <= end; i++) pages.push(i)
                    return pages.map(p => (
                      <button
                        key={p}
                        onClick={() => setCurrentPage(p)}
                        className={`px-2.5 py-1 rounded text-xs font-bold transition-colors ${
                          p === safePage
                            ? 'bg-purple-600 text-white'
                            : 'bg-gray-200 hover:bg-gray-300 text-gray-700'
                        }`}
                      >
                        {p}
                      </button>
                    ))
                  })()}
                  <button
                    onClick={() => setCurrentPage(p => Math.min(totalPages, p + 1))}
                    disabled={safePage >= totalPages}
                    className="p-1 rounded bg-gray-200 hover:bg-gray-300 disabled:opacity-40 disabled:cursor-not-allowed"
                  >
                    <ChevronLeft size={16} />
                  </button>
                  <button
                    onClick={() => setCurrentPage(totalPages)}
                    disabled={safePage >= totalPages}
                    className="px-2 py-1 rounded text-xs font-bold bg-gray-200 hover:bg-gray-300 disabled:opacity-40 disabled:cursor-not-allowed"
                  >
                    الأخيرة
                  </button>
                </div>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Modal إضافة مخزون désactivée (mise à jour depuis المشتريات) */}

      {/* Modal Ajout Produit */}
      {showAddModal && (
        <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50" onClick={() => { setShowAddModal(false); setVariants([]); setPrimaryVariants([]); }}>
          <div className="bg-white rounded-xl p-6 w-full max-w-4xl max-h-[90vh] overflow-y-auto" onClick={(e) => e.stopPropagation()}>
            <h3 className="text-xl font-bold mb-6">إضافة منتج جديد</h3>

            <form onSubmit={handleAddProduct} className="space-y-4">
              <div className="sticky top-0 z-20 bg-white py-3 border-b border-gray-200 flex gap-3">
                <SubmitButton
                  type="submit"
                  loading={isSavingProduct}
                  className="flex-1 bg-purple-600 hover:bg-purple-700 text-white py-3 rounded-lg font-bold"
                >
                  حفظ المنتج
                </SubmitButton>
                <button
                  type="button"
                  onClick={() => { setShowAddModal(false); setVariants([]); setPrimaryVariants([]); }}
                  className="flex-1 bg-gray-200 hover:bg-gray-300 text-gray-800 py-3 rounded-lg font-bold"
                >
                  إلغاء
                </button>
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div>
                  <label className="block text-sm font-bold text-gray-700 mb-2">اسم المنتج</label>
                  <input
                    type="text"
                    value={formData.name_ar}
                    onChange={(e) => setFormData({ ...formData, name_ar: e.target.value })}
                    className="w-full px-4 py-2 border border-gray-300 rounded-lg"
                    required
                  />
                </div>
                <div>
                  <label className="block text-sm font-bold text-gray-700 mb-2">الباركود / الكود</label>
                  <div className="flex gap-2">
                    <input
                      ref={barcodeInputRef}
                      type="text"
                      value={formData.sku || ''}
                      onChange={(e) => {
                        setFormData({ ...formData, sku: e.target.value })
                        setBarcodeInput(e.target.value)
                        if (barcodeLookupError) setBarcodeLookupError(null)
                      }}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault()
                          handleBarcodeLookup(e.currentTarget.value)
                        }
                      }}
                      className="flex-1 px-4 py-2 border border-gray-300 rounded-lg"
                    />
                    <button
                      type="button"
                      onClick={() => setShowBarcodeScanner(true)}
                      className="bg-purple-600 hover:bg-purple-700 text-white px-3 py-2 rounded-lg flex items-center gap-1"
                      title="مسح الباركود بالكاميرا"
                    >
                      <Barcode size={18} />
                      <span className="hidden sm:inline text-sm">مسح</span>
                    </button>
                  </div>
                  {barcodeLookupError && (
                    <p className="mt-1 text-xs font-semibold text-red-600">{barcodeLookupError}</p>
                  )}
                </div>
                <div>
                  <label className="block text-sm font-bold text-gray-700 mb-2">العائلة</label>
                  <select
                    value={formData.category_id}
                    onChange={(e) => setFormData({ ...formData, category_id: e.target.value })}
                    className="w-full px-4 py-2 border border-gray-300 rounded-lg"
                  >
                    <option value="">بدون عائلة</option>
                    {categories.map((c) => (
                      <option key={c.id} value={c.id}>{c.name_ar}</option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-sm font-bold text-gray-700 mb-2">صورة المنتج</label>
                  <div className="flex items-center gap-2">
                    <input
                      type="file"
                      accept="image/*"
                      capture="environment"
                      onChange={handleImageUpload}
                      className="flex-1"
                    />
                    {imagePreview && <img src={imagePreview} alt="preview" className="w-12 h-12 object-contain rounded border" />}
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-3">
                {(['price_a','price_b','price_c','price_d','price_e'] as const).map((field, idx) => (
                  <div key={field}>
                    <label className="block text-xs font-bold text-gray-600 mb-1">سعر {getCategoryLabelArabic(String.fromCharCode(65 + idx) as any)}</label>
                    <input
                      type="number"
                      min="0"
                      step="0.01"
                      value={(formData as any)[field] ?? ''}
                      onChange={(e) => setFormData({ ...formData, [field]: e.target.value })}
                      className="w-full p-2 border border-gray-300 rounded-lg text-sm"
                    />
                  </div>
                ))}
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div>
                  <label className="block text-sm font-bold text-gray-700 mb-2">سعر الشراء (محسوب من المشتريات)</label>
                  <input
                    type="text"
                    value={formData.cost_price || '0'}
                    readOnly
                    className="w-full px-4 py-2 border border-gray-200 rounded-lg bg-gray-50 text-gray-600 cursor-not-allowed"
                  />
                </div>
                <div>
                  <label className="block text-sm font-bold text-gray-700 mb-2">المخزون (يُحدَّث من المشتريات)</label>
                  <input
                    type="text"
                    value={formData.quantity_in_stock || ''}
                    readOnly
                    className="w-full px-4 py-2 border border-gray-200 rounded-lg bg-gray-50 text-gray-600 cursor-not-allowed"
                  />
                </div>
              </div>

              <div className="flex items-center justify-between mb-4">
                <h4 className="text-lg font-bold text-gray-800 flex items-center gap-2">
                  <Box size={20} />
                  المتغيرات الأساسية
                </h4>
                <button
                  type="button"
                  onClick={addPrimaryVariant}
                  className="bg-purple-600 hover:bg-purple-700 text-white px-4 py-2 rounded-lg font-bold flex items-center gap-2"
                >
                  <Plus size={18} />
                  إضافة متغير أساسي
                </button>
              </div>

              {primaryVariants.length === 0 ? (
                <div className="text-center py-8 bg-gray-50 rounded-lg border-2 border-dashed border-gray-300">
                  <Box size={48} className="mx-auto text-gray-400 mb-3" />
                  <p className="text-gray-500 mb-2">لا توجد متغيرات أساسية</p>
                </div>
              ) : (
                <div className="space-y-4">
                  {primaryVariants.filter(pv => pv.is_active !== false).map((pv, index) => (
                    <div key={pv.id || index} className="bg-gray-50 border border-gray-200 rounded-lg p-4">
                      <div className="flex items-center justify-between mb-3">
                        <span className="font-bold text-gray-700">المتغير {index + 1} {pv.id ? '(محفوظ)' : '(جديد)'}</span>
                        <div className="flex items-center gap-2">
                          <label className="flex items-center gap-2 text-sm">
                            <input
                              type="checkbox"
                              checked={pv.is_default}
                              onChange={(e) => updatePrimaryVariant(index, 'is_default', e.target.checked)}
                              className="w-4 h-4"
                            />
                            افتراضي
                          </label>
                          <button
                            type="button"
                            onClick={() => removePrimaryVariant(index)}
                            className="text-red-500 hover:text-red-700 p-1"
                            disabled={primaryVariants.length <= 1}
                          >
                            <Trash2 size={18} />
                          </button>
                        </div>
                      </div>

                      <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                        <div>
                          <label className="block text-xs font-bold text-gray-600 mb-1">اسم المتغير</label>
                          <input
                            type="text"
                            value={pv.variant_name}
                            onChange={(e) => updatePrimaryVariant(index, 'variant_name', e.target.value)}
                            className="w-full p-2 border border-gray-300 rounded-lg text-sm"
                            placeholder="لون / حجم / ذوق..."
                            required
                          />
                        </div>
                        <div>
                          <label className="block text-xs font-bold text-gray-600 mb-1">الباركود</label>
                          <input
                            type="text"
                            value={pv.barcode ?? ''}
                            onChange={(e) => updatePrimaryVariant(index, 'barcode', e.target.value)}
                            placeholder="امسح أو اكتب الباركود (اختياري)"
                            className="w-full p-2 border border-gray-300 rounded-lg text-sm"
                          />
                        </div>
                      </div>

                      <div className="grid grid-cols-2 md:grid-cols-5 gap-3 mt-3">
                        {(['price_a','price_b','price_c','price_d','price_e'] as const).map((field, idx) => (
                          <div key={field}>
                            <label className="block text-xs font-bold text-gray-600 mb-1">سعر {getCategoryLabelArabic(String.fromCharCode(65 + idx) as any)}</label>
                            <input
                              type="number"
                              min="0"
                              step="0.01"
                              value={(pv as any)[field] ?? 0}
                              onChange={(e) => updatePrimaryVariant(index, field as any, parseFloat(e.target.value) || 0)}
                              className="w-full p-2 border border-gray-300 rounded-lg text-sm"
                            />
                          </div>
                        ))}
                      </div>
                    </div>
                  ))}
                </div>
              )}

              <div className="mt-4 text-sm text-gray-600 bg-gray-50 border border-gray-200 rounded-lg p-3">
                وحدات البيع (وحدة/كرتون/كيلو) تُنشأ وتُحدَّث من صفحة المشتريات.
              </div>

            </form>
          </div>
        </div>
      )}

      {showEditProductModal && (
        <div className={`fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50 ${isSavingProduct ? 'pointer-events-none' : ''}`} onClick={() => { if (!isSavingProduct) { setShowEditProductModal(false); setVariants([]); setPrimaryVariants([]); } }}>
          <div className={`bg-white rounded-xl p-6 w-full max-w-6xl max-h-[90vh] overflow-y-auto ${isSavingProduct ? 'opacity-75' : ''} relative`} onClick={(e) => e.stopPropagation()}>
            {isSavingProduct && (
              <div className="absolute inset-0 bg-white bg-opacity-90 flex items-center justify-center z-10 rounded-xl">
                <div className="text-center">
                  <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-purple-600 mx-auto mb-4"></div>
                  <p className="text-purple-700 font-bold">جاري حفظ التعديلات...</p>
                </div>
              </div>
            )}
            <h3 className="text-xl font-bold mb-6">تعديل المنتج</h3>
            
            <form onSubmit={handleEditProduct} className="space-y-4">
              <div className="sticky top-0 z-20 bg-white py-3 border-b border-gray-200 flex gap-3">
                <SubmitButton
                  type="submit"
                  loading={isSavingProduct}
                  className="flex-1 bg-purple-600 hover:bg-purple-700 text-white py-3 rounded-lg font-bold"
                >
                  حفظ التعديلات
                </SubmitButton>
                <button
                  type="button"
                  onClick={() => { setShowEditProductModal(false); setVariants([]); setPrimaryVariants([]); }}
                  className="flex-1 bg-gray-200 hover:bg-gray-300 text-gray-800 py-3 rounded-lg font-bold disabled:opacity-50 disabled:cursor-not-allowed"
                  disabled={isSavingProduct}
                >
                  إلغاء
                </button>
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div>
                  <label className="block text-sm font-bold text-gray-700 mb-2">اسم المنتج</label>
                  <input
                    type="text"
                    value={formData.name_ar}
                    onChange={(e) => setFormData({ ...formData, name_ar: e.target.value })}
                    className="w-full px-4 py-2 border border-gray-300 rounded-lg"
                    required
                  />
                </div>
                <div>
                  <label className="block text-sm font-bold text-gray-700 mb-2">الباركود / الكود</label>
                  <div className="flex gap-2">
                    <input
                      type="text"
                      value={formData.sku || ''}
                      onChange={(e) => setFormData({ ...formData, sku: e.target.value })}
                      className="flex-1 px-4 py-2 border border-gray-300 rounded-lg"
                      placeholder="أدخل الباركود أو الكود"
                    />
                    <button
                      type="button"
                      onClick={() => setShowBarcodeScanner(true)}
                      className="bg-purple-600 hover:bg-purple-700 text-white px-3 py-2 rounded-lg flex items-center gap-1"
                      title="مسح الباركود بالكاميرا"
                    >
                      <Barcode size={18} />
                      <span className="hidden sm:inline text-sm">مسح</span>
                    </button>
                  </div>
                </div>
                <div>
                  <label className="block text-sm font-bold text-gray-700 mb-2">العائلة</label>
                  <select
                    value={formData.category_id}
                    onChange={(e) => setFormData({ ...formData, category_id: e.target.value })}
                    className="w-full px-4 py-2 border border-gray-300 rounded-lg"
                  >
                    <option value="">بدون عائلة</option>
                    {categories.map((c) => (
                      <option key={c.id} value={c.id}>{c.name_ar}</option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-sm font-bold text-gray-700 mb-2">صورة المنتج</label>
                  <div className="flex items-center gap-2">
                    <input
                      type="file"
                      accept="image/*"
                      capture="environment"
                      onChange={handleImageUpload}
                      className="flex-1"
                    />
                    {imagePreview && <img src={imagePreview} alt="preview" className="w-12 h-12 object-contain rounded border" />}
                  </div>
                </div>
                <div>
                  <label className="block text-sm font-bold text-gray-700 mb-2">سعر الشراء (محسوب من المشتريات)</label>
                  <input
                    type="text"
                    value={formData.cost_price || '0'}
                    readOnly
                    className="w-full px-4 py-2 border border-gray-200 rounded-lg bg-gray-50 text-gray-600 cursor-not-allowed"
                  />
                </div>
                <div>
                  <label className="block text-sm font-bold text-gray-700 mb-2">المخزون (يُحدَّث من المشتريات)</label>
                  <input
                    type="text"
                    value={formData.quantity_in_stock}
                    readOnly
                    className="w-full px-4 py-2 border border-gray-200 rounded-lg bg-gray-50 text-gray-600 cursor-not-allowed"
                  />
                </div>
                <div className="col-span-full">
                  <div className="flex items-center justify-between mb-4">
                    <h4 className="text-lg font-bold text-gray-800 flex items-center gap-2">
                      <Box size={20} />
                      المتغيرات الأساسية
                    </h4>
                    <button
                      type="button"
                      onClick={addPrimaryVariant}
                      className="bg-purple-600 hover:bg-purple-700 text-white px-4 py-2 rounded-lg font-bold flex items-center gap-2"
                    >
                      <Plus size={18} />
                      إضافة متغير أساسي
                    </button>
                  </div>

                  {primaryVariants.length === 0 ? (
                    <div className="text-center py-8 bg-gray-50 rounded-lg border-2 border-dashed border-gray-300">
                      <Box size={48} className="mx-auto text-gray-400 mb-3" />
                      <p className="text-gray-500 mb-2">لا توجد متغيرات أساسية</p>
                    </div>
                  ) : (
                    <div className="space-y-4">
                      {primaryVariants.filter(pv => pv.is_active !== false).map((pv, index) => {
                        const showPrimarySelector = primaryVariants.filter(v => v.is_active !== false).length > 1
                        const hasScopedPackaging = variants.some(v => Boolean(v.primary_variant_id))
                        const packaging = variants.filter(v => {
                          if (!hasScopedPackaging) return true
                          if (pv.id && v.primary_variant_id) return v.primary_variant_id === pv.id
                          if (!v.primary_variant_id && pv.is_default) return true
                          return false
                        })

                        return (
                          <div key={pv.id || index} className="bg-gray-50 border border-gray-200 rounded-lg p-4">
                            <div className="flex items-center justify-between mb-3">
                              <span className="font-bold text-gray-700">المتغير {index + 1}</span>
                              <div className="flex items-center gap-2">
                                <label className="flex items-center gap-2 text-sm">
                                  <input
                                    type="checkbox"
                                    checked={pv.is_default}
                                    onChange={(e) => updatePrimaryVariant(index, 'is_default', e.target.checked)}
                                    className="w-4 h-4"
                                  />
                                  افتراضي
                                </label>
                                <button
                                  type="button"
                                  onClick={() => removePrimaryVariant(index)}
                                  className="text-red-500 hover:text-red-700 p-1"
                                  disabled={primaryVariants.length <= 1}
                                >
                                  <Trash2 size={18} />
                                </button>
                              </div>
                            </div>

                            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                              <div>
                                <label className="block text-xs font-bold text-gray-600 mb-1">اسم المتغير</label>
                                <input
                                  type="text"
                                  value={pv.variant_name}
                                  onChange={(e) => updatePrimaryVariant(index, 'variant_name', e.target.value)}
                                  className="w-full p-2 border border-gray-300 rounded-lg text-sm"
                                  placeholder="لون / حجم / ذوق..."
                                  required
                                />
                              </div>
                              <div>
                                <label className="block text-xs font-bold text-gray-600 mb-1">الباركود</label>
                                <input
                                  type="text"
                                  value={pv.barcode ?? ''}
                                  onChange={(e) => updatePrimaryVariant(index, 'barcode', e.target.value)}
                                  placeholder="امسح أو اكتب الباركود (اختياري)"
                                  className="w-full p-2 border border-gray-300 rounded-lg text-sm"
                                />
                              </div>
                            </div>

                            <div className="grid grid-cols-2 md:grid-cols-5 gap-3 mt-3" data-price-grid="true">
                              {(['price_a','price_b','price_c','price_d','price_e'] as const).map((field, idx) => (
                                <div key={field}>
                                  <label className="block text-xs font-bold text-gray-600 mb-1">سعر {getCategoryLabelArabic(String.fromCharCode(65 + idx) as any)}</label>
                                  <input
                                    type="number"
                                    min="0"
                                    step="0.01"
                                    inputMode="decimal"
                                    data-price-input="true"
                                    value={(pv as any)[field] === 0 ? '' : ((pv as any)[field] ?? '')}
                                    onChange={(e) => {
                                      const nextValue = e.target.value === '' ? 0 : parseFloat(e.target.value) || 0
                                      updatePrimaryVariant(index, field as any, nextValue)
                                    }}
                                    onKeyDown={(e) => {
                                      if (e.key === 'Enter') {
                                        e.preventDefault()
                                        const container = e.currentTarget.closest('[data-price-grid="true"]')
                                        const inputs = container?.querySelectorAll<HTMLInputElement>('input[data-price-input="true"]')
                                        if (!inputs || inputs.length === 0) return
                                        const currentIndex = Array.from(inputs).indexOf(e.currentTarget)
                                        const next = inputs[currentIndex + 1]
                                        if (next) next.focus()
                                      }
                                    }}
                                    className="w-full p-2 border border-gray-300 rounded-lg text-sm"
                                  />
                                </div>
                              ))}
                            </div>

                            <div className="mt-4 border border-gray-200 rounded-lg bg-white p-3">
                              <div className="font-bold text-gray-700 mb-2">وحدات البيع</div>
                              {!variants.some(v => Boolean(v.primary_variant_id)) && variants.length > 0 && (
                                <div className="text-xs text-amber-700 bg-amber-50 border border-amber-200 rounded p-2 mb-2">
                                  ملاحظة: وحدات البيع غير مربوطة بمتغير أساسي (primary variant) لذلك يتم عرضها كـ وحدات عامة.
                                </div>
                              )}
                              {packaging.length === 0 ? (
                                <div className="text-sm text-gray-500">لا توجد وحدات بيع لهذا المتغير</div>
                              ) : (
                                <div className="space-y-2">
                                  {packaging.map((v, vi) => (
                                    <div
                                      key={v.id || vi}
                                      className={`grid grid-cols-2 ${showPrimarySelector ? 'md:grid-cols-8' : 'md:grid-cols-7'} gap-2 text-sm bg-gray-50 border border-gray-200 rounded p-2`}
                                    >
                                      <div className="col-span-2 md:col-span-2">
                                        <div className="text-xs text-gray-500">الاسم</div>
                                        <div className="font-semibold text-gray-800">{v.variant_name}</div>
                                      </div>
                                      {showPrimarySelector && (
                                        <div>
                                          <div className="text-xs text-gray-500">المتغير الأساسي</div>
                                          <select
                                            value={v.primary_variant_id || ''}
                                            onChange={(e) => {
                                              const next = e.target.value || null
                                              const idx = variants.findIndex(x => (x.id && v.id ? x.id === v.id : x === v))
                                              if (idx >= 0) updateVariant(idx, 'primary_variant_id', next)
                                            }}
                                            className="w-full p-1 border border-gray-300 rounded bg-white text-gray-800"
                                          >
                                            {primaryVariants.filter(p => p.is_active !== false).map(p => (
                                              <option key={p.id || p.variant_name} value={p.id || ''}>{p.variant_name}</option>
                                            ))}
                                          </select>
                                        </div>
                                      )}
                                      <div>
                                        <div className="text-xs text-gray-500">الوحدة</div>
                                        <select
                                          value={v.unit_type}
                                          onChange={(e) => {
                                            const nextUnit = e.target.value
                                            const idx = variants.findIndex(x => (x.id && v.id ? x.id === v.id : x === v))
                                            if (idx >= 0) updateVariant(idx, 'unit_type', nextUnit)
                                          }}
                                          className="w-full p-1 border border-gray-300 rounded bg-white text-gray-800"
                                        >
                                          {unitTypes.map(u => (
                                            <option key={u.value} value={u.value}>{u.label}</option>
                                          ))}
                                        </select>
                                      </div>
                                      <div>
                                        <div className="text-xs text-gray-500">المحتوى</div>
                                        <input
                                          type="number"
                                          step="0.001"
                                          min="0"
                                          value={Number(v.quantity_contained ?? 0)}
                                          onChange={(e) => {
                                            const next = Number(e.target.value)
                                            const idx = variants.findIndex(x => (x.id && v.id ? x.id === v.id : x === v))
                                            if (idx >= 0) updateVariant(idx, 'quantity_contained', Number.isFinite(next) ? next : 0)
                                          }}
                                          className="w-full p-1 border border-gray-300 rounded bg-white text-gray-800"
                                        />
                                      </div>
                                      <div>
                                        <div className="text-xs text-gray-500">سعر الشراء</div>
                                        <div className="text-gray-800">{Number(v.purchase_price ?? 0).toFixed(2)}</div>
                                      </div>
                                      <div>
                                        <div className="text-xs text-gray-500">الباركود</div>
                                        <div className="text-gray-800">{v.barcode || '-'}</div>
                                      </div>
                                      <div>
                                        <div className="text-xs text-gray-500">المخزون</div>
                                        <div className="text-gray-800">{v.stock}</div>
                                      </div>
                                    </div>
                                  ))}
                                </div>
                              )}
                            </div>
                          </div>
                        )
                      })}
                    </div>
                  )}
                </div>
              </div>

            </form>
          </div>
        </div>
      )}
      <BarcodeScanner
        isOpen={showBarcodeScanner}
        onClose={() => setShowBarcodeScanner(false)}
        onScan={(barcode) => {
          setFormData({ ...formData, sku: barcode })
          setBarcodeInput(barcode)
          if (barcodeLookupError) setBarcodeLookupError(null)
          // Trigger barcode lookup after scanning
          handleBarcodeLookup(barcode)
        }}
      />
      {inputPad.Modal}
    </div>
  )
}
