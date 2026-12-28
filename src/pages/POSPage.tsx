import React, { useState, useEffect, useRef, useMemo } from 'react'
import QuickLinks from '../components/QuickLinks'
import { OpenCommercialSpace } from '../components/SpaceSwitch'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { ORDER_SOLD, isSoldStatus } from '../lib/orderStatus'
import { supabase } from '../lib/supabase'
import { insertPaymentRow, paymentMetaColumns } from '../lib/paymentMeta'
import PaymentMetaFields from '../components/PaymentMetaFields'
import { syncReferenceStock } from '../lib/stockMovements'
import { idbGet, idbSet } from '../lib/offline/idb'
import { isBrowserOffline, isNetworkError } from '../lib/offline/network'
import { getOfflineSales, queueOfflineSale, syncOfflineSales } from '../lib/offline/salesQueue'
import { getPendingWrites, newId, syncWriteQueue } from '../lib/offline/writeQueue'
import { isOfflineModeOn } from '../lib/offline/mode'
import OfflineStatusBadge from '../components/OfflineStatusBadge'
import { OfflineModeToggle } from '../components/OfflineModeControls'
import { useInputPad } from '../components/useInputPad'
import SubmitButton from '../components/SubmitButton'
import { getCategoryLabelArabic } from '../utils/categoryLabels'
import { getCurrentOrgId } from '../lib/withOrg'
import { fetchOrderBalance, invoicePaid, isBillableInvoice, paymentsNet, saveInvoicePaid } from '../lib/invoiceBalance'
import { normalizeSearch, searchMatches } from '../utils/searchNormalize'
import ProductFormModal from '../components/ProductFormModal'
import ProductUnitsModal from '../components/ProductUnitsModal'
import ReturnFormModal from '../components/ReturnFormModal'
import { loadReturnableInvoice, returnLineKey, syncTicketReturn } from '../lib/returns'
import ClientPlaceFields, { ClientPlaceModal, EMPTY_CLIENT_PLACE, type ClientPlace } from '../components/ClientPlaceFields'
import {
  allowsDecimalQuantity,
  isPlainUnitName,
  availableSaleUnits,
  variantsForLine,
  isBaseSaleUnit,
  isBulkUnit,
  normalizeUnitType,
  pricesForSaleUnit,
  saleBaseFactor,
  unitLabel,
} from '../utils/units'
import { isProductCacheFresh, markProductsChanged, productsChangedAt } from '../lib/productSync'
import { useCatalogSync } from '../lib/useCatalogSync'
import { useLiveSync } from '../lib/useLiveSync'
import { singleCardPerProduct } from '../lib/productUnits'
import { loadProductPriceRows } from '../lib/productPrices'
import { computePurchaseLots, lastBaseCosts, type PurchaseLot } from '../utils/purchaseLots'
import { parseSizeFromName } from '../utils/purchaseSuggest'
import { alwaysBulk, isBulkPrice, mixedPricingOf, toCardPrice } from '../utils/mixedPrices'
import { SALE_UNIT_ICONS } from '../components/SaleUnitsEditor'
import { resolveSaleClientId, ClientNotResolvedError } from '../lib/generalClient'
import {
  Camera, 
  Search, 
  ShoppingCart, 
  Plus, 
  Minus, 
  X, 
  Trash2, 
  CreditCard, 
  DollarSign,
  FileText,
  Clock,
  Check,
  Printer,
  Receipt,
  ClipboardList,
  ArrowRight,
  Play,
  Trash,
  Boxes,
} from 'lucide-react'

const OLD_SUPABASE_HOST = 'pvztozmqrbjxsyqwxmex.supabase.co'
const NEW_HOST = 'ba9alino.ma'
const fixImageUrl = (url?: string | null): string | undefined => {
  if (!url) return undefined
  return url.replace(OLD_SUPABASE_HOST, NEW_HOST)
}

interface CompanyInfo {
  company_name_ar: string
  company_name: string
  ice: string
  address_ar: string
  address: string
  phone: string
  email: string
}

interface Product {
  id: string
  primary_variant_id: string
  name_ar: string
  price_a: number
  price_b: number
  price_c: number
  price_d: number
  price_e: number
  cost_price?: number
  stock: number
  barcode?: string
  category_id?: string
  image_url?: string
}

interface Category {
  id: string
  name_ar: string
  name_en?: string
}

interface CartItem {
  id: string
  primary_variant_id: string
  name_ar: string
  price_a: number
  price_b: number
  price_c: number
  price_d: number
  price_e: number
  stock: number
  quantity: number
  unit_type?: string
  quantity_contained?: number
  deleted?: boolean
  customPrice?: number
  is_gift?: boolean
  discount_percent?: number
  original_unit_price?: number
}

interface InvoiceLine {
  id: string
  product_id: string
  primary_variant_id: string
  product_name_ar: string
  quantity: number
  unit_price: number
  total: number
  unit_type?: string
  pricing_tier?: string
  customPrice?: number
  deleted?: boolean
  image_url?: string
  is_gift?: boolean
  discount_percent?: number
  original_unit_price?: number
  // Prix saisi à la main par le caissier : ne plus le recalculer
  // automatiquement (changement de client / niveau tarifaire).
  price_locked?: boolean
  // Jour où le produit a été mis sur la facture (affiché si la facture a été complétée plus tard)
  added_at?: string | null
  // Ligne déjà enregistrée avant cette modification : jamais fusionnée, retour possible
  from_saved?: boolean
  // Produit rendu par le client dans ce ticket : quantité NÉGATIVE (le total
  // baisse et la marchandise revient au stock à la vente).
  is_return?: boolean
}

interface PackagingVariant {
  id: string
  product_id: string
  primary_variant_id: string
  unit_type: string
  quantity_contained: number
  /** Unités de stock retirées pour 1 unité vendue (enregistré à l'achat / corrigé). */
  base_factor?: number | null
  barcode?: string
  price_a: number
  price_b: number
  price_c: number
  price_d: number
  price_e: number
  purchase_price?: number
}

interface Invoice {
  id: string
  invoice_number: string
  client_id: string | null
  client_name: string
  order_id?: string | null
  order_number?: string | null
  status: 'draft' | 'on_hold' | 'paid' | 'partial' | 'credit'
  lines: InvoiceLine[]
  subtotal: number
  total_amount: number
  discount_percent?: number
  discount_amount?: number
  paid_amount: number
  remaining_amount: number
  created_at: string
  validated_at?: string
  /** Envoi déjà commencé : mêmes identifiants si la vente est confirmée à nouveau */
  sale_try?: { uid: string; pay: string; wrote?: boolean; before?: number; stockBefore?: boolean }
  /** Total enregistré au moment de l'ouverture (vente changée ailleurs entre-temps ?) */
  base_total?: number
  /** Repris de la liste d'attente */
  held?: boolean
  /** Vente ou commande rouverte pour modification */
  is_edit?: boolean
  enable_tva?: boolean
  tva_rate?: number
  total_with_tva?: number
  tva_amount?: number
  payment_method?: string
}

interface Draft {
  id: string
  client_id: string | null
  client_name: string | null
  items: CartItem[]
  total: number
  created_at: string
}

interface Employee {
  id: string
  name: string
  status: 'active' | 'inactive'
}

interface Warehouse {
  id: string
  name: string
}

interface CashSession {
  id: string
  employee_id: string
  warehouse_id: string
  opening_cash: number
  opened_at: string
  closed_at: string | null
  closing_cash_declared: number | null
  closing_note: string | null
}

 type POSPageMode = 'admin' | 'employee'

 interface POSPageProps {
   mode?: POSPageMode
 }

/** Ligne « مرتجع » : reconnue à sa quantité négative (relue partout sans autre champ). */
const isReturnLine = (l?: { quantity?: number; is_return?: boolean } | null) => Number(l?.quantity) < 0 || !!l?.is_return
/** Facture déjà enregistrée sur le serveur (et non un ticket neuf). */
const isSavedInvoiceId = (id: unknown) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(id || ''))
/** Ticket mis en attente : ni vendu en caisse, ni lié à une commande. */
// Date d'ajout d'une ligne : jour local et affichage court (18/12/26)
const lineDay = (d?: string | null) => {
  const t = d ? new Date(d) : null
  return t && !isNaN(t.getTime()) ? `${t.getFullYear()}-${t.getMonth()}-${t.getDate()}` : ''
}
const shortLineDate = (d?: string | null) => {
  const t = d ? new Date(d) : null
  return t && !isNaN(t.getTime()) ? t.toLocaleDateString('fr-FR', { day: '2-digit', month: '2-digit', year: '2-digit' }) : ''
}
/** Produits ajoutés à des jours différents : la date s'affiche sur chaque ligne */
const linesHaveSeveralDays = (lines?: { added_at?: string | null; deleted?: boolean }[]) =>
  new Set((lines || []).filter(l => !l.deleted && l.added_at).map(l => lineDay(l.added_at))).size > 1

// Le serveur répond vraiment, et les modifications gardées sur l'appareil y sont
const serverIsReady = async (): Promise<boolean> => {
  try {
    const { data } = await supabase.auth.getSession()
    const key = import.meta.env.VITE_SUPABASE_ANON_KEY as string
    const ctl = new AbortController()
    const timer = setTimeout(() => ctl.abort(), 8000)
    try {
      const res = await fetch(`${import.meta.env.VITE_SUPABASE_URL}/rest/v1/invoices?select=id&limit=1`, {
        headers: { apikey: key, Authorization: `Bearer ${data.session?.access_token || key}` },
        signal: ctl.signal,
        cache: 'no-store',
      })
      if (res.status >= 500) return false
    } finally { clearTimeout(timer) }
  } catch { return false }
  if ((await getPendingWrites()).length > 0) await syncWriteQueue()
  if ((await getOfflineSales()).length > 0) await syncOfflineSales()
  return (await getPendingWrites()).length === 0
}
const isHeldTicket = (inv: any) => inv?.status === 'draft' && !inv?.cash_session_id && !inv?.order_id

type ClientPriceHits = Record<string, Array<{ price: number; date: string | null; invoiceId: string; invoiceNumber: string }>>

export default function POSPage({ mode = 'admin' }: POSPageProps) {
  const navigate = useNavigate()
  const [searchParams] = useSearchParams()
  const isEmployeeMode = mode === 'employee'
  const employeeIdFromAuth = isEmployeeMode ? localStorage.getItem('employee_id') : null
  const employeeNameFromAuth = isEmployeeMode ? localStorage.getItem('employee_name') : null

  const inputPad = useInputPad()

  const CASH_SESSION_KEY = isEmployeeMode ? 'employee_pos_cash_session_id' : 'pos_cash_session_id'
  const EMPLOYEE_KEY = isEmployeeMode ? 'employee_pos_employee_id' : 'pos_employee_id'
  const WAREHOUSE_KEY = isEmployeeMode ? 'employee_pos_warehouse_id' : 'pos_warehouse_id'
  const PRODUCTS_CACHE_KEY_PREFIX = isEmployeeMode ? 'employee_pos_products_cache_v2' : 'pos_products_cache_v2'
  const PRODUCTS_CACHE_TTL_MS = 2 * 60 * 1000
  // Brouillon du panier en cours : survit à la fermeture de l'app (WebView
  // détruite par Android). Distinct des "mises en attente" (pos_drafts).
  const CART_DRAFT_KEY = isEmployeeMode ? 'employee_pos_cart_draft' : 'pos_cart_draft'
  // Ticket en cours (facture de la caisse : lignes, client, montant payé, bon
  // repris…) : survit à la sortie de la page et au rechargement. Effacé à la
  // fin de la vente ou quand le ticket est vidé.
  const TICKET_KEY = isEmployeeMode ? 'employee_pos_ticket_v1' : 'pos_ticket_v1'
  const [savedTicket] = useState<any>(() => {
    try {
      if (sessionStorage.getItem('posInvoiceData')) return null // un bon à reprendre a priorité
      const raw = localStorage.getItem(TICKET_KEY)
      const t = raw ? JSON.parse(raw) : null
      return t && t.invoice && Array.isArray(t.invoice.lines) ? t : null
    } catch { return null }
  })

  const [products, setProducts] = useState<Product[]>([])
  const [categories, setCategories] = useState<Category[]>([])
  const [cart, setCart] = useState<CartItem[]>([])
  const [searchQuery, setSearchQuery] = useState('')
  const [selectedCategory, setSelectedCategory] = useState<string | null>(null)
  const [selectedClient, setSelectedClient] = useState<any>(null)
  // Dernier prix pratiqué pour le client sélectionné, par produit/variante/unité,
  // déduit de l'historique de ses ventes (invoices.items). Un ref pour être lu
  // sans closure périmée dans addToInvoice. Clé : clientPriceKey().
  const clientLastPricesRef = useRef<{ clientId: string | null; prices: Record<string, number>; byKey: ClientPriceHits }>({ clientId: null, prices: {}, byKey: {} })
  // Historique affiché sous chaque ligne du ticket : derniers prix vendus à ce
  // client pour ce produit / unité (avec date et n° de facture), cliquables.
  const [clientPriceHistory, setClientPriceHistory] = useState<{
    clientId: string | null
    byKey: Record<string, Array<{ price: number; date: string | null; invoiceId: string; invoiceNumber: string }>>
  }>({ clientId: null, byKey: {} })
  const [clients, setClients] = useState<any[]>([])
  const [showClientModal, setShowClientModal] = useState(false)
  const [showAddClientModal, setShowAddClientModal] = useState(false)
  const [showConfirmationModal, setShowConfirmationModal] = useState(false)
  const [showInvoiceModal, setShowInvoiceModal] = useState(false)
  const [showPrintTypeModal, setShowPrintTypeModal] = useState(false)
  const [confirmedInvoice, setConfirmedInvoice] = useState<Invoice | null>(null)
  const [printTicket, setPrintTicket] = useState(true)
  const [printFormat, setPrintFormat] = useState<'ticket' | 'a4'>('ticket')
  const [enableTVA, setEnableTVA] = useState(false)
  const [tvaRate, setTvaRate] = useState<7 | 10 | 20>(20)
  const [clientFormData, setClientFormData] = useState({
    company_name_ar: '',
    company_name_en: '',
    contact_person_name: '',
    contact_person_email: '',
    contact_person_phone: '',
    address: '',
    city: '',
    country: '',
    subscription_tier: 'E',
  })
  // Position et photo de l'épicerie : nouveau client, ou client du ticket
  const [newClientPlace, setNewClientPlace] = useState<ClientPlace>(EMPTY_CLIENT_PLACE)
  const [clientPlaceBusy, setClientPlaceBusy] = useState(false)
  const [placeClient, setPlaceClient] = useState<any>(null)
  const [clientSearchQuery, setClientSearchQuery] = useState('')
  const [paymentStatus, setPaymentStatus] = useState<'paid' | 'partial' | 'credit'>('paid')
  const [paidAmount, setPaidAmount] = useState<number>(() => Number(savedTicket?.paidAmount) || 0)
  const [drafts, setDrafts] = useState<Draft[]>([])
  const [showDraftsModal, setShowDraftsModal] = useState(false)
  // Vente reprise pour modification : retour produit par produit (mêmes règles
  // que la page Ventes). returned : quantité déjà rendue par produit + unité.
  const [returnInfo, setReturnInfo] = useState<{ invoiceId: string; returned: Record<string, number> } | null>(null)
  const [returnLineKeyOpen, setReturnLineKeyOpen] = useState<string | null>(null)
  // Chaque produit ajouté part sur une nouvelle ligne au lieu d'augmenter la quantité
  const [separateLines, setSeparateLines] = useState(() => {
    try { return localStorage.getItem('pos_separate_lines') === '1' } catch { return false }
  })
  const [showEditItemModal, setShowEditItemModal] = useState(false)
  const [editingItem, setEditingItem] = useState<CartItem | null>(null)
  const [editQuantity, setEditQuantity] = useState('')
  const [editPrice, setEditPrice] = useState('')
  const [showEditInvoiceLineModal, setShowEditInvoiceLineModal] = useState(false)
  const [editingInvoiceLine, setEditingInvoiceLine] = useState<InvoiceLine | null>(null)
  const [editLineQuantity, setEditLineQuantity] = useState('')
  const [editLinePrice, setEditLinePrice] = useState('')
  const [editLineUnitType, setEditLineUnitType] = useState('unit')
  const [editLinePricingTier, setEditLinePricingTier] = useState<'auto' | 'A' | 'B' | 'C' | 'D' | 'E'>('auto')
  // Enregistrer le prix modifié dans la fiche produit (pour les prochaines ventes)
  const [saveLinePriceToProduct, setSaveLinePriceToProduct] = useState(false)
  // Stock restant par prix d'achat, pour la ligne en cours de modification
  const [lineLots, setLineLots] = useState<{ loading: boolean; lots: PurchaseLot[] }>({ loading: false, lots: [] })
  const purchasesCacheRef = useRef<{ at: number; rows: any[] } | null>(null)
  // Coût d'une unité de stock au dernier achat reçu (clé produit / produit:variante)
  const [lastBaseCost, setLastBaseCost] = useState<Map<string, number>>(() => new Map())
  // Modal produit (ajout/modification) reutilise depuis la page Produits,
  // pour creer/editer un produit sans quitter la caisse.
  const [showProductFormModal, setShowProductFormModal] = useState(false)
  const [unitsProductId, setUnitsProductId] = useState<string | null>(null)
  const [productFormMode, setProductFormMode] = useState<'add' | 'edit'>('add')
  const [productFormProductId, setProductFormProductId] = useState<string | undefined>(undefined)

  const [packagingVariantsByPrimaryId, setPackagingVariantsByPrimaryId] = useState<Record<string, PackagingVariant[]>>({})
  const [packagingVariantsFlat, setPackagingVariantsFlat] = useState<PackagingVariant[]>([])
  
  // États pour popup type de paiement
  const [showPaymentTypeModal, setShowPaymentTypeModal] = useState(false)
  const [processingSale, setProcessingSale] = useState(false)
  // Verrou immédiat : deux clics rapides passaient avant la mise à jour de l'état
  const processingSaleRef = useRef(false)
  const [savingOrderChanges, setSavingOrderChanges] = useState(false)
  const [addingClient, setAddingClient] = useState(false)
  const [paymentMethod, setPaymentMethod] = useState<'cash' | 'check' | 'debt'>('cash')
  // Le mode de paiement doit être choisi à chaque vente (rien n'est pré-sélectionné)
  const [paymentChosen, setPaymentChosen] = useState(false)
  // Personne qui paie (facultatif), gardée dans l'historique des paiements
  const [paymentPayer, setPaymentPayer] = useState('')
  // Date de paiement prévue, saisie avec la commande : proposée pour une vente à crédit
  // Encaissé sur la commande avant la vente (rappelé dans la fenêtre de paiement)
  const [orderAdvance, setOrderAdvance] = useState<{ orderId: string; paid: number } | null>(null)
  const orderDueRef = useRef<{ orderId: string; due: string } | null>(null)
  const [paymentDetails, setPaymentDetails] = useState({
    bank_name_ar: '',
    check_number: '',
    check_date: '',
    debt_due_date: ''
  })
  
  // Nouvelle facture en cours
  const [currentInvoice, setCurrentInvoice] = useState<Invoice | null>(() => savedTicket?.invoice || null)
  // Téléphone debout : un seul panneau à la fois (produits / facture). Une
  // commande ouverte dans la caisse montre d'abord sa facture.
  const [phonePanel, setPhonePanel] = useState<'products' | 'invoice'>('products')
  useEffect(() => {
    if (currentInvoice?.order_id) setPhonePanel('invoice')
  }, [currentInvoice?.order_id])
  const [invoiceNumber, setInvoiceNumber] = useState('')
  const [onHoldInvoices, setOnHoldInvoices] = useState<Invoice[]>([])
  const holdingRef = useRef(false)
  // When editing an order from OrdersPage, return there after the sale
  const [returnToOrdersAfterSale, setReturnToOrdersAfterSale] = useState<boolean>(() => Boolean(savedTicket?.returnToOrders))
  // Generic origin path (e.g. /credits) to go back to instead of the dashboard
  const [returnToPath, setReturnToPath] = useState<string | null>(() => savedTicket?.returnTo || null)
  // Vendeur d'origine (commande) à utiliser comme employee_id de la facture,
  // pour que la page des ventes (المبيعات) affiche le bon vendeur.
  const [orderEmployeeId, setOrderEmployeeId] = useState<string | null>(() => savedTicket?.orderEmployeeId || null)
  const [isEditingCreditInvoice, setIsEditingCreditInvoice] = useState<boolean>(() => Boolean(savedTicket?.isCredit))
  // Bon repris qui est ACTUELLEMENT en dette (vendu à crédit, non soldé) :
  // le type de paiement « دين » est présélectionné. Avant, « نقدي » restait
  // sélectionné et modifier un bon à crédit l'enregistrait comme payé.
  const [editDebtDefault, setEditDebtDefault] = useState<{ key: string; due: string | null; remaining: number } | null>(() => savedTicket?.editDebtDefault || null)
  // Oublié dès que la caisse passe à une autre facture (vente terminée, nouvelle vente...)
  useEffect(() => {
    if (editDebtDefault && String(currentInvoice?.id || '') !== editDebtDefault.key) setEditDebtDefault(null)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentInvoice?.id])
  
  // Informations de l'entreprise pour les factures
  const [companyInfo, setCompanyInfo] = useState<CompanyInfo>({
    company_name_ar: '',
    company_name: '',
    ice: '',
    address_ar: '',
    address: '',
    phone: '',
    email: ''
  })

  const [employees, setEmployees] = useState<Employee[]>([])
  const [warehouses, setWarehouses] = useState<Warehouse[]>([])

  const [cashSession, setCashSession] = useState<CashSession | null>(null)
  // Dernière session de caisse ouverte, gardée sur le PC (caisse hors ligne)
  const OFFLINE_CASH_SESSION_KEY = 'pos_offline_cash_session'
  useEffect(() => {
    if (!cashSession?.id || !isOfflineModeOn()) return
    try { localStorage.setItem(OFFLINE_CASH_SESSION_KEY, JSON.stringify(cashSession)) } catch {}
  }, [cashSession])
  // Clé des données de la caisse gardées sur le PC (par organisation)
  const offlineDataKey = (name: string) => `pos:${name}:${getCurrentOrgId() || 'unknown'}`
  const [cashSessionSummary, setCashSessionSummary] = useState({
    totalSales: 0,
    totalCash: 0,
    totalCard: 0,
    totalTransfer: 0,
    totalCredit: 0,
    expectedCash: 0,
  })

  const [showSessionDashboard, setShowSessionDashboard] = useState(false)

  const [showOpenCashModal, setShowOpenCashModal] = useState(false)
  const [openEmployeeId, setOpenEmployeeId] = useState('')
  const [openWarehouseId, setOpenWarehouseId] = useState('')
  const [openingCashInput, setOpeningCashInput] = useState('')

  const [showCloseCashModal, setShowCloseCashModal] = useState(false)
  const [closingCashInput, setClosingCashInput] = useState('')
  const [closingNoteInput, setClosingNoteInput] = useState('')

  // Performance: debounced search + limit visible products
  const [debouncedSearchQuery, setDebouncedSearchQuery] = useState('')
  const [currentPage, setCurrentPage] = useState(1)
  const MAX_VISIBLE_PRODUCTS = 30

  const searchInputRef = useRef<HTMLInputElement>(null)
  const invoicePanelRef = useRef<HTMLDivElement>(null)

  const focusSearchInput = () => {
    requestAnimationFrame(() => {
      searchInputRef.current?.focus()
    })
  }

  const focusInvoicePanel = () => {
    requestAnimationFrame(() => {
      if (invoicePanelRef.current) {
        invoicePanelRef.current.scrollIntoView({ behavior: 'smooth', block: 'start' })
        invoicePanelRef.current.focus()
      }
    })
  }

  useEffect(() => {
    // Check for invoice data from InvoicePage
    const posInvoiceData = sessionStorage.getItem('posInvoiceData')
    if (posInvoiceData) {
      try {
        const data = JSON.parse(posInvoiceData)
        console.log('Loading invoice data in POS:', data)
        
        // Convert invoice items to invoice lines format
        const invoiceLines = data.items.map((item: any, index: number) => {
          const unitPrice = Number(item.customPrice ?? item.unit_price ?? item.unitPrice ?? 0)
          const quantity = Number(item.quantity || 0)
          const productName =
            item.name_ar ||
            item.product_name_ar ||
            item.product_name ||
            item.description_ar ||
            item.description ||
            item.product?.name_ar ||
            item.products?.name_ar ||
            'Produit sans nom'
          const lineTotal = Number(item.total ?? unitPrice * quantity)
          console.log('📦 Item:', productName, 'Prix:', unitPrice, 'Qté:', quantity)
          
          return {
            // Identifiant propre à la ligne : un même produit peut être sur plusieurs lignes
            id: `line-${index}-${Date.now()}`,
            product_id: item.product_id || item.id,
            primary_variant_id: item.primary_variant_id,
            product_name_ar: productName,
            quantity: quantity,
            unit_price: unitPrice,
            total: lineTotal,
            // Conserver l'unité réelle (carton/kilo...) : sinon 2 cartons repris
            // étaient re-déduits comme 2 unités.
            unit_type: item.unit_type || 'unit',
            pricing_tier: item.pricing_tier || 'auto',
            customPrice: unitPrice,
            deleted: false,
            image_url: item.image_url,
            is_gift: !!item.is_gift,
            discount_percent: Number(item.discount_percent || 0),
            original_unit_price: Number(item.original_unit_price ?? unitPrice),
            // Prix déjà convenu sur la facture/commande : ne pas le recalculer
            // si l'on change de client dans la caisse.
            price_locked: true,
            added_at: item.added_at || data.created_at || null,
            from_saved: true,
          }
        })
        
        // Remise de la commande conservée : convertie en % pour que tout
        // recalcul (recalcInvoiceTotals) la garde. Avant, elle était ignorée :
        // une commande de 1000 − 50 était vendue 1000 en caisse.
        const loadedSubtotal = invoiceLines.reduce((sum: number, line: any) => sum + line.total, 0)
        const loadedDiscountAmount = Math.max(0, Number(data.discount_amount) || 0)
        const loadedDiscountPercent = Number(data.discount_percent) > 0
          ? Number(data.discount_percent)
          : (loadedSubtotal > 0 && loadedDiscountAmount > 0 ? Math.min(100, (loadedDiscountAmount / loadedSubtotal) * 100) : 0)
        const loadedDiscount = loadedSubtotal * (loadedDiscountPercent / 100)
        const loadedTotal = Math.max(0, loadedSubtotal - loadedDiscount)

        // Create new invoice with loaded lines
        const newInvoice = {
          id: data.invoiceId || `temp_${Date.now()}`,
          invoice_number: data.invoice_number || `INV-${Date.now()}`,
          client_id: data.client_id || null,
          client_name: data.client_name || '',
          order_id: data.order_id || null,
          order_number: data.order_number || null,
          status: 'draft' as const,
          is_edit: true,
          ...(isSavedInvoiceId(data.invoiceId) && !data.order_id && data.total_amount != null ? { base_total: Number(data.total_amount) } : {}),
          lines: invoiceLines,
          subtotal: loadedSubtotal,
          total_amount: loadedTotal,
          discount_percent: loadedDiscountPercent,
          discount_amount: loadedDiscount,
          paid_amount: data.paid_amount || 0,
          remaining_amount: loadedTotal - (data.paid_amount || 0),
          created_at: data.created_at || new Date().toISOString(),
          validated_at: undefined,
          enable_tva: false,
          tva_rate: undefined,
          total_with_tva: undefined,
          tva_amount: undefined,
          payment_method: data.payment_method || 'cash'
        }
        
        setCurrentInvoice(newInvoice)
        if (data.client_id) {
          // Afficher et garder le vrai client de la commande / facture
          supabase.from('clients').select('*').eq('id', data.client_id).maybeSingle()
            .then(({ data: cl }) => { if (cl) setSelectedClient(cl) })
        }
        setPaidAmount(data.paid_amount || 0)
        setOrderAdvance(data.order_id && Number(data.order_advance) > 0 ? { orderId: String(data.order_id), paid: Number(data.order_advance) } : null)
        setIsEditingCreditInvoice(Boolean(data.is_credit))
        setEditDebtDefault(data.is_credit ? { key: String(newInvoice.id), due: data.debt_due_date || null, remaining: Number(newInvoice.remaining_amount || 0) } : null)
        if (data.order_id) {
          // Commande déjà livrée (vendue) et non soldée = bon en dette
          ;(async () => {
            try {
              const { data: ord } = await supabase.from('orders').select('*').eq('id', data.order_id).maybeSingle()
              orderDueRef.current = (ord as any)?.debt_due_date ? { orderId: String((ord as any).id), due: String((ord as any).debt_due_date).slice(0, 10) } : null
              if (!ord || !isSoldStatus((ord as any).status)) return
              const bal = await fetchOrderBalance(ord as any)
              const storedUnpaid = ['unpaid', 'partial'].includes(String((ord as any).payment_status || ''))
              if (bal.remaining > 0.009 && (bal.state !== 'paid' || storedUnpaid)) {
                setEditDebtDefault({ key: String(newInvoice.id), due: (ord as any).debt_due_date || bal.dueDate || null, remaining: bal.remaining })
              }
            } catch (e) { console.warn('Solde de la commande reprise non chargé:', e) }
          })()
        } else if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(data.invoiceId || ''))) {
          // Facture de caisse reprise (sans commande) : en dette si non soldée
          ;(async () => {
            try {
              const { data: inv } = await supabase
                .from('invoices')
                .select('id, order_id, total_amount, paid_amount, amount_paid, status, payment_method, debt_due_date, payments(amount, status, order_id)')
                .eq('id', data.invoiceId)
                .maybeSingle()
              if (!inv || !isBillableInvoice(inv)) return
              const total = Number((inv as any).total_amount || 0)
              const remaining = Math.max(0, total - invoicePaid(inv))
              if (remaining > 0.009) {
                setEditDebtDefault({ key: String(newInvoice.id), due: (inv as any).debt_due_date || null, remaining })
              }
            } catch (e) { console.warn('Solde de la facture reprise non chargé:', e) }
          })()
        }
        setReturnToOrdersAfterSale(Boolean(data.returnToOrders))
        setReturnToPath(typeof data.returnTo === 'string' ? data.returnTo : null)
        setOrderEmployeeId(data.order_employee_id || null)
        sessionStorage.removeItem('posInvoiceData') // Clean up

        if (data.autoOpenPayment) {
          // Commande livrée : ouvrir directement la fenêtre de paiement/vente
          setShowConfirmationModal(true)
        } else {
          // Show notification
          alert(`تم تحميل ${invoiceLines.length} منتجات من الفاتورة للتعديل`)
        }
      } catch (error) {
        console.error('Error loading invoice data:', error)
        sessionStorage.removeItem('posInvoiceData')
      }
    }

    if (isEmployeeMode) {
      if (!employeeIdFromAuth) {
        navigate('/login')
        return
      }
      setOpenEmployeeId(employeeIdFromAuth)
    }

    loadProducts()
    loadCategories()
    loadClients()
    loadOnHoldInvoices()
    if (!isEmployeeMode) {
      loadEmployees()
    }
    loadWarehouses()
    loadActiveCashSessionFromStorage()
    
    // Charger les informations de l'entreprise depuis localStorage
    const savedCompanyInfo = localStorage.getItem('companyInfo')
    if (savedCompanyInfo) {
      try {
        const info = JSON.parse(savedCompanyInfo)
        setCompanyInfo(info)
      } catch (error) {
        console.error('Error loading company info:', error)
      }
    }
  }, [])

  useEffect(() => {
    if (!isEmployeeMode) return
    const addClient = searchParams.get('addClient')
    if (addClient === '1' || addClient === 'true') {
      setShowClientModal(false)
      setShowAddClientModal(true)
    }
  }, [isEmployeeMode, searchParams])

  useEffect(() => {
    if (cashSession?.id) {
      refreshCashSessionSummary(cashSession.id)
    }
  }, [cashSession?.id])

  const loadEmployees = async () => {
    try {
      const { data, error } = await supabase
        .from('employees')
        .select('id, name, status')
        .eq('status', 'active')
        .order('name')

      if (error) throw error
      setEmployees((data || []) as Employee[])
    } catch (error) {
      console.error('Error loading employees:', error)
    }
  }

  const loadWarehouses = async () => {
    try {
      const { data, error } = await supabase
        .from('warehouses')
        .select('id, name')
        .eq('is_active', true)
        .order('name')

      if (error) throw error
      setWarehouses((data || []) as Warehouse[])
      idbSet(offlineDataKey('warehouses'), data || [])
    } catch (error) {
      console.error('Error loading warehouses:', error)
      const cached = await idbGet<any[]>(offlineDataKey('warehouses'))
      if (Array.isArray(cached)) setWarehouses(cached as Warehouse[])
    }
  }

  const loadActiveCashSessionFromStorage = async () => {
    try {
      const savedSessionId = localStorage.getItem(CASH_SESSION_KEY)
      const savedEmployeeId = isEmployeeMode ? employeeIdFromAuth : localStorage.getItem(EMPLOYEE_KEY)
      const savedWarehouseId = localStorage.getItem(WAREHOUSE_KEY)

      if (!savedSessionId || !savedEmployeeId || !savedWarehouseId) {
        // Check if there's any open session for this employee
        await checkForOpenSession()
        return
      }

      const { data, error } = await supabase
        .from('cash_sessions')
        .select('*')
        .eq('id', savedSessionId)
        .maybeSingle()

      if (error) throw error

      if (!data || data.closed_at) {
        localStorage.removeItem(CASH_SESSION_KEY)
        localStorage.removeItem(EMPLOYEE_KEY)
        localStorage.removeItem(WAREHOUSE_KEY)
        // Check if there's any open session for this employee
        await checkForOpenSession()
        return
      }

      setCashSession(data as CashSession)
    } catch (error) {
      console.error('Error loading cash session:', error)
      // Sans connexion : reprendre la session gardée sur le PC
      if (isNetworkError(error) || isBrowserOffline()) {
        try {
          const savedSessionId = localStorage.getItem(CASH_SESSION_KEY)
          const cached = JSON.parse(localStorage.getItem(OFFLINE_CASH_SESSION_KEY) || 'null')
          if (cached?.id && (!savedSessionId || cached.id === savedSessionId) && !cached.closed_at) {
            setCashSession(cached as CashSession)
            return
          }
        } catch {}
      }
      // Check if there's any open session for this employee
      await checkForOpenSession()
    }
  }

  useEffect(() => {
    focusSearchInput()
  }, [])

  // Debounce search for product grid filtering (300ms) — barcode scan still instant via useEffect
  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedSearchQuery(searchQuery)
    }, 300)
    return () => clearTimeout(timer)
  }, [searchQuery])

  const checkForOpenSession = async () => {
    try {
      // In employee mode, only show sessions for the connected employee
      const baseQuery = supabase
        .from('cash_sessions')
        .select(`
          *,
          employees!cash_sessions_employee_id_fkey (
            id,
            name
          ),
          warehouses!cash_sessions_warehouse_id_fkey (
            id,
            name
          )
        `)
        .is('closed_at', null)

      const { data: openSessions, error: sessionsError } = await (isEmployeeMode && employeeIdFromAuth
        ? baseQuery.eq('employee_id', employeeIdFromAuth).order('opened_at', { ascending: false })
        : baseQuery.order('opened_at', { ascending: false }))

      if (sessionsError) throw sessionsError

      if (openSessions && openSessions.length > 0) {
        if (isEmployeeMode) {
          const latestSession = openSessions[0]
          localStorage.setItem(CASH_SESSION_KEY, latestSession.id)
          localStorage.setItem(EMPLOYEE_KEY, latestSession.employee_id)
          localStorage.setItem(WAREHOUSE_KEY, latestSession.warehouse_id)
          setCashSession(latestSession as CashSession)
          return
        }

        // Show existing open sessions
        const sessionList = openSessions.map(session => 
          `• ${session.employees?.name || 'غير معروف'} - ${session.warehouses?.name || 'غير معروف'} (مفتوح: ${new Date(session.opened_at).toLocaleTimeString('ar-MA')})`
        ).join('\n')
        
        const result = confirm(
          '📋 توجد جلسات نقدية مفتوحة:\n\n' + sessionList + '\n\n' +
          'هل تريد استخدام أحدث جلسة؟\n\n' +
          'اضغط "موافق" لاستخدام أحدث جلسة\n' +
          'اضغط "إلغاء" لفتح جلسة جديدة'
        )

        if (result) {
          // Use the most recent open session
          const latestSession = openSessions[0]
          localStorage.setItem(CASH_SESSION_KEY, latestSession.id)
          localStorage.setItem(EMPLOYEE_KEY, latestSession.employee_id)
          localStorage.setItem(WAREHOUSE_KEY, latestSession.warehouse_id)

          setCashSession(latestSession as CashSession)
          return
        }
      }

      // No open sessions or user chose to create new one
      setShowOpenCashModal(true)
    } catch (error) {
      console.error('Error checking for open sessions:', error)
      setShowOpenCashModal(true)
    }
  }

  const refreshCashSessionSummary = async (sessionId: string) => {
    try {
      const { data: sessionData, error: sessionError } = await supabase
        .from('cash_sessions')
        .select('opening_cash')
        .eq('id', sessionId)
        .single()

      if (sessionError) throw sessionError

      const openingCash = Number(sessionData?.opening_cash || 0)

      const { data: paymentsData, error: paymentsError } = await supabase
        .from('payments')
        .select('amount, payment_method, status')
        .eq('cash_session_id', sessionId)
        .in('status', ['completed', 'refunded'])

      if (paymentsError) throw paymentsError
      // Argent rendu au client : il est sorti du tiroir
      const signed = (p: any) => (p.status === 'refunded' ? -1 : 1) * Number(p.amount || 0)

      const totalCash = (paymentsData || [])
        .filter((p: any) => p.payment_method === 'cash')
        .reduce((sum: number, p: any) => sum + signed(p), 0)

      const totalCard = (paymentsData || [])
        .filter((p: any) => p.payment_method === 'card')
        .reduce((sum: number, p: any) => sum + signed(p), 0)

      const totalTransfer = (paymentsData || [])
        .filter((p: any) => p.payment_method === 'bank_transfer')
        .reduce((sum: number, p: any) => sum + signed(p), 0)

      const { data: invoicesData, error: invoicesError } = await supabase
        .from('invoices')
        .select('total_amount, amount_paid, paid_amount, payment_method, status')
        .eq('cash_session_id', sessionId)

      if (invoicesError) throw invoicesError

      const totalSales = (invoicesData || []).filter(isBillableInvoice).reduce((sum: number, inv: any) => sum + Number(inv.total_amount || 0), 0)
      // Payé selon la règle commune (avant : amount_paid prioritaire, jamais écrit par la caisse -> crédit faux)
      const totalPaid = (invoicesData || []).filter(isBillableInvoice).reduce((sum: number, inv: any) => sum + invoicePaid(inv, null), 0)
      const totalCredit = Math.max(0, totalSales - totalPaid)

      const expectedCash = openingCash + totalCash

      const summary = {
        totalSales,
        totalCash,
        totalCard,
        totalTransfer,
        totalCredit,
        expectedCash,
      }
      setCashSessionSummary(summary)
      // Renvoyé pour que la clôture utilise des chiffres FRAIS (l'état React
      // ne serait mis à jour qu'au prochain rendu).
      return summary
    } catch (error) {
      console.error('Error loading cash session summary:', error)
      return null
    }
  }

  const handleOpenCashSession = async () => {
    const effectiveEmployeeId = isEmployeeMode ? employeeIdFromAuth : openEmployeeId

    if (isEmployeeMode && employeeIdFromAuth && openEmployeeId !== employeeIdFromAuth) {
      setOpenEmployeeId(employeeIdFromAuth)
    }

    if (!effectiveEmployeeId || !openWarehouseId) {
      alert('❌ يرجى اختيار اسم الموظف و المخزن')
      return
    }

    const openingCash = Number(openingCashInput || 0)
    if (Number.isNaN(openingCash) || openingCash < 0) {
      alert('❌ مبلغ غير صالح')
      return
    }

    try {
      // Validate that employee exists (employees table ou virtual_accounts comme fallback)
      console.log('Validating employee ID:', effectiveEmployeeId, 'Mode:', isEmployeeMode ? 'employee' : 'admin')
      
      let employeeData = null
      let employeeError = null
      let actualEmployeeId = effectiveEmployeeId // Variable mutable
      
      // D'abord essayer dans la table employees
      const result = await supabase
        .from('employees')
        .select('id')
        .eq('id', effectiveEmployeeId)
        .single()
      employeeData = result.data
      employeeError = result.error
      
      // Si pas trouvé dans employees, essayer virtual_accounts (fallback)
      if (employeeError && isEmployeeMode) {
        console.log('Not found in employees, checking virtual_accounts...')
        const vaResult = await supabase
          .from('virtual_accounts')
          .select('id, employee_id')
          .eq('id', effectiveEmployeeId)
          .eq('is_active', true)
          .single()
        
        if (!vaResult.error && vaResult.data) {
          console.log('Found in virtual_accounts, using as valid employee')
          employeeData = vaResult.data
          employeeError = null
          
          // Utiliser le vrai employee_id pour la création de session
          if (vaResult.data.employee_id) {
            actualEmployeeId = vaResult.data.employee_id
            console.log('Using real employee_id for cash session:', actualEmployeeId)
          }
        }
      }

      console.log('Employee validation result:', { data: employeeData, error: employeeError })

      if (employeeError || !employeeData) {
        console.log('Employee not found, cleaning localStorage and redirecting...')
        alert('❌ بيانات الموظف غير صحيحة. سيتم إعادة توجيهك لصفحة تسجيل الدخول.')
        
        // Nettoyer complètement le localStorage
        localStorage.removeItem('employee_id')
        localStorage.removeItem('employee_name')
        localStorage.removeItem('employee_role')
        localStorage.removeItem('employee_phone')
        localStorage.removeItem('virtual_account_id')
        localStorage.removeItem('active_profile')
        localStorage.removeItem('last_route')
        
        // Rediriger vers la page de login principale
        window.location.href = '/login'
        return
      }

      // First check if employee already has an open session
      const { data: existingSession, error: checkError } = await supabase
        .from('cash_sessions')
        .select('*')
        .eq('employee_id', actualEmployeeId)
        .eq('warehouse_id', openWarehouseId)
        .is('closed_at', null)
        .maybeSingle()

      if (checkError && checkError.code !== 'PGRST116') {
        throw checkError
      }

      if (existingSession) {
        // Employee already has an open session, use it
        localStorage.setItem(EMPLOYEE_KEY, effectiveEmployeeId)
        localStorage.setItem(WAREHOUSE_KEY, openWarehouseId)

        setCashSession(existingSession as CashSession)
        setShowOpenCashModal(false)
        setOpeningCashInput('')
        if (!isEmployeeMode) {
          setOpenEmployeeId('')
        }
        setOpenWarehouseId('')
        
        alert('✅ تم العثور على جلسة نقدية مفتوحة')
        return
      }

      // Create new session
      const { data, error } = await supabase
        .from('cash_sessions')
        .insert({
          employee_id: actualEmployeeId,
          warehouse_id: openWarehouseId,
          opening_cash: openingCash,
          opened_at: new Date().toISOString(),
        })
        .select()
        .single()

      if (error) throw error

      localStorage.setItem(CASH_SESSION_KEY, data.id)
      localStorage.setItem(EMPLOYEE_KEY, effectiveEmployeeId)
      localStorage.setItem(WAREHOUSE_KEY, openWarehouseId)

      setCashSession(data as CashSession)
      setShowOpenCashModal(false)
      setOpeningCashInput('')
      if (!isEmployeeMode) {
        setOpenEmployeeId('')
      }
      setOpenWarehouseId('')
    } catch (error: any) {
      console.error('Error opening cash session:', error)
      if (error?.code === '23505') {
        alert('❌ هذا الموظف لديه جلسة مفتوحة بالفعل')
        return
      }
      alert('❌ حدث خطأ: ' + (error?.message || 'خطأ غير معروف'))
    }
  }

  const handleCloseCashSession = async () => {
    if (!cashSession) return

    const declaredCash = Number(closingCashInput || 0)
    if (Number.isNaN(declaredCash) || declaredCash < 0) {
      alert('❌ مبلغ غير صالح')
      return
    }

    // Recalculer le résumé depuis la base juste avant de clôturer : d'autres
    // ventes / encaissements ont pu avoir lieu depuis l'affichage.
    const freshSummary = (await refreshCashSessionSummary(cashSession.id)) || cashSessionSummary
    if (Math.abs(freshSummary.expectedCash - cashSessionSummary.expectedCash) > 0.009) {
      alert(`ℹ️ تم تحديث ملخص الجلسة: المبلغ النقدي المتوقع أصبح ${freshSummary.expectedCash.toFixed(2)} MAD.\nيرجى التحقق ثم إعادة الإغلاق.`)
      return
    }

    const difference = declaredCash - freshSummary.expectedCash
    if (difference !== 0 && !closingNoteInput.trim()) {
      alert('❌ يجب إضافة ملاحظة إذا كان هناك فرق')
      return
    }

    try {
      const { error: closeError } = await supabase
        .from('cash_sessions')
        .update({
          closed_at: new Date().toISOString(),
          closing_cash_declared: declaredCash,
          closing_note: closingNoteInput.trim() || null,
        })
        .eq('id', cashSession.id)

      if (closeError) throw closeError

      const { error: reportError } = await supabase
        .from('cash_session_reports')
        .insert({
          session_id: cashSession.id,
          total_sales: freshSummary.totalSales,
          total_cash: freshSummary.totalCash,
          total_card: freshSummary.totalCard,
          total_transfer: freshSummary.totalTransfer,
          total_credit: freshSummary.totalCredit,
          expected_cash: freshSummary.expectedCash,
          declared_cash: declaredCash,
          difference,
        })

      if (reportError) throw reportError

      localStorage.removeItem(CASH_SESSION_KEY)
      localStorage.removeItem(EMPLOYEE_KEY)
      localStorage.removeItem(WAREHOUSE_KEY)

      setCashSession(null)
      setShowCloseCashModal(false)
      setClosingCashInput('')
      setClosingNoteInput('')
      setShowOpenCashModal(true)
    } catch (error) {
      console.error('Error closing cash session:', error)
      alert('❌ حدث خطأ')
    }
  }

  const productsLoadSeqRef = useRef(0)
  const loadProducts = async (forceRefresh = false) => {
    // Heure prise AVANT la lecture : un produit modifié pendant le chargement
    // rend ce cache périmé. Et une lecture ancienne n'écrase pas une plus récente.
    const startedAt = Date.now()
    const seq = ++productsLoadSeqRef.current
    try {
      console.time('⏱️ POS loadProducts total')

      const warehouseForStock = cashSession?.warehouse_id || localStorage.getItem(WAREHOUSE_KEY)
      const orgId = getCurrentOrgId() || 'unknown'
      const cacheKey = `${PRODUCTS_CACHE_KEY_PREFIX}:${orgId}:${warehouseForStock || 'all'}`

      if (!forceRefresh) {
        try {
          const rawCache = sessionStorage.getItem(cacheKey)
          if (rawCache) {
            const parsed = JSON.parse(rawCache) as {
              ts?: number
              products?: Product[]
              packagingByPrimaryId?: Record<string, PackagingVariant[]>
              packagingFlat?: PackagingVariant[]
            }
            const isValid =
              isProductCacheFresh(parsed?.ts, PRODUCTS_CACHE_TTL_MS) &&
              Array.isArray(parsed?.products)
            // Cache plus ancien que 2 min mais sans modification de produit
            // depuis : affiché TOUT DE SUITE, puis rafraîchi en arrière-plan
            // (avant, la caisse attendait le rechargement complet du catalogue).
            const usable = Array.isArray(parsed?.products) && Number(parsed?.ts || 0) >= productsChangedAt()

            if (usable) {
              setProducts(parsed.products || [])
              setPackagingVariantsByPrimaryId(parsed.packagingByPrimaryId || {})
              setPackagingVariantsFlat(parsed.packagingFlat || [])
              if (isValid) return
            }
          }
        } catch (cacheError) {
          console.warn('POS products cache parse error, ignoring cache:', cacheError)
        }
        // Copie gardée sur le PC (survit à la fermeture) : affichée tout de suite
        // si l'onglet n'a rien en mémoire ; seule source sans connexion.
        try {
          if (!sessionStorage.getItem(cacheKey)) {
            const persisted = await idbGet<any>(cacheKey)
            if (persisted && Array.isArray(persisted.products) && persisted.products.length > 0) {
              setProducts(persisted.products)
              setPackagingVariantsByPrimaryId(persisted.packagingByPrimaryId || {})
              setPackagingVariantsFlat(persisted.packagingFlat || [])
              if (isBrowserOffline()) return
            }
          }
        } catch {}
      }

      // Helper: batch .in() queries in PARALLEL — keep batch small to avoid URL length limit
      const BATCH_SIZE = 300
      const batchInParallel = async (
        table: string,
        select: string,
        column: string,
        ids: string[],
        extraFilters?: (q: any) => any,
        chunkSize = BATCH_SIZE,
      ) => {
        const chunks: string[][] = []
        for (let i = 0; i < ids.length; i += chunkSize) {
          chunks.push(ids.slice(i, i + chunkSize))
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

      // Performance : avant, produits (par pages de 1000), variantes primaires,
      // stock puis emballages étaient chargés L'UN APRÈS L'AUTRE, et les pages
      // de produits aussi. Tout part maintenant en parallèle : 1re page avec le
      // nombre total, puis les pages restantes en même temps.
      const fetchAllPagesParallel = async (
        table: string,
        columns: string,
        applyFilters: (q: any) => any,
        orderCols: string[],
        pageSize: number,
      ): Promise<any[]> => {
        const pageQuery = (from: number) => {
          let q = applyFilters(supabase.from(table).select(columns))
          for (const col of orderCols) q = q.order(col)
          return q.range(from, from + pageSize - 1)
        }
        // Nombre total (requête « head », sans données) pour lancer toutes les pages ensemble
        const countRes = await applyFilters(supabase.from(table).select('id', { count: 'exact', head: true }))
        const total = countRes?.error ? null : (typeof countRes?.count === 'number' ? countRes.count : null)
        if (total == null) {
          // Nombre inconnu : page par page (ancien comportement)
          const rows: any[] = []
          for (let from = 0; ; from += pageSize) {
            const r = await pageQuery(from)
            if (r.error) throw r.error
            rows.push(...(r.data || []))
            if ((r.data || []).length < pageSize) break
          }
          return rows
        }
        const starts: number[] = []
        for (let from = 0; from < Math.max(total, 1); from += pageSize) starts.push(from)
        const pages = await Promise.all(starts.map(pageQuery))
        const rows: any[] = []
        for (const r of pages) {
          if (r.error) throw r.error
          rows.push(...(r.data || []))
        }
        return rows
      }

      console.time('⏱️ fetch catalogue (parallel)')
      const [allProducts, primaryVariants, stockRows, productVariantRows] = await Promise.all([
        fetchAllPagesParallel(
          'products',
          'id, name_ar, sku, category_id, image_url, stock, price_a, price_b, price_c, price_d, price_e, cost_price',
          q => q.eq('is_active', true),
          ['name_ar', 'id'],
          1000,
        ),
        fetchAllPagesParallel(
          'product_primary_variants',
          'id, product_id, variant_name, barcode, price_a, price_b, price_c, price_d, price_e, is_active, is_default',
          q => q.eq('is_active', true),
          ['id'],
          1000,
        ),
        // Stock unifié : warehouse_stock (tous dépôts) ; en cas d'erreur : products.stock
        fetchAllPagesParallel(
          'warehouse_stock',
          'product_id, quantity',
          q => q,
          ['id'],
          2000,
        ).catch((stockError: any) => {
          console.warn('Stock query failed, fallback to base product stock:', stockError)
          return [] as any[]
        }),
        // Emballages (carton/paquet/sac...) avec leur prix d'achat
        fetchAllPagesParallel(
          'product_variants',
          'id, product_id, primary_variant_id, unit_type, quantity_contained, base_factor, barcode, purchase_price, price_a, price_b, price_c, price_d, price_e, is_active',
          q => q.eq('is_active', true),
          ['id'],
          1000,
        ).catch((variantsError: any) => {
          console.warn('product_variants query failed, packaging variants unavailable:', variantsError)
          return [] as any[]
        }),
      ])
      console.timeEnd('⏱️ fetch catalogue (parallel)')
      console.log(`📦 ${allProducts.length} products fetched`)

      if (seq !== productsLoadSeqRef.current) return
      const productIds = allProducts.map(p => p.id)
      if (productIds.length === 0) {
        setProducts([])
        setPackagingVariantsByPrimaryId({})
        setPackagingVariantsFlat([])
        return
      }

      const packagingFlat: PackagingVariant[] = productVariantRows.map((v: any) => ({
        id: v.id,
        product_id: v.product_id,
        primary_variant_id: v.primary_variant_id,
        unit_type: normalizeUnitType(v.unit_type),
        quantity_contained: Number(v.quantity_contained || 0),
        base_factor: Number(v.base_factor || 0) > 0 ? Number(v.base_factor) : null,
        barcode: v.barcode || undefined,
        price_a: Number(v.price_a || 0),
        price_b: Number(v.price_b || 0),
        price_c: Number(v.price_c || 0),
        price_d: Number(v.price_d || 0),
        price_e: Number(v.price_e || 0),
        purchase_price: Number(v.purchase_price || 0),
      }))
      const packagingByPrimaryId: Record<string, PackagingVariant[]> = {}
      packagingFlat.forEach(pv => {
        if (!pv.primary_variant_id) return
        if (!packagingByPrimaryId[pv.primary_variant_id]) packagingByPrimaryId[pv.primary_variant_id] = []
        packagingByPrimaryId[pv.primary_variant_id].push(pv)
      })

      setPackagingVariantsFlat(packagingFlat)

      // Stock par PRODUIT (somme des dépôts) — même chiffre que les pages
      // Stock et Produits. Les variantes d'un produit partagent ce stock.
      const stockMap = new Map<string, number>()
      ;(stockRows || []).forEach((row: any) => {
        const key = String(row.product_id)
        stockMap.set(key, (stockMap.get(key) || 0) + (Number(row.quantity || 0) || 0))
      })

      const productsById = new Map<string, any>()
      ;(allProducts || []).forEach(p => productsById.set(p.id, p))

      // Dédoublonnage des variantes primaires.
      // Deux variantes primaires d'un même produit qui partagent le même code-barres
      // désignent le même article scannable → on n'en garde qu'une (la variante par
      // défaut en priorité) pour éviter les cartes en double dans la caisse.
      // Quand le code-barres est vide, on retombe sur l'ancien critère (nom de variante)
      // pour ne pas fusionner des variantes réellement distinctes mais sans code-barres.
      // Une ligne rattachée à une autre ligne active du produit (carton, وحدة,
      // kilo…) est une UNITÉ DE VENTE de cette ligne, pas un article : elle ne
      // doit pas apparaître comme une carte de plus dans la caisse.
      const activePrimaryIds = new Set((primaryVariants || []).map((pv: any) => String(pv.id)))
      const parentOf = new Map<string, string>()
      ;(productVariantRows || []).forEach((v: any) => {
        if (v.primary_variant_id && String(v.primary_variant_id) !== String(v.id)) parentOf.set(String(v.id), String(v.primary_variant_id))
      })
      const dedupMap = new Map<string, any>()
      ;(primaryVariants || [])
        .filter((pv: any) => productsById.has(pv.product_id))
        .filter((pv: any) => !activePrimaryIds.has(parentOf.get(String(pv.id)) || ''))
        .forEach((pv: any) => {
          const normalizedVariant = String(pv.variant_name || '').trim().toLowerCase()
          const normalizedBarcode = String(pv.barcode || '').trim()
          const key = normalizedBarcode
            ? `bc:${String(pv.product_id)}:${normalizedBarcode}`
            : `nv:${String(pv.product_id)}:${normalizedVariant}`
          const existing = dedupMap.get(key)
          // En cas de conflit on privilégie la variante marquée par défaut.
          if (!existing || (!existing.is_default && pv.is_default)) {
            dedupMap.set(key, pv)
          }
        })
      const { cards: dedupedPrimaryVariants, extraUnits } = singleCardPerProduct(
        Array.from(dedupMap.values()),
        packagingFlat,
        id => productsById.get(id),
      )
      extraUnits.forEach((units, mainId) => { packagingByPrimaryId[mainId] = units })
      setPackagingVariantsByPrimaryId(packagingByPrimaryId)

      // Products WITH primary variants
      const productIdsWithPV = new Set(dedupedPrimaryVariants.map((pv: any) => pv.product_id))

      const enrichedFromPV: Product[] = dedupedPrimaryVariants.map((pv: any) => {
        const base = productsById.get(pv.product_id)
        const suffix = !isPlainUnitName(pv.variant_name) ? ` - ${pv.variant_name}` : ''
        const name = `${base?.name_ar || ''}${suffix}`
        const stockKey = String(pv.product_id)
        return {
          id: pv.product_id,
          primary_variant_id: pv.id,
          name_ar: name,
          price_a: Number(pv.price_a || 0) || Number(base?.price_a || 0),
          price_b: Number(pv.price_b || 0) || Number(base?.price_b || 0),
          price_c: Number(pv.price_c || 0) || Number(base?.price_c || 0),
          price_d: Number(pv.price_d || 0) || Number(base?.price_d || 0),
          price_e: Number(pv.price_e || 0) || Number(base?.price_e || 0),
          cost_price: Number(base?.cost_price || 0),
          // `has` et non `||` : un stock à 0 est une vraie valeur (rupture). Avec
          // `||`, un 0 retombait sur products.stock et le produit paraissait dispo.
          stock: Math.max(0, Number(stockMap.has(stockKey) ? stockMap.get(stockKey) : (base?.stock || 0)) || 0),
          barcode: pv.barcode || undefined,
          category_id: base?.category_id,
          image_url: base?.image_url,
        }
      })

      // Products WITHOUT primary variants (e.g. imported from Excel) — fallback using base product data
      const productsWithoutPV: Product[] = allProducts
        .filter(p => !productIdsWithPV.has(p.id))
        .map(p => ({
          id: p.id,
          primary_variant_id: '',
          name_ar: p.name_ar || '',
          price_a: Number(p.price_a || 0),
          price_b: Number(p.price_b || 0),
          price_c: Number(p.price_c || 0),
          price_d: Number(p.price_d || 0),
          price_e: Number(p.price_e || 0),
          cost_price: Number(p.cost_price || 0),
          stock: Math.max(0, Number(stockMap.has(String(p.id)) ? stockMap.get(String(p.id)) : (p.stock || 0)) || 0),
          barcode: p.sku || undefined,
          category_id: p.category_id,
          image_url: p.image_url,
        }))

      const nextProducts = [...enrichedFromPV, ...productsWithoutPV]
      setProducts(nextProducts)
      try {
        sessionStorage.setItem(
          cacheKey,
          JSON.stringify({ ts: startedAt, products: nextProducts, packagingByPrimaryId, packagingFlat })
        )
      } catch (cacheWriteError) {
        console.warn('POS products cache write error:', cacheWriteError)
      }
      idbSet(cacheKey, { ts: startedAt, products: nextProducts, packagingByPrimaryId, packagingFlat })
      console.timeEnd('⏱️ POS loadProducts total')
    } catch (error) {
      console.error('Error loading products:', error)
      // Sans connexion : catalogue gardé sur le PC (sinon la caisse restait vide)
      try {
        const warehouseForStock = cashSession?.warehouse_id || localStorage.getItem(WAREHOUSE_KEY)
        const cacheKey = `${PRODUCTS_CACHE_KEY_PREFIX}:${getCurrentOrgId() || 'unknown'}:${warehouseForStock || 'all'}`
        const persisted = await idbGet<any>(cacheKey)
        if (persisted && Array.isArray(persisted.products)) {
          setProducts(persisted.products)
          setPackagingVariantsByPrimaryId(persisted.packagingByPrimaryId || {})
          setPackagingVariantsFlat(persisted.packagingFlat || [])
          return
        }
      } catch {}
      setProducts((prev: any[]) => (prev.length > 0 ? prev : []))
    }
  }

  const loadCategories = async () => {
    try {
      let data: any[] | null = null
      let error: any = null

      const attempt = await supabase
        .from('product_categories')
        .select('id, name_ar')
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
          .select('id, name_ar')
          .order('name_ar')

        data = fallback.data as any[]
        error = fallback.error
      }

      if (error) throw error
      setCategories((data || []) as Category[])
      idbSet(offlineDataKey('categories'), data || [])
    } catch (error) {
      console.error('Error loading categories:', error)
      const cached = await idbGet<any[]>(offlineDataKey('categories'))
      setCategories(Array.isArray(cached) ? (cached as Category[]) : [])
    }
  }

  const loadClients = async () => {
    try {
      console.log('🔍 Chargement des clients...')
      // Clients du dernier passage affichés tout de suite, puis rafraîchis
      const clientsCacheKey = `${isEmployeeMode ? 'employee_' : ''}pos_clients_cache:${getCurrentOrgId() || 'unknown'}`
      try {
        const cached = JSON.parse(sessionStorage.getItem(clientsCacheKey) || 'null')
        if (Array.isArray(cached) && cached.length > 0) setClients((prev: any[]) => (prev.length > 0 ? prev : cached))
      } catch {}

      const { data, error } = await supabase
        .from('clients')
        .select('*')

      if (error) {
        console.warn('Error loading clients:', error)
        const cached = await idbGet<any[]>(offlineDataKey('clients'))
        if (Array.isArray(cached) && cached.length > 0) setClients((prev: any[]) => (prev.length > 0 ? prev : cached))
      } else {
        console.log(`${data?.length || 0} clients chargés`)
        setClients(data || [])
        try { sessionStorage.setItem(clientsCacheKey, JSON.stringify(data || [])) } catch {}
        idbSet(offlineDataKey('clients'), data || [])
      }
    } catch (error) {
      console.error('❌ Exception loading clients:', error)
      // Sans connexion : clients gardés sur le PC
      const cached = await idbGet<any[]>(offlineDataKey('clients'))
      setClients(Array.isArray(cached) ? cached : [])
    }
  }

  // Filtrer les clients selon la recherche (normalisation arabe incluse)
  const filteredClients = useMemo(() => {
    if (!clientSearchQuery.trim()) return clients

    const query = normalizeSearch(clientSearchQuery)
    return clients.filter(client =>
      searchMatches(query, client.company_name_ar, client.company_name_en, client.name_ar, client.name, client.contact_person_name, client.contact_person_email, client.contact_person_phone, client.address, client.city)
    )
  }, [clients, clientSearchQuery])

  // ---- Mémoire des prix par client (point 12 de la checklist) -------------
  const clientPriceKey = (productId: string, primaryVariantId?: string | null, unitType?: string | null) =>
    `${productId}|${primaryVariantId || ''}|${unitType || 'unit'}`

  // Charge le dernier prix unitaire payé par ce client pour chaque produit /
  // variante / unité, à partir de ses ventes les plus récentes. Les cadeaux et
  // les prix nuls sont ignorés. Renvoie la table (aussi mise dans le ref).
  const loadClientLastPrices = async (clientId: string | null | undefined): Promise<Record<string, number>> => {
    if (!clientId) {
      clientLastPricesRef.current = { clientId: null, prices: {}, byKey: {} }
      setClientPriceHistory({ clientId: null, byKey: {} })
      return {}
    }
    if (clientLastPricesRef.current.clientId === clientId) return clientLastPricesRef.current.prices
    const prices: Record<string, number> = {}
    const byKey: Record<string, Array<{ price: number; date: string | null; invoiceId: string; invoiceNumber: string }>> = {}
    try {
      const { data, error } = await supabase
        .from('invoices')
        .select('id, invoice_number, invoice_date, items, created_at, status')
        .eq('client_id', clientId)
        .order('created_at', { ascending: false })
        .limit(150)
      if (error) throw error
      for (const inv of data || []) {
        const row: any = inv
        if (row.status === 'cancelled') continue
        const seenInInvoice = new Set<string>()
        for (const it of (row.items || []) as any[]) {
          if (!it?.product_id || it.is_gift || Number(it.quantity) < 0) continue
          const price = Number(it.unit_price || 0)
          if (!(price > 0)) continue
          const key = clientPriceKey(it.product_id, it.primary_variant_id, it.unit_type)
          // Factures triées de la plus récente à la plus ancienne : la première
          // occurrence rencontrée est le dernier prix pratiqué.
          if (prices[key] === undefined) prices[key] = price
          // Jusqu'à 3 ventes précédentes par produit (une par facture)
          if (seenInInvoice.has(key)) continue
          seenInInvoice.add(key)
          const list = byKey[key] || (byKey[key] = [])
          if (list.length < 3) {
            list.push({ price, date: row.invoice_date || row.created_at || null, invoiceId: String(row.id), invoiceNumber: row.invoice_number || '' })
          }
        }
      }
    } catch (e) {
      console.warn('Chargement des derniers prix du client impossible:', e)
    }
    clientLastPricesRef.current = { clientId, prices, byKey }
    setClientPriceHistory({ clientId, byKey })
    return prices
  }

  // Fiche au kilo (gros) et à la pièce (détail) : d'anciennes ventes au kilo sont
  // enregistrées en « pièce ». Leur prix compte pour le kilo, jamais pour un sac.
  const clientHitsFor = (byKey: ClientPriceHits, productId: string, primaryVariantId?: string | null, unitType?: string | null) => {
    const unit = normalizeUnitType(unitType)
    const own = byKey[clientPriceKey(productId, primaryVariantId, unitType)] || []
    const mix = mixedPricingFor(primaryVariantId, productId)
    if (!mix) return own
    if (unit === 'unit') return own.filter(h => !isBulkPrice(mix, h.price))
    if (unit !== mix.bulk) return own
    const asPiece = byKey[clientPriceKey(productId, primaryVariantId, 'unit')] || []
    return [...own, ...asPiece]
      .filter(h => isBulkPrice(mix, h.price))
      .sort((a, b) => new Date(b.date || 0).getTime() - new Date(a.date || 0).getTime())
  }

  const rememberedPriceFor = (productId: string, primaryVariantId?: string | null, unitType?: string | null): number | undefined => {
    const mem = clientLastPricesRef.current
    if (!mixedPricingFor(primaryVariantId, productId)) return mem.prices[clientPriceKey(productId, primaryVariantId, unitType)]
    return clientHitsFor(mem.byKey, productId, primaryVariantId, unitType)[0]?.price
  }

  const getRememberedClientPrice = (productId: string, primaryVariantId?: string | null, unitType?: string | null) => {
    const mem = clientLastPricesRef.current
    if (!selectedClient?.id || mem.clientId !== selectedClient.id) return undefined
    return rememberedPriceFor(productId, primaryVariantId, unitType)
  }

  // Dernière vente de ce produit (même unité) à ce client, hors facture en cours
  // de reprise (sinon on afficherait son propre prix).
  // Retour possible seulement pour une vente déjà enregistrée qui a sorti la
  // marchandise (vente de caisse ou commande livrée), jamais pour une nouvelle vente.
  const loadReturnInfo = async (invoiceId: string) => {
    try {
      const { invoice, lines } = await loadReturnableInvoice(invoiceId)
      if (['draft', 'cancelled', 'canceled'].includes(String(invoice.status || ''))) return null
      if (!invoice.cash_session_id) {
        if (!invoice.order_id) return null
        const { data: ord } = await supabase.from('orders').select('status').eq('id', invoice.order_id).maybeSingle()
        if (!isSoldStatus((ord as any)?.status)) return null
      }
      const returned: Record<string, number> = {}
      for (const l of lines) returned[l.key] = l.already_returned
      return { invoiceId, returned, paid: invoicePaid(invoice), total: Number(invoice.total_amount || 0) }
    } catch (e) {
      console.warn('Retours de la vente non chargés:', e)
      return null
    }
  }
  const editedSaleId = currentInvoice?.is_edit && isSavedInvoiceId(currentInvoice.id) ? String(currentInvoice.id) : ''
  useEffect(() => {
    if (!editedSaleId) { setReturnInfo(null); return }
    let cancelled = false
    loadReturnInfo(editedSaleId).then(info => {
      if (!cancelled) setReturnInfo(info ? { invoiceId: info.invoiceId, returned: info.returned } : null)
    })
    return () => { cancelled = true }
  }, [editedSaleId])

  const afterLineReturn = async (r: { returnNumber: string }) => {
    setReturnLineKeyOpen(null)
    const info = editedSaleId ? await loadReturnInfo(editedSaleId) : null
    if (info) {
      setReturnInfo({ invoiceId: info.invoiceId, returned: info.returned })
      // Le retour a pu réduire la dette : la caisse repart du montant payé à jour
      setCurrentInvoice(prev => {
        if (!prev || String(prev.id) !== info.invoiceId) return prev
        const paid = Math.min(info.paid, Number(prev.total_amount || 0))
        setPaidAmount(paid)
        return { ...prev, paid_amount: paid, remaining_amount: Number(prev.total_amount || 0) - paid }
      })
    }
    alert(`✅ تم الإرجاع ${r.returnNumber}\nالسلعة رجعت إلى المخزون. الفاتورة نفسها لا تتغير، والإرجاع مسجل في صفحة المرتجعات.`)
  }

  const lastClientSaleFor = (line: InvoiceLine) => {
    if (!selectedClient?.id || clientPriceHistory.clientId !== selectedClient.id) return null
    const hits = clientHitsFor(clientPriceHistory.byKey, line.product_id, (line as any).primary_variant_id, line.unit_type)
    const currentId = String(currentInvoice?.id || '')
    return hits.find(h => h.invoiceId !== currentId) || null
  }

  // Clic sur « آخر ثمن » : appliquer ce prix à la ligne (prix verrouillé, comme
  // une saisie manuelle : il ne sera plus recalculé au changement de client).
  const applyLastClientPrice = (lineId: string, price: number) => {
    if (!currentInvoice) return
    const line = currentInvoice.lines.find(l => l.id === lineId)
    if (!line || line.deleted || line.is_gift) return
    line.unit_price = price
    line.original_unit_price = price
    line.price_locked = true
    line.total = calculateLineTotal(line)
    recalcInvoiceTotals(currentInvoice)
    setCurrentInvoice({ ...currentInvoice })
  }

  // Quel que soit le chemin de sélection du client (liste, brouillon, facture
  // reprise...), précharger ses derniers prix pour les prochains ajouts.
  useEffect(() => {
    loadClientLastPrices(selectedClient?.id || null)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedClient?.id])

  const handleSelectClient = async (client: any) => {
    setSelectedClient(client)

    if (currentInvoice) {
      await loadClientLastPrices(client?.id)
      const newTier = (client.subscription_tier || '').trim().toUpperCase()
      const getFirstNz = (arr: number[]) => arr.find(p => Number(p) > 0) || 0
      const tierPrice = (prod: any, tier: string): number => {
        switch (tier) {
          case 'A': return getFirstNz([prod.price_a, prod.price_b, prod.price_c, prod.price_d, prod.price_e])
          case 'B': return getFirstNz([prod.price_b, prod.price_a, prod.price_c, prod.price_d, prod.price_e])
          case 'C': return getFirstNz([prod.price_c, prod.price_a, prod.price_b, prod.price_d, prod.price_e])
          case 'D': return getFirstNz([prod.price_d, prod.price_a, prod.price_b, prod.price_c, prod.price_e])
          default:  return getFirstNz([prod.price_e, prod.price_a, prod.price_b, prod.price_c, prod.price_d])
        }
      }

      currentInvoice.client_id = client.id
      currentInvoice.client_name = client.company_name_ar || client.company_name_en || client.name || 'زبون'

      currentInvoice.lines.forEach(line => {
        if (line.deleted || line.is_gift) return
        // Prix saisi à la main ou niveau forcé : on le conserve (point 13).
        if (line.price_locked) return
        if (line.pricing_tier && line.pricing_tier !== 'auto') return

        // Dernier prix pratiqué pour ce client en priorité (point 12).
        // Ligne juste ajoutée (quantité 1) d'une fiche kilo / pièce : elle passe à
        // l'unité du nouveau client. Une quantité déjà saisie garde son unité.
        const mix = mixedPricingFor(line.primary_variant_id, line.product_id)
        if (mix && !line.from_saved && Number(line.quantity) === 1 && ['unit', mix.bulk].includes(normalizeUnitType(line.unit_type))) {
          line.unit_type = usesPiecePrice(client) && !alwaysBulk(mix) ? 'unit' : mix.bulk
        }
        const rememberedPrice = rememberedPriceFor(line.product_id, line.primary_variant_id, line.unit_type)
        if (rememberedPrice && rememberedPrice > 0) {
          line.unit_price = rememberedPrice
          line.original_unit_price = rememberedPrice
          line.total = calculateLineTotal(line)
          return
        }

        // Ancien ticket fait avec une carte en double, masquée depuis : elle avait ses
        // propres prix (sac entier à 30, pas le kilo à 6,50). Son prix enregistré reste.
        if (line.from_saved && line.primary_variant_id && !products.some(p => p.primary_variant_id === line.primary_variant_id)) return

        const prod = (line.primary_variant_id
          ? products.find(p => p.primary_variant_id === line.primary_variant_id)
          : null) || products.find(p => p.id === line.product_id)
        if (!prod) return

        const unitPricing = getPricingForPrimaryAndUnitType(line.primary_variant_id, line.unit_type || 'unit', line.product_id)
        const newPrice = tierPrice({ ...prod, ...unitPricing }, newTier) || line.unit_price
        line.unit_price = newPrice
        line.original_unit_price = newPrice
        line.total = calculateLineTotal(line)
      })

      recalcInvoiceTotals(currentInvoice)
      if (currentInvoice.status === 'paid') currentInvoice.paid_amount = currentInvoice.total_amount
      currentInvoice.paid_amount = Math.min(Number(currentInvoice.paid_amount) || 0, currentInvoice.total_amount)
      currentInvoice.remaining_amount = currentInvoice.total_amount - currentInvoice.paid_amount
      setCurrentInvoice({ ...currentInvoice })
      setPaidAmount(currentInvoice.paid_amount)
    }

    setShowClientModal(false)
    setClientSearchQuery('')
  }

  const loadOnHoldInvoices = async () => {
    try {
      console.log('🔍 Chargement des factures en attente...')
      const baseQuery = supabase
        .from('invoices')
        .select('*')
        // Seulement les tickets en attente : la liste montrait les 10 dernières
        // factures, ventes comprises, et les remettre en attente les doublait.
        .eq('status', 'draft')
        .is('cash_session_id', null)
        .is('order_id', null)

      const { data, error } = await (isEmployeeMode && employeeIdFromAuth
        ? baseQuery.eq('employee_id', employeeIdFromAuth).order('created_at', { ascending: false }).limit(10)
        : baseQuery.order('created_at', { ascending: false }).limit(10)) // Limit to recent invoices

      if (error) {
        console.error('Error loading on hold invoices:', error)
        return
      }
      
      // Convert items from JSON to InvoiceLine format
      const processedData = (data || []).map(invoice => ({
        ...invoice,
        // Montant vide en base : la caisse s'arrêtait (écran blanc) à la reprise
        subtotal: Number(invoice.subtotal ?? invoice.total_amount ?? 0),
        total_amount: Number(invoice.total_amount || 0),
        paid_amount: Number(invoice.paid_amount || 0),
        remaining_amount: Number(invoice.remaining_amount ?? (Number(invoice.total_amount || 0) - Number(invoice.paid_amount || 0))),
        lines: (invoice.items || []).map((item: any, index: number) => ({
          id: `line-${index}-${Date.now()}`,
          product_id: item.product_id,
          primary_variant_id: item.primary_variant_id || '',
          product_name_ar: item.product_name,
          quantity: item.quantity,
          unit_price: item.unit_price,
          total: item.total,
          unit_type: item.unit_type || 'unit',
          pricing_tier: item.pricing_tier || undefined,
          added_at: item.added_at || null,
          deleted: false,
          image_url: undefined
        }))
      }))
      
      console.log('📋 Factures en attente récupérées:', processedData?.length || 0)
      console.log('📦 Détails produits:', processedData.map(inv => ({
        id: inv.id,
        client: inv.client_name,
        items: inv.items?.length || 0,
        lines: inv.lines?.length || 0,
        total: inv.total_amount
      })))
      
      setOnHoldInvoices(processedData)
    } catch (error) {
      console.error('❌ Exception loading on hold invoices:', error)
      setOnHoldInvoices([])
    }
  }

  const handleBarcodeSearch = () => {
    if (!searchQuery.trim()) return

    const normalizedSearch = searchQuery.trim().replace(/[\s-]/g, '') // Remove spaces and dashes
    console.log('🔍 Recherche pour:', searchQuery.trim(), '→ normalisé:', normalizedSearch)
    console.log('📦 Produits disponibles:', products.map(p => ({
      name: p.name_ar,
      barcode: p.barcode,
      hasBarcode: !!p.barcode
    })))
    
    const exactPrimaryBarcodeMatch = products.find(p => {
      if (!p.barcode) return false
      const normalizedBarcode = p.barcode.replace(/[\s-]/g, '')
      return normalizedBarcode === normalizedSearch
    })

    const exactPackagingBarcodeMatch = packagingVariantsFlat.find(v => {
      if (!v.barcode) return false
      const normalizedBarcode = String(v.barcode).replace(/[\s-]/g, '')
      return normalizedBarcode === normalizedSearch
    })
    console.log('🎯 Exact barcode match:', exactPrimaryBarcodeMatch?.name_ar)

    if (exactPrimaryBarcodeMatch) {
      addToInvoice(exactPrimaryBarcodeMatch, { unitType: 'unit' })
      setSearchQuery('')
      focusSearchInput()
      return
    }

    if (exactPackagingBarcodeMatch) {
      const p = (products.find(x => x.primary_variant_id === exactPackagingBarcodeMatch.primary_variant_id) || products.find(x => x.id === exactPackagingBarcodeMatch.product_id))
      if (p) {
        addToInvoice(p, { unitType: exactPackagingBarcodeMatch.unit_type })
        setSearchQuery('')
        focusSearchInput()
        return
      }
    }

    // If no exact match, search for partial barcode match (normalized)
    const partialPrimaryBarcodeMatch = products.find(p => {
      if (!p.barcode) return false
      const normalizedBarcode = p.barcode.replace(/[\s-]/g, '')
      return normalizedBarcode.includes(normalizedSearch) || normalizedSearch.includes(normalizedBarcode)
    })
    console.log('🔍 Partial barcode match:', partialPrimaryBarcodeMatch?.name_ar)

    const partialPackagingBarcodeMatch = packagingVariantsFlat.find(v => {
      if (!v.barcode) return false
      const normalizedBarcode = String(v.barcode).replace(/[\s-]/g, '')
      return normalizedBarcode.includes(normalizedSearch) || normalizedSearch.includes(normalizedBarcode)
    })

    if (partialPrimaryBarcodeMatch) {
      addToInvoice(partialPrimaryBarcodeMatch, { unitType: 'unit' })
      setSearchQuery('') // Clear search after adding
      focusSearchInput()
      return
    }

    if (partialPackagingBarcodeMatch) {
      const p = (products.find(x => x.primary_variant_id === partialPackagingBarcodeMatch.primary_variant_id) || products.find(x => x.id === partialPackagingBarcodeMatch.product_id))
      if (p) {
        addToInvoice(p, { unitType: partialPackagingBarcodeMatch.unit_type })
        setSearchQuery('')
        focusSearchInput()
        return
      }
    }
    
    // Pas de match barcode → ne rien ajouter automatiquement
    // L'utilisateur doit cliquer manuellement sur le produit dans la grille
    focusSearchInput()
  }

  const filteredProducts = useMemo(() => {
    const search = normalizeSearch(debouncedSearchQuery)
    let result = products
    if (search) {
      result = result.filter(p =>
        searchMatches(search, p.name_ar, (p as any).name_en, (p as any).sku, p.barcode)
      )
    }
    if (selectedCategory === 'no-category') {
      result = result.filter(p => !p.category_id || p.category_id === '')
    } else if (selectedCategory) {
      result = result.filter(p => p.category_id === selectedCategory)
    }
    return result
  }, [products, debouncedSearchQuery, selectedCategory])

  // 30 produits/page en navigation libre. Pendant une recherche on montre
  // beaucoup plus de résultats (jusqu'à 300) pour ne pas en cacher derrière
  // la pagination — l'utilisateur veut voir TOUTES les correspondances.
  const pageSize = useMemo(() => {
    return debouncedSearchQuery.trim() ? 300 : MAX_VISIBLE_PRODUCTS
  }, [debouncedSearchQuery])

  const totalPages = useMemo(() => {
    return Math.max(1, Math.ceil(filteredProducts.length / pageSize))
  }, [filteredProducts.length, pageSize])

  const visibleProducts = useMemo(() => {
    const safePage = Math.min(Math.max(1, currentPage), totalPages)
    const start = (safePage - 1) * pageSize
    return filteredProducts.slice(start, start + pageSize)
  }, [filteredProducts, currentPage, totalPages, pageSize])

  useEffect(() => {
    setCurrentPage(1)
  }, [debouncedSearchQuery, selectedCategory])

  const categoryCounts = useMemo(() => {
    const counts = new Map<string, number>()
    let noCategoryCount = 0

    for (const p of products) {
      if (!p.category_id || p.category_id === '') {
        noCategoryCount += 1
      } else {
        counts.set(p.category_id, (counts.get(p.category_id) || 0) + 1)
      }
    }

    return { counts, noCategoryCount }
  }, [products])

  useEffect(() => {
    if (!searchQuery.trim()) return

    const normalizedSearch = searchQuery.trim().replace(/[\s-]/g, '')

    const exactPrimaryBarcodeMatch = products.find(p => {
      if (!p.barcode) return false
      const normalizedBarcode = p.barcode.replace(/[\s-]/g, '')
      return normalizedBarcode === normalizedSearch
    })

    if (exactPrimaryBarcodeMatch) {
      addToInvoice(exactPrimaryBarcodeMatch, { unitType: 'unit' })
      setSearchQuery('')
      focusSearchInput()
      return
    }

    const exactPackagingBarcodeMatch = packagingVariantsFlat.find(v => {
      if (!v.barcode) return false
      const normalizedBarcode = String(v.barcode).replace(/[\s-]/g, '')
      return normalizedBarcode === normalizedSearch
    })

    if (exactPackagingBarcodeMatch) {
      const p = (products.find(x => x.primary_variant_id === exactPackagingBarcodeMatch.primary_variant_id) || products.find(x => x.id === exactPackagingBarcodeMatch.product_id))
      if (p) {
        addToInvoice(p, { unitType: exactPackagingBarcodeMatch.unit_type })
        setSearchQuery('')
        focusSearchInput()
        return
      }
    }

    // Ne PAS auto-ajouter par nom — seul le barcode ajoute directement
    // L'utilisateur doit cliquer manuellement sur le produit dans la grille
  }, [searchQuery, products])

  const getProductPrice = (item: Product | CartItem) => {
    // Si c'est un CartItem et a un prix personnalisé, l'utiliser
    if ('customPrice' in item && item.customPrice) {
      return item.customPrice
    }

    // Helper: obtenir le premier prix non nul parmi les tiers
    const getFirstNonZeroPrice = (prices: number[]) => {
      for (const price of prices) {
        if (price && price > 0) return price
      }
      return null
    }

    // Si aucun client n'est sélectionné, utiliser price_e (ou fallback)
    if (!selectedClient) {
      const fallback = getFirstNonZeroPrice([item.price_e, item.price_a, item.price_b, item.price_c, item.price_d])
      return fallback ?? 0
    }
    
    // Déterminer le prix selon la catégorie du client
    const clientCategory = selectedClient.subscription_tier || selectedClient.subscription_tier_old
    
    if (!clientCategory) {
      const fallback = getFirstNonZeroPrice([item.price_e, item.price_a, item.price_b, item.price_c, item.price_d])
      return fallback ?? 0
    }
    
    // Les catégories sont : A, B, C, D, E, basic
    let price = 0
    switch (clientCategory) {
      case 'A':
        price = getFirstNonZeroPrice([item.price_a, item.price_b, item.price_c, item.price_d, item.price_e]) || 0
        break
      case 'B':
        price = getFirstNonZeroPrice([item.price_b, item.price_a, item.price_c, item.price_d, item.price_e]) || 0
        break
      case 'C':
        price = getFirstNonZeroPrice([item.price_c, item.price_a, item.price_b, item.price_d, item.price_e]) || 0
        break
      case 'D':
        price = getFirstNonZeroPrice([item.price_d, item.price_a, item.price_b, item.price_c, item.price_e]) || 0
        break
      case 'E':
        price = getFirstNonZeroPrice([item.price_e, item.price_a, item.price_b, item.price_c, item.price_d]) || 0
        break
      case 'basic':
        price = getFirstNonZeroPrice([item.price_a, item.price_b, item.price_c, item.price_d, item.price_e]) || 0
        break
      default:
        price = getFirstNonZeroPrice([item.price_e, item.price_a, item.price_b, item.price_c, item.price_d]) || 0
    }
    
    return price
  }

  // Unités de vente actives d'un produit (carton, kilo…) : celles de son variant
  // principal, ou celles du produit quand il n'a pas de variant principal.
  const saleVariantsFor = (primaryVariantId?: string | null, productId?: string): PackagingVariant[] => {
    if (primaryVariantId && packagingVariantsByPrimaryId[primaryVariantId]) return packagingVariantsByPrimaryId[primaryVariantId]
    if (!productId) return []
    return packagingVariantsFlat.filter(v => v.product_id === productId && !v.primary_variant_id)
  }

  const baseProductFor = (primaryVariantId?: string | null, productId?: string) =>
    (primaryVariantId ? products.find(p => p.primary_variant_id === primaryVariantId) : undefined) ||
    (productId ? products.find(p => p.id === productId) : undefined)

  // Fiche dont le gros est au kilo et le détail à la pièce (utils/mixedPrices)
  const mixedPricingFor = (primaryVariantId?: string | null, productId?: string) => {
    const base = baseProductFor(primaryVariantId, productId)
    return base ? mixedPricingOf(base.name_ar, availableSaleUnits(saleVariantsFor(primaryVariantId, productId)), base) : null
  }

  /** Client au détail (niveau E, ou sans niveau) : prix de la pièce entière. */
  const usesPiecePrice = (client: any) => {
    const raw = String(client?.subscription_tier || client?.subscription_tier_old || '').trim().toUpperCase()
    return !['A', 'B', 'C', 'D', 'BASIC'].includes(raw)
  }

  // Prix A..E d'une unité de vente (règle commune : utils/units). Un carton sans
  // prix saisi vaut prix de la pièce × nombre de pièces.
  const getPricingForPrimaryAndUnitType = (primaryVariantId: string, unitType: string, productId?: string) => {
    const mix = mixedPricingFor(primaryVariantId, productId)
    if (mix && normalizeUnitType(unitType) === 'unit') return mix.piecePrices
    if (mix && normalizeUnitType(unitType) === mix.bulk) return mix.bulkPrices
    const { proposed: _proposed, ...prices } = pricesForSaleUnit(
      unitType,
      saleVariantsFor(primaryVariantId, productId),
      baseProductFor(primaryVariantId, productId) || {}
    )
    return prices
  }

  // Le produit (taille dans le nom : 200g, 1L, 25kg…) est-il vendu À LA PIÈCE ?
  // Un sac de 10kg vendu au détail au kilo garde un prix E proche des prix de
  // gros au kilo ; vendu entier, son prix E vaut plusieurs fois le prix au kilo.
  const isSizedPiece = (primaryVariantId: string, productId?: string) => {
    const base = baseProductFor(primaryVariantId, productId)
    const size = parseSizeFromName(base?.name_ar)
    if (!size || !base) return false
    if (size.amount <= 1) return true
    const e = Number(base.price_e || 0)
    const wholesale = [base.price_a, base.price_b, base.price_c, base.price_d].map(p => Number(p || 0)).filter(p => p > 0)
    return e > 0 && wholesale.length > 0 && e > 2 * Math.min(...wholesale)
  }

  // Unités de vente proposées. Un produit vendu à la pièce ne passe pas en vente
  // au kilo parce qu'il a été ACHETÉ au kilo : une unité kilo / litre sans prix
  // à elle n'est proposée que pour un produit réellement vendu en vrac.
  const getAvailableUnitTypes = (primaryVariantId: string, productId?: string) => {
    const vs = saleVariantsFor(primaryVariantId, productId)
    const units = availableSaleUnits(vs)
    const mix = mixedPricingFor(primaryVariantId, productId)
    if (mix) {
      const others = units.filter(u => u !== mix.bulk)
      if (alwaysBulk(mix)) return [mix.bulk, ...others]
      return usesPiecePrice(selectedClient) ? ['unit', mix.bulk, ...others] : [mix.bulk, 'unit', ...others]
    }
    const piece = units.includes('unit') || (isBulkUnit(units[0]) && isSizedPiece(primaryVariantId, productId))
    if (!piece) return units
    const pricedBulk = (u: string) =>
      vs.some(v => normalizeUnitType(v.unit_type) === u && [v.price_a, v.price_b, v.price_c, v.price_d, v.price_e].some(p => Number(p || 0) > 0))
    const kept = units.filter(u => u !== 'unit' && (!isBulkUnit(u) || pricedBulk(u)))
    return ['unit', ...kept]
  }

  const defaultSaleUnitFor = (primaryVariantId: string, productId?: string) => {
    return getAvailableUnitTypes(primaryVariantId, productId)[0] || 'unit'
  }

  // Coût d'achat d'une unité de vente, toujours dans l'unité vendue :
  // 1. le prix d'achat enregistré pour cette unité (variante active) ;
  // 2. sinon le coût d'une unité de stock au dernier achat × facteur de l'unité ;
  // 3. sinon le coût moyen du produit × facteur.
  // (products.cost_price seul n'est PAS affiché tel quel : il est par unité de
  // stock et peut être faussé par d'anciens coûts saisis au carton / au kilo.)
  const getCostForPrimaryAndUnitType = (primaryVariantId: string, unitType: string, productId?: string) => {
    const vs = saleVariantsFor(primaryVariantId, productId)
    const unit = normalizeUnitType(unitType)
    const match = vs.find(v => normalizeUnitType(v.unit_type) === unit)
    const base = baseProductFor(primaryVariantId, productId)
    const pid = productId || base?.id
    const factor = saleBaseFactor(unit, vs)
    const last = (pid && primaryVariantId && lastBaseCost.get(`${pid}:${primaryVariantId}`)) || (pid && lastBaseCost.get(pid)) || 0
    // Facteur confirmé sur l'unité : le dernier achat, converti, est le plus à jour.
    if (match?.base_factor && last > 0) return last * factor
    if (match && Number(match.purchase_price || 0) > 0) return Number(match.purchase_price)
    if (last > 0) return last * factor
    return Number(base?.cost_price || 0) * factor
  }

  // Niveau de prix appliqué : forcé sur la ligne, sinon celui du client, sinon E.
  const effectiveTierFor = (override: 'auto' | 'A' | 'B' | 'C' | 'D' | 'E'): 'A' | 'B' | 'C' | 'D' | 'E' => {
    if (override !== 'auto') return override
    const raw = String(selectedClient?.subscription_tier || selectedClient?.subscription_tier_old || '').trim().toUpperCase()
    if (raw === 'BASIC') return 'A'
    return (['A', 'B', 'C', 'D', 'E'].includes(raw) ? raw : 'E') as 'A' | 'B' | 'C' | 'D' | 'E'
  }

  // Enregistre un prix de vente dans la fiche produit (unité + niveau de prix).
  const persistSalePrice = async (
    productId: string,
    primaryVariantId: string,
    unitType: string,
    tier: 'A' | 'B' | 'C' | 'D' | 'E',
    enteredPrice: number
  ) => {
    const field = `price_${tier.toLowerCase()}`
    // Fiche kilo / pièce : A..D restent au kilo et E à la pièce
    const mix = mixedPricingFor(primaryVariantId, productId)
    const convert = mix && ['unit', mix.bulk].includes(normalizeUnitType(unitType))
    const unit = convert ? mix.bulk : normalizeUnitType(unitType)
    const price = convert ? toCardPrice(mix, unitType, tier, enteredPrice) : enteredPrice
    const vs = saleVariantsFor(primaryVariantId, productId)
    if (isBaseSaleUnit(unit, vs)) {
      const priceRows = primaryVariantId ? await loadProductPriceRows(productId) : null
      const target = primaryVariantId
        ? supabase.from('product_primary_variants').update({ [field]: price }).eq('id', primaryVariantId).select('id')
        : supabase.from('products').update({ [field]: price }).eq('id', productId).select('id')
      const { data, error } = await target
      if (error) throw error
      if (!data || data.length === 0) throw new Error('0 ligne mise à jour (permissions)')
      // Garder les lignes « unité de base » des unités de vente alignées.
      let q = supabase.from('product_variants').update({ [field]: price }).eq('product_id', productId).eq('unit_type', unit)
      if (primaryVariantId) q = q.eq('primary_variant_id', primaryVariantId)
      const aligned = await q
      if (aligned.error) throw aligned.error
      // Même prix dans la page Produits (et chez le commercial), qui lisent la
      // fiche : avant, un prix changé en caisse n'y apparaissait pas.
      if (priceRows && !priceRows.mixed && priceRows.main?.id === primaryVariantId) {
        const card = await supabase.from('products').update({ [field]: price }).eq('id', productId)
        if (card.error) throw card.error
      }
    } else {
      const match = vs.find(v => normalizeUnitType(v.unit_type) === unit)
      if (!match?.id) throw new Error(`${unitLabel(unit)} غير موجودة في وحدات البيع لهذا المنتج`)
      const { data, error } = await supabase.from('product_variants').update({ [field]: price }).eq('id', match.id).select('id')
      if (error) throw error
      if (!data || data.length === 0) throw new Error('0 ligne mise à jour (permissions)')
    }
    markProductsChanged()
    await loadProducts(true)
  }

  const getProductPriceForTier = (item: Product | CartItem, tier: 'A' | 'B' | 'C' | 'D' | 'E') => {
    const getFirstNonZeroPrice = (prices: number[]) => {
      for (const price of prices) {
        if (price && price > 0) return price
      }
      return null
    }

    const prices = {
      A: item.price_a,
      B: item.price_b,
      C: item.price_c,
      D: item.price_d,
      E: item.price_e,
    }

    const primary = Number(prices[tier] || 0)
    if (primary > 0) return primary
    return getFirstNonZeroPrice([item.price_e, item.price_a, item.price_b, item.price_c, item.price_d]) || 0
  }

  const getProductPriceWithTierOverride = (
    item: Product | CartItem,
    tier: 'auto' | 'A' | 'B' | 'C' | 'D' | 'E'
  ) => {
    if (tier === 'auto') return getProductPrice(item)
    return getProductPriceForTier(item, tier)
  }

  const clampPercent = (value: number) => Math.min(100, Math.max(0, value || 0))

  const calculateLineTotal = (line: InvoiceLine) => {
    if (line.deleted) return 0
    if (line.is_gift) return 0
    const discountPercent = clampPercent(Number(line.discount_percent || 0))
    const base = Number(line.unit_price || 0) * Number(line.quantity || 0)
    return base * (1 - discountPercent / 100)
  }

  const recalcInvoiceTotals = (invoice: Invoice) => {
    const subtotal = (invoice.lines || []).reduce((sum, line) => sum + calculateLineTotal(line), 0)
    const discountPercent = clampPercent(Number(invoice.discount_percent || 0))
    const discountAmount = subtotal * (discountPercent / 100)
    const total = Math.max(0, subtotal - discountAmount)

    invoice.subtotal = subtotal
    invoice.discount_amount = discountAmount
    invoice.total_amount = total

    if (invoice.status === 'paid') {
      invoice.paid_amount = total
    }
    invoice.remaining_amount = total - invoice.paid_amount
  }

  // Générer numéro de facture unique
  const generateInvoiceNumber = () => {
    const date = new Date()
    const dateStr = date.toISOString().split('T')[0].replace(/-/g, '')
    const timeStr = date.toTimeString().split(' ')[0].replace(/:/g, '')
    const random = Math.floor(Math.random() * 1000).toString().padStart(3, '0')
    return `INV-${dateStr}-${timeStr}-${random}`
  }

  // Créer une nouvelle facture en cours
  const createNewInvoice = () => {
    const newInvoiceNumber = generateInvoiceNumber()
    setInvoiceNumber(newInvoiceNumber)
    
    const newInvoice: Invoice = {
      id: `draft-${Date.now()}`,
      invoice_number: newInvoiceNumber,
      client_id: selectedClient?.id || null,
      client_name: selectedClient?.company_name_ar || 'زبون نقدي',
      // Ni payée ni dette tant que le caissier n'a pas choisi le mode de paiement
      status: 'draft',
      lines: [],
      subtotal: 0,
      total_amount: 0,
      discount_percent: 0,
      discount_amount: 0,
      paid_amount: 0,
      remaining_amount: 0,
      created_at: new Date().toISOString()
    }
    
    setCurrentInvoice(newInvoice)
    return newInvoice
  }

  // Ajouter un produit à la facture en cours
  const addToInvoice = (product: Product, opts?: { unitType?: string }) => {
    // Créer une facture si elle n'existe pas
    let invoice = currentInvoice
    if (!invoice) {
      invoice = createNewInvoice()
    }

    const chosenUnitType = normalizeUnitType(opts?.unitType || defaultSaleUnitFor(product.primary_variant_id, product.id))
    const pricing = getPricingForPrimaryAndUnitType(product.primary_variant_id, chosenUnitType, product.id)
    // Point 12 : si ce client a déjà acheté ce produit (même variante / unité),
    // reprendre le dernier prix qu'on lui a pratiqué plutôt que le tarif standard.
    const rememberedPrice = getRememberedClientPrice(product.id, product.primary_variant_id, chosenUnitType)
    const unitPrice = rememberedPrice && rememberedPrice > 0
      ? rememberedPrice
      : getProductPrice({
          ...product,
          ...pricing,
        } as any)

    const sameLines = separateLines ? [] : invoice.lines.filter(line =>
      // Une ligne déjà enregistrée (vente reprise) reste telle quelle : le même
      // produit ajouté maintenant part sur une nouvelle ligne, datée du jour.
      !line.from_saved &&
      !isReturnLine(line) &&
      line.product_id === product.id &&
      line.primary_variant_id === product.primary_variant_id &&
      normalizeUnitType(line.unit_type) === chosenUnitType
    )
    // Plusieurs lignes du même produit : la dernière encore active augmente
    const existingLine = [...sameLines].reverse().find(l => !l.deleted) || sameLines[sameLines.length - 1]

    if (existingLine) {
      // Si la ligne était supprimée, la restaurer
      if (existingLine.deleted) {
        existingLine.deleted = false
        existingLine.quantity = 1
      } else {
        // Augmenter la quantité
        existingLine.quantity += 1
      }
      existingLine.total = calculateLineTotal(existingLine)
    } else {
      // Ajouter une nouvelle ligne
      const newLine: InvoiceLine = {
        id: `line-${Date.now()}-${Math.random()}`,
        product_id: product.id,
        primary_variant_id: product.primary_variant_id,
        product_name_ar: product.name_ar,
        quantity: 1,
        unit_price: unitPrice,
        total: unitPrice,
        unit_type: chosenUnitType,
        deleted: false,
        image_url: product.image_url,
        is_gift: false,
        discount_percent: 0,
        original_unit_price: unitPrice,
        added_at: new Date().toISOString(),
      }
      invoice.lines.push(newLine)
    }

    // Recalculer les totaux
    recalcInvoiceTotals(invoice)
    
    // « المبلغ المدفوع » commence à 0 : il ne suit le total que si la vente est
    // déjà marquée payée (نقدي / شيك). Sinon on garde l'avance saisie.
    if (!isEditingCreditInvoice && invoice.status === 'paid') {
      invoice.paid_amount = invoice.total_amount
    }
    invoice.paid_amount = Math.min(Number(invoice.paid_amount) || 0, invoice.total_amount)
    invoice.remaining_amount = invoice.total_amount - invoice.paid_amount

    setCurrentInvoice({ ...invoice })
    // Sync paidAmount state with the new total
    setPaidAmount(invoice.paid_amount)
  }

  const refreshInvoiceTotals = (inv: Invoice) => {
    recalcInvoiceTotals(inv)
    if (!isEditingCreditInvoice && inv.status === 'paid') inv.paid_amount = inv.total_amount
    inv.paid_amount = Math.min(Number(inv.paid_amount) || 0, inv.total_amount)
    inv.remaining_amount = inv.total_amount - inv.paid_amount
    setCurrentInvoice({ ...inv })
    setPaidAmount(inv.paid_amount)
  }

  // Bouton « + سطر » : même produit sur une nouvelle ligne (quantité 1)
  const duplicateInvoiceLine = (lineId: string) => {
    if (!currentInvoice) return
    const index = currentInvoice.lines.findIndex(l => l.id === lineId)
    if (index < 0) return
    const src = currentInvoice.lines[index]
    const price = Number((src.is_gift ? src.original_unit_price : src.unit_price) || 0)
    const copy: InvoiceLine = {
      ...src,
      id: `line-${Date.now()}-${Math.random()}`,
      quantity: 1,
      unit_price: price,
      original_unit_price: price,
      total: price,
      is_gift: false,
      is_return: false,
      from_saved: false,
      deleted: false,
      discount_percent: 0,
      added_at: new Date().toISOString(),
    }
    currentInvoice.lines.splice(index + 1, 0, copy)
    refreshInvoiceTotals(currentInvoice)
  }

  // Bouton « مرتجع » : la ligne devient un retour (quantité négative), ou redevient une vente
  const toggleReturnLine = (lineId: string) => {
    if (!currentInvoice) return
    const line = currentInvoice.lines.find(l => l.id === lineId)
    if (!line || line.deleted) return
    if (line.is_gift) {
      line.is_gift = false
      line.unit_price = line.original_unit_price ?? line.unit_price
    }
    line.is_return = !isReturnLine(line)
    line.quantity = (line.is_return ? -1 : 1) * Math.abs(Number(line.quantity) || 1)
    line.total = calculateLineTotal(line)
    refreshInvoiceTotals(currentInvoice)
  }

  // Le ticket ne peut pas être négatif : l'argent à rendre passe par « إرجاع »
  // de la vente d'origine (espèces ou avoir, tracés).
  const returnsExceedSale = (inv: Invoice | null) => {
    const sum = (inv?.lines || []).reduce((s, l) => s + calculateLineTotal(l), 0)
    if (sum >= -0.005) return false
    alert(`❌ قيمة المرتجعات أكبر من قيمة المشتريات بـ ${Math.abs(sum).toFixed(2)} MAD.\nأضف منتجات أخرى، أو افتح الفاتورة الأصلية واستعمل زر « إرجاع » لإرجاع المال أو تسجيل رصيد للزبون.`)
    return true
  }

  // Mettre à jour la quantité d'une ligne (quantité toujours donnée en positif)
  const updateInvoiceLineQuantity = (lineId: string, quantity: number) => {
    if (!currentInvoice) return

    const line = currentInvoice.lines?.find(l => l.id === lineId)
    if (line && !line.deleted && quantity > 0) {
      line.quantity = isReturnLine(line) ? -quantity : quantity
      line.total = calculateLineTotal(line)

      // Recalculer les totaux
      recalcInvoiceTotals(currentInvoice)
      
      // « المبلغ المدفوع » ne suit le total que si la vente est déjà payée
      if (!isEditingCreditInvoice && currentInvoice.status === 'paid') {
        currentInvoice.paid_amount = currentInvoice.total_amount
      }
      currentInvoice.paid_amount = Math.min(Number(currentInvoice.paid_amount) || 0, currentInvoice.total_amount)
      currentInvoice.remaining_amount = currentInvoice.total_amount - currentInvoice.paid_amount

      setCurrentInvoice({ ...currentInvoice })
      // Sync paidAmount state with the new total
      setPaidAmount(currentInvoice.paid_amount)
    }
  }

  // Supprimer une ligne de la facture
  const removeInvoiceLine = (lineId: string) => {
    if (!currentInvoice) return

    const line = currentInvoice.lines?.find(l => l.id === lineId)
    if (!line) return

    // Soft delete: garder la ligne mais la barrer
    line.is_return = isReturnLine(line)
    line.deleted = true
    line.quantity = 0
    line.total = 0

    // Recalculer les totaux
    recalcInvoiceTotals(currentInvoice)
    
    // « المبلغ المدفوع » ne suit le total que si la vente est déjà payée
    if (!isEditingCreditInvoice && currentInvoice.status === 'paid') {
      currentInvoice.paid_amount = currentInvoice.total_amount
    }
    currentInvoice.paid_amount = Math.min(Number(currentInvoice.paid_amount) || 0, currentInvoice.total_amount)
    currentInvoice.remaining_amount = currentInvoice.total_amount - currentInvoice.paid_amount

    setCurrentInvoice({ ...currentInvoice })
    // Sync paidAmount state with the new total
    setPaidAmount(currentInvoice.paid_amount)
  }

  const restoreInvoiceLine = (lineId: string) => {
    if (!currentInvoice) return

    const line = currentInvoice.lines?.find(l => l.id === lineId)
    if (!line) return

    line.deleted = false
    line.quantity = line.is_return ? -1 : 1
    line.total = calculateLineTotal(line)
    recalcInvoiceTotals(currentInvoice)
    
    // « المبلغ المدفوع » ne suit le total que si la vente est déjà payée
    if (!isEditingCreditInvoice && currentInvoice.status === 'paid') {
      currentInvoice.paid_amount = currentInvoice.total_amount
    }
    currentInvoice.paid_amount = Math.min(Number(currentInvoice.paid_amount) || 0, currentInvoice.total_amount)
    currentInvoice.remaining_amount = currentInvoice.total_amount - currentInvoice.paid_amount

    setCurrentInvoice({ ...currentInvoice })
    // Sync paidAmount state with the new total
    setPaidAmount(currentInvoice.paid_amount)
  }

  // Mettre à jour le montant payé et calculer le statut
  const updatePaidAmount = (amount: number) => {
    if (!currentInvoice) return

    currentInvoice.paid_amount = amount
    currentInvoice.remaining_amount = currentInvoice.total_amount - amount

    // Déterminer le statut automatiquement
    if (amount === 0) {
      currentInvoice.status = 'credit'
    } else if (amount < currentInvoice.total_amount) {
      currentInvoice.status = 'partial'
    } else {
      currentInvoice.status = 'paid'
    }

    setCurrentInvoice({ ...currentInvoice })
    setPaidAmount(amount)
  }

  // Calculer le montant avec TVA
  const calculateWithTVA = (amount: number) => {
    if (!enableTVA) return amount
    return amount * (1 + tvaRate / 100)
  }

  // Calculer le montant de TVA
  const calculateTVA = (amount: number) => {
    if (!enableTVA) return 0
    return amount * (tvaRate / 100)
  }

  // Mettre à jour automatiquement le montant payé avec le total
  useEffect(() => {
    if (currentInvoice && currentInvoice.status === 'paid') {
      updatePaidAmount(currentInvoice.total_amount)
    }
  }, [currentInvoice?.total_amount, currentInvoice?.status])

  const addToCart = (product: Product) => {
    const existing = cart.find(item => item.id === product.id && !item.deleted)
    if (existing) {
      setCart(cart.map(item =>
        item.id === product.id ? { ...item, quantity: item.quantity + 1 } : item
      ))
    } else {
      setCart([...cart, { ...product, quantity: 1, deleted: false }])
    }
  }

  const updateQuantity = (productId: string, delta: number) => {
    setCart(cart.map(item => {
      if (item.id === productId) {
        const newQty = item.quantity + delta
        return newQty > 0 ? { ...item, quantity: newQty } : item
      }
      return item
    }).filter(item => item.quantity > 0))
  }

  const removeFromCart = (productId: string) => {
    setCart(cart.map(item =>
      item.id === productId ? { ...item, deleted: true } : item
    ))
  }

  const restoreFromCart = (productId: string) => {
    setCart(cart.map(item =>
      item.id === productId ? { ...item, deleted: false } : item
    ))
  }

  const clearCart = () => {
    if (cart.length === 0) return
    if (confirm('هل تريد بالتأكيد تفريغ السلة؟')) {
      setCart([])
      setSelectedClient(null)
      setPaidAmount(0)
    }
  }

  const handleAddClient = async (e: React.FormEvent) => {
    e.preventDefault()
    
    if (!clientFormData.company_name_ar.trim()) {
      alert('الرجاء إدخال اسم الشركة')
      return
    }

    if (addingClient || clientPlaceBusy) return
    setAddingClient(true)
    try {
      const { data, error } = await supabase
        .from('clients')
        .insert([{ ...clientFormData, ...newClientPlace }])
        .select()
        .single()

      if (error) throw error

      // Sélectionner le nouveau client
      setSelectedClient(data)
      setShowAddClientModal(false)
      setShowClientModal(false)
      
      // Réinitialiser le formulaire
      setNewClientPlace(EMPTY_CLIENT_PLACE)
      setClientFormData({
        company_name_ar: '',
        company_name_en: '',
        contact_person_name: '',
        contact_person_email: '',
        contact_person_phone: '',
        address: '',
        subscription_tier: 'E',
      })
      
      // Recharger les clients
      await loadClients()
      
      alert('✅ تم إضافة العميل بنجاح')
    } catch (error) {
      console.error('Error adding client:', error)
      alert('❌ حدث خطأ أثناء إضافة العميل')
    } finally {
      setAddingClient(false)
    }
  }

  const total = cart.reduce((sum, item) => {
    if (item.deleted) return sum
    return sum + (getProductPrice(item) * item.quantity)
  }, 0)
  const remaining = total - paidAmount

  const defaultPaidFor = useRef(total)
  useEffect(() => {
    // Mettre à jour le montant payé par défaut avec le total, quand il change :
    // à l'ouverture, cela effaçait le montant déjà payé du bon repris.
    if (defaultPaidFor.current === total) return
    defaultPaidFor.current = total
    if (paymentStatus === 'paid') {
      setPaidAmount(total)
    }
  }, [total, paymentStatus])

  const putOnHold = async () => {
    if (cart.length === 0) return

    const draft: Draft = {
      id: crypto.randomUUID(),
      client_id: selectedClient?.id || null,
      client_name: selectedClient?.company_name_ar || selectedClient?.client_name || null,
      items: [...cart],
      total: total,
      created_at: new Date().toISOString()
    }

    const updatedDrafts = [draft, ...drafts]
    setDrafts(updatedDrafts)
    localStorage.setItem('pos_drafts', JSON.stringify(updatedDrafts))

    // Clear cart
    setCart([])
    setSelectedClient(null)
    setPaidAmount(0)

    alert('Vente mise en attente avec succès!')
  }

  const resumeDraft = (draft: Draft) => {
    setCart(draft.items || [])
    setSelectedClient(clients.find(c => c.id === draft.client_id) || null)
    setPaidAmount(0)
    setShowDraftsModal(false)

    // Remove from drafts
    const updatedDrafts = drafts.filter(d => d.id !== draft.id)
    setDrafts(updatedDrafts)
    localStorage.setItem('pos_drafts', JSON.stringify(updatedDrafts))
  }

  const resumeInvoice = (invoice: Invoice) => {
    // Set current invoice from on hold invoice
    setCurrentInvoice({ ...invoice, held: true, base_total: undefined })
    setInvoiceNumber(invoice.invoice_number)
    
    // Convert Invoice lines to Cart items
    const cartItems = (invoice.lines || []).map(line => ({
      id: line.product_id,
      name_ar: line.product_name_ar,
      price_a: line.unit_price,
      price_b: line.unit_price,
      price_c: line.unit_price,
      price_d: line.unit_price,
      price_e: line.unit_price,
      stock: 0, // Will be updated when product is loaded
      quantity: line.quantity,
      customPrice: line.customPrice,
      image_url: line.image_url,
      is_gift: line.is_gift,
      discount_percent: line.discount_percent,
      original_unit_price: line.original_unit_price
    }))
    
    setCart(cartItems)
    setSelectedClient(clients.find(c => c.id === invoice.client_id) || null)
    // Set paid amount to the invoice's paid amount, not 0
    setPaidAmount(invoice.paid_amount || 0)
    setShowDraftsModal(false)

    // Remove from on hold invoices
    const updatedInvoices = onHoldInvoices.filter(inv => inv.id !== invoice.id)
    setOnHoldInvoices(updatedInvoices)
  }

  const deleteDraft = (draftId: string) => {
    const updatedDrafts = drafts.filter(d => d.id !== draftId)
    setDrafts(updatedDrafts)
    localStorage.setItem('pos_drafts', JSON.stringify(updatedDrafts))
  }

  const deleteInvoice = async (invoiceId: string) => {
    if (!confirm('حذف هذه الفاتورة من قائمة الانتظار؟')) return
    // Annulée pour de vrai (avant, elle revenait au prochain chargement et
    // restait « غير مدفوعة » dans les ventes). Une vente validée n'est pas touchée.
    const { error } = await supabase
      .from('invoices')
      .update({ status: 'cancelled' })
      .eq('id', invoiceId)
      .eq('status', 'draft')
      .is('cash_session_id', null)
      .is('order_id', null)
    if (error) { alert(`❌ تعذر الحذف: ${error.message}`); return }
    setOnHoldInvoices(prev => prev.filter(inv => inv.id !== invoiceId))
  }

  useEffect(() => {
    const savedDrafts = localStorage.getItem('pos_drafts')
    if (savedDrafts) {
      setDrafts(JSON.parse(savedDrafts))
    }
  }, [])

  // --- Ticket en cours : client à restaurer, puis sauvegarde automatique ---
  const ticketClientPendingRef = useRef<string | null>(savedTicket?.clientId || null)
  useEffect(() => {
    const clientId = ticketClientPendingRef.current
    if (!clientId) return
    supabase.from('clients').select('*').eq('id', clientId).maybeSingle()
      .then(({ data: cl }) => { if (cl) setSelectedClient((prev: any) => prev || cl) })
      .finally(() => { ticketClientPendingRef.current = null })
  }, [])

  useEffect(() => {
    try {
      const hasContent = !!currentInvoice && ((currentInvoice.lines || []).some((l: any) => !l.deleted) || !!selectedClient || !!ticketClientPendingRef.current)
      if (!hasContent) {
        localStorage.removeItem(TICKET_KEY)
        return
      }
      localStorage.setItem(TICKET_KEY, JSON.stringify({
        invoice: currentInvoice,
        clientId: selectedClient?.id || ticketClientPendingRef.current || null,
        paidAmount,
        returnToOrders: returnToOrdersAfterSale,
        returnTo: returnToPath,
        orderEmployeeId,
        isCredit: isEditingCreditInvoice,
        editDebtDefault,
        ts: Date.now(),
      }))
    } catch {}
  }, [currentInvoice, selectedClient, paidAmount, returnToOrdersAfterSale, returnToPath, orderEmployeeId, isEditingCreditInvoice, editDebtDefault])

  // --- Restauration du panier en cours après fermeture de l'app ---
  const cartRestoredRef = useRef(false)
  const cartDraftReadyRef = useRef(false)

  useEffect(() => {
    if (cartRestoredRef.current) return
    try {
      const raw = localStorage.getItem(CART_DRAFT_KEY)
      if (!raw) {
        cartRestoredRef.current = true
        cartDraftReadyRef.current = true
        return
      }
      const draft = JSON.parse(raw)
      // Restaurer le panier tout de suite (autonome), sans écraser un panier
      // déjà rempli (ex. reprise d'une commande / mise en attente)
      if (Array.isArray(draft.items) && draft.items.length > 0) {
        setCart((prev) => (prev.length > 0 ? prev : draft.items))
      }
      if (typeof draft.paidAmount === 'number') {
        setPaidAmount(draft.paidAmount)
      }
      // Le client nécessite la liste des clients pour être résolu
      if (draft.clientId && clients.length > 0) {
        const client = clients.find((c: any) => c.id === draft.clientId)
        if (client) setSelectedClient(client)
        cartRestoredRef.current = true
        cartDraftReadyRef.current = true
      } else if (!draft.clientId) {
        cartRestoredRef.current = true
        cartDraftReadyRef.current = true
      }
      // Si clientId présent mais clients pas encore chargés : on ré-essaiera
      // au prochain rendu (ready reste false pour ne pas écraser le brouillon)
    } catch {
      cartRestoredRef.current = true
      cartDraftReadyRef.current = true
    }
  }, [clients])

  // Sauvegarde auto du panier en cours (panier + client + montant payé)
  useEffect(() => {
    if (!cartDraftReadyRef.current) return
    try {
      if (cart.length > 0) {
        localStorage.setItem(
          CART_DRAFT_KEY,
          JSON.stringify({
            items: cart,
            clientId: selectedClient?.id || null,
            paidAmount,
            ts: Date.now(),
          })
        )
      } else {
        localStorage.removeItem(CART_DRAFT_KEY)
      }
    } catch {}
  }, [cart, selectedClient, paidAmount])

  const handleEditItemConfirm = () => {
    if (!editingItem) return

    const newQty = parseInt(editQuantity)
    const newPrice = parseFloat(editPrice)

    if (newQty > 0 && !isNaN(newQty) && newPrice > 0 && !isNaN(newPrice)) {
      setCart(cart.map(item =>
        item.id === editingItem.id ? { ...item, quantity: newQty, customPrice: newPrice } : item
      ))
      setShowEditItemModal(false)
      setEditingItem(null)
      setEditQuantity('')
      setEditPrice('')
    }
  }

  const handleEditItemCancel = () => {
    setShowEditItemModal(false)
    setEditingItem(null)
    setEditQuantity('')
    setEditPrice('')
  }

  const handleEditInvoiceLineConfirm = () => {
    if (!currentInvoice || !editingInvoiceLine) return

    const newQty = allowsDecimalQuantity(editLineUnitType)
      ? Number(parseFloat(editLineQuantity).toFixed(3))
      : parseInt(editLineQuantity)
    const newPrice = parseFloat(editLinePrice)

    if (newQty > 0 && !isNaN(newQty) && newPrice >= 0 && !isNaN(newPrice)) {
      const line = currentInvoice.lines.find(l => l.id === editingInvoiceLine.id)
      if (!line) return

      line.quantity = isReturnLine(line) ? -newQty : newQty
      if (!line.is_gift) {
        // Point 13 : un prix modifié à la main est conservé tel quel (il ne
        // sera plus recalculé au changement de client / niveau tarifaire).
        if (Math.abs(Number(newPrice) - Number(line.unit_price || 0)) > 0.0001) {
          line.price_locked = true
        }
        line.unit_price = newPrice
        line.original_unit_price = newPrice
      } else {
        line.unit_price = 0
      }
      line.unit_type = editLineUnitType || line.unit_type || 'unit'
      line.pricing_tier = editLinePricingTier !== 'auto' ? editLinePricingTier : undefined
      line.total = calculateLineTotal(line)

      if (saveLinePriceToProduct && !line.is_gift) {
        const tier = effectiveTierFor(editLinePricingTier)
        persistSalePrice(line.product_id, line.primary_variant_id, line.unit_type || 'unit', tier, newPrice)
          .catch((err) => alert(`❌ لم يتم حفظ الثمن في بطاقة المنتج: ${err instanceof Error ? err.message : String(err)}`))
      }

      // Recalculer les totaux
      recalcInvoiceTotals(currentInvoice)

      setCurrentInvoice({ ...currentInvoice })
      setShowEditInvoiceLineModal(false)
      setEditingInvoiceLine(null)
      setEditLineQuantity('')
      setEditLinePrice('')
      setEditLineUnitType('unit')
      setEditLinePricingTier('auto')
    }
  }

  const handleEditInvoiceLineCancel = () => {
    setShowEditInvoiceLineModal(false)
    setEditingInvoiceLine(null)
    setEditLineQuantity('')
    setEditLinePrice('')
    setEditLineUnitType('unit')
    setEditLinePricingTier('auto')
  }

  const openEditInvoiceLineModal = (line: InvoiceLine) => {
    setSaveLinePriceToProduct(false)
    setEditingInvoiceLine(line)
    setEditLineQuantity(Math.abs(Number(line.quantity) || 0).toString())
    setEditLinePrice(line.unit_price.toFixed(2))
    setEditLineUnitType(normalizeUnitType(line.unit_type || 'unit'))
    setEditLinePricingTier((line.pricing_tier as any) || 'auto')
    setShowEditInvoiceLineModal(true)
  }

  // Produit modifié ailleurs (page Produits, autre PC, téléphone) : recharger le
  // catalogue. Les lignes déjà dans la facture gardent leur prix.
  useCatalogSync(() => { loadProducts(true) })
  // Clients et tickets en attente modifiés sur un autre poste
  useLiveSync(['clients'], () => { loadClients() })
  useLiveSync(['invoices'], () => { loadOnHoldInvoices() })

  // Dernier coût d'achat de chaque produit (pour afficher le prix d'achat par unité vendue).
  useEffect(() => {
    let cancelled = false
    ;(async () => {
      const { data, error } = await supabase
        .from('purchases')
        .select('purchase_date, created_at, status, items')
        .order('created_at', { ascending: false })
        .limit(600)
      if (cancelled || error) return
      purchasesCacheRef.current = { at: Date.now(), rows: data || [] }
      setLastBaseCost(lastBaseCosts(data || []))
    })()
    return () => {
      cancelled = true
    }
  }, [])

  // Stock restant par prix d'achat pour le produit de la ligne ouverte.
  useEffect(() => {
    const line = showEditInvoiceLineModal ? editingInvoiceLine : null
    if (!line) return
    let cancelled = false
    const product = baseProductFor(line.primary_variant_id, line.product_id)
    setLineLots({ loading: true, lots: [] })
    ;(async () => {
      const cache = purchasesCacheRef.current
      let rows = cache && Date.now() - cache.at < 2 * 60 * 1000 ? cache.rows : null
      if (!rows) {
        const { data, error } = await supabase
          .from('purchases')
          .select('purchase_date, created_at, status, items')
          .order('created_at', { ascending: false })
          .limit(600)
        rows = error ? [] : data || []
        if (!error) purchasesCacheRef.current = { at: Date.now(), rows }
      }
      if (cancelled) return
      setLineLots({
        loading: false,
        lots: computePurchaseLots({
          stock: Number(product?.stock || 0),
          productId: line.product_id,
          primaryVariantId: line.primary_variant_id,
          purchases: rows,
          fallbackCost: Number(product?.cost_price || 0),
        }),
      })
    })()
    return () => {
      cancelled = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [showEditInvoiceLineModal, editingInvoiceLine?.id])

  // Ouvre le formulaire produit (meme que page Produits) sans quitter la caisse.
  const openAddProductForm = () => {
    setProductFormMode('add')
    setProductFormProductId(undefined)
    setShowProductFormModal(true)
  }

  const openEditProductForm = (productId?: string) => {
    if (!productId) return
    setProductFormMode('edit')
    setProductFormProductId(productId)
    setShowProductFormModal(true)
  }

  // Apres ajout/modification d'un produit, on recharge la liste de la caisse.
  const handleProductFormSaved = async () => {
    await loadProducts(true)
  }

  const openEditItemModal = (item: CartItem) => {
    setEditingItem(item)
    setEditQuantity(item.quantity.toString())
    setEditPrice((item.customPrice || getProductPrice(item)).toFixed(2))
    setShowEditItemModal(true)
  }

  const toggleGiftLine = (lineId: string) => {
    if (!currentInvoice) return
    const line = currentInvoice.lines?.find(l => l.id === lineId)
    if (!line || line.deleted || isReturnLine(line)) return

    if (!line.is_gift) {
      line.original_unit_price = line.original_unit_price ?? line.unit_price
      line.unit_price = 0
      line.is_gift = true
      line.discount_percent = 0
    } else {
      line.is_gift = false
      line.unit_price = line.original_unit_price ?? line.unit_price
    }

    line.total = calculateLineTotal(line)
    recalcInvoiceTotals(currentInvoice)
    setCurrentInvoice({ ...currentInvoice })
    setPaidAmount(currentInvoice.paid_amount)
  }

  const applyLineDiscount = (lineId: string, percent: number) => {
    if (!currentInvoice) return
    const line = currentInvoice.lines?.find(l => l.id === lineId)
    if (!line || line.deleted) return

    line.discount_percent = clampPercent(percent)
    line.total = calculateLineTotal(line)
    recalcInvoiceTotals(currentInvoice)
    setCurrentInvoice({ ...currentInvoice })
    setPaidAmount(currentInvoice.paid_amount)
  }

  const applyInvoiceDiscount = (percent: number) => {
    if (!currentInvoice) return
    currentInvoice.discount_percent = clampPercent(percent)
    recalcInvoiceTotals(currentInvoice)
    setCurrentInvoice({ ...currentInvoice })
    setPaidAmount(currentInvoice.paid_amount)
  }

  // Remplace les lignes d'une commande par les lignes actives de la caisse
  const replaceOrderItems = async (orderId: string, activeLines: any[]) => {
    const { error: deleteOrderItemsError } = await supabase
      .from('order_items')
      .delete()
      .eq('order_id', orderId)

    if (deleteOrderItemsError) throw deleteOrderItemsError
    if (activeLines.length === 0) return

    const replacementItems = activeLines.map((line) => ({
      order_id: orderId,
      product_id: line.product_id,
      product_name_ar: line.product_name_ar,
      quantity: Number(line.quantity || 0),
      unit_price: Number(line.unit_price || 0),
      line_total: Number(line.total || 0),
      variant_id: (line as any).primary_variant_id || null,
      unit_type: normalizeUnitType((line as any).unit_type || 'unit'),
      // Date d'ajout du produit conservée (relue à la prochaine modification)
      created_at: (line as any).added_at || new Date().toISOString(),
    }))

    let { error: insertOrderItemsError } = await supabase
      .from('order_items')
      .insert(replacementItems)

    // Colonne unit_type absente (migration non appliquée) : on réessaie sans elle.
    if (insertOrderItemsError && String((insertOrderItemsError as any)?.message || '').includes('unit_type')) {
      const retry = await supabase
        .from('order_items')
        .insert(replacementItems.map(({ unit_type: _unit, ...rest }) => rest))
      insertOrderItemsError = retry.error
    }

    if (insertOrderItemsError) {
      const msg = String((insertOrderItemsError as any)?.message || '')
      const code = String((insertOrderItemsError as any)?.code || '')
      const missingCols = code === 'PGRST204' || code === '42703' || msg.includes("Could not find the '")

      if (missingCols) {
        const strippedItems = replacementItems.map((item) => ({
          order_id: item.order_id,
          product_id: item.product_id,
          quantity: item.quantity,
          unit_price: item.unit_price,
          line_total: item.line_total,
        }))

        const retry = await supabase
          .from('order_items')
          .insert(strippedItems)
        insertOrderItemsError = retry.error
      }
    }

    if (insertOrderItemsError) throw insertOrderItemsError
  }

  // Enregistrer les modifications d'une commande SANS la vendre : pas de
  // paiement, pas de déduction de stock, le statut de la commande ne change pas.
  // Avant, la seule sortie possible depuis la caisse était « تأكيد البيع », qui
  // passait la commande à « livrée ».
  const saveOrderChanges = async () => {
    if (!currentInvoice?.order_id) return
    if (savingOrderChanges || processingSale) return

    const activeLines = currentInvoice.lines?.filter(line => !line.deleted) || []
    if (activeLines.length === 0) {
      alert('❌ لا يمكن حفظ طلب بدون منتجات')
      return
    }
    if (returnsExceedSale(currentInvoice)) return

    setSavingOrderChanges(true)
    try {
      const orderId = currentInvoice.order_id
      const { data: orderRow, error: orderReadError } = await supabase
        .from('orders')
        .select('id, status')
        .eq('id', orderId)
        .maybeSingle()

      if (orderReadError) throw orderReadError
      if (!orderRow) {
        alert('❌ الطلب غير موجود')
        return
      }
      if (isSoldStatus(orderRow.status)) {
        alert('هذا الطلب تم بيعه.\nلتعديل البيع استعمل «تأكيد البيع» (سيتم تحديث الفاتورة والمخزون).')
        return
      }

      // Commande déjà vendue puis remise à « confirmée » à la main : enregistrer
      // seulement la commande la rendrait différente de sa vente (total, lignes,
      // stock, dette). La modification doit passer par « تأكيد البيع ».
      const { data: liveSales, error: liveSalesError } = await supabase
        .from('invoices')
        .select('id, invoice_number')
        .eq('order_id', orderId)
        .not('cash_session_id', 'is', null)
        .not('status', 'in', '(draft,cancelled)')
        .limit(1)
      if (liveSalesError) throw liveSalesError
      if (liveSales && liveSales.length > 0) {
        alert(`هذا الطلب تم بيعه (${liveSales[0].invoice_number || ''}).\nلتعديله استعمل «تأكيد البيع» حتى يتم تحديث الطلب والبيع والمخزون معا.`)
        return
      }

      const nextTotal = Number(currentInvoice.total_amount || 0)
      const nextSubtotal = Number(currentInvoice.subtotal ?? nextTotal)
      const nextDiscount = Number(currentInvoice.discount_amount || 0)

      const orderAttempts: any[] = [
        { subtotal: nextSubtotal, total_amount: nextTotal, discount_amount: nextDiscount },
        { total_amount: nextTotal },
      ]
      let orderUpdateError: any = null
      for (const payload of orderAttempts) {
        const res = await supabase.from('orders').update(payload).eq('id', orderId)
        orderUpdateError = res.error
        if (!orderUpdateError) break
      }
      if (orderUpdateError) throw orderUpdateError

      await replaceOrderItems(orderId, activeLines)

      // Garder la facture préparée de la commande (si elle existe et n'est pas
      // encore une vente) alignée sur les nouvelles lignes.
      const rawId = String(currentInvoice.id || '')
      const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(rawId)
      if (isUuid) {
        const { data: linkedInvoice } = await supabase
          .from('invoices')
          .select('id, paid_amount, cash_session_id')
          .eq('id', rawId)
          .maybeSingle()

        if (linkedInvoice?.id && !linkedInvoice.cash_session_id) {
          const paid = Number(linkedInvoice.paid_amount || 0)
          const items = activeLines.map(line => ({
            product_id: line.product_id,
            primary_variant_id: (line as any).primary_variant_id,
            unit_type: (line as any).unit_type || 'unit',
            pricing_tier: (line as any).pricing_tier || null,
            product_name: line.product_name_ar,
            quantity: line.quantity,
            unit_price: line.unit_price,
            total: line.total,
            discount_percent: line.discount_percent || 0,
            is_gift: !!line.is_gift,
            original_unit_price: line.original_unit_price || line.unit_price,
            added_at: line.added_at || null
          }))
          const invoiceAttempts: any[] = [
            { items, subtotal: nextSubtotal, total_amount: nextTotal, discount_amount: nextDiscount, remaining_amount: Math.max(0, nextTotal - paid) },
            { items, total_amount: nextTotal },
            { total_amount: nextTotal },
          ]
          for (const payload of invoiceAttempts) {
            const res = await supabase.from('invoices').update(payload).eq('id', linkedInvoice.id)
            if (!res.error) break
            console.warn('Mise à jour de la facture de la commande impossible, nouvel essai:', res.error)
          }
        }
      }

      try { sessionStorage.removeItem('orders_page_cache') } catch {}

      setCurrentInvoice(null)
      setInvoiceNumber('')
      setSelectedClient(null)
      setPaidAmount(0)
      setOrderEmployeeId(null)
      alert('✅ تم حفظ تعديلات الطلب (بدون بيع)')

      if (returnToOrdersAfterSale) {
        setReturnToOrdersAfterSale(false)
        navigate('/orders')
      }
    } catch (error: any) {
      console.error('Error saving order changes:', error)
      alert(`❌ حدث خطأ أثناء حفظ الطلب: ${error?.message || ''}`)
    } finally {
      setSavingOrderChanges(false)
    }
  }

  // Ouvrir le modal de confirmation
  const handleCheckout = () => {
    if (!cashSession) {
      setShowOpenCashModal(true)
      alert('❌ يجب فتح النقدية قبل البيع')
      return
    }

    if (!currentInvoice || !currentInvoice.lines || currentInvoice.lines.length === 0) return
    if (returnsExceedSale(currentInvoice)) return

    // Afficher la facture NON confirmée (avec option TVA)
    setShowConfirmationModal(true)
  }

  // Confirmer et traiter la vente
  const confirmSale = async () => {
    if (!currentInvoice) return
    
    // Afficher le modal de confirmation avec TVA au lieu de confirmer directement
    setShowConfirmationModal(true)
  }

  // Traiter la vente après confirmation TVA
  // ======================= VENTE SANS CONNEXION =======================
  // Vente NOUVELLE (pas une commande, pas une reprise de facture) enregistrée
  // sur le PC puis envoyée au serveur au retour de la connexion (même numéro
  // de facture et de paiement : aucun doublon possible).
  const isNewSaleForOffline = (inv: Invoice | null) => {
    if (!inv || inv.order_id) return false
    const rawId = String(inv.id || '')
    const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(rawId)
    return !(rawId && !rawId.startsWith('temp_') && !rawId.startsWith('draft-') && isUuid)
  }

  const recordSaleOffline = async (refs: { saleId: string; invoiceNumber: string; paymentNumber: string }) => {
    if (!currentInvoice || !cashSession) return false
    if (!isOfflineModeOn()) {
      alert('⚠️ لا يوجد اتصال، والعمل بدون اتصال غير مفعل على هذا الجهاز.')
      return false
    }
    const totalHT = Number(currentInvoice.total_amount || 0)
    const totalDue = Math.round(calculateWithTVA(totalHT) * 100) / 100
    const isDebtSale = paymentMethod === 'debt'
    const paid = isDebtSale
      ? Math.min(Math.max(0, Number(paidAmount) || 0), totalDue)
      : totalDue
    const status = paid >= totalDue - 0.0001 ? 'paid' : 'sent'
    const d = new Date()
    const localDay = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
    let generalClientId: string | null = null
    try { generalClientId = localStorage.getItem('pos_general_client_id') } catch {}
    const clientId = selectedClient?.id || currentInvoice.client_id || generalClientId || null
    const clientName = selectedClient?.company_name_ar || selectedClient?.company_name_en || currentInvoice.client_name || 'عميل عام'
    const normalizedMethod = paymentMethod === 'cash' ? 'cash' : paymentMethod === 'check' ? 'check' : 'credit'

    const invoiceRow: Record<string, any> = {
      ...(isSavedInvoiceId(refs.saleId) ? { id: refs.saleId } : {}),
      invoice_number: refs.invoiceNumber,
      order_id: null,
      order_number: null,
      client_name: clientName,
      invoice_date: localDay,
      due_date: d.toISOString(),
      subtotal: currentInvoice.subtotal,
      total_amount: totalDue,
      ...(enableTVA ? { tax_rate: tvaRate, tax_amount: Math.round((totalDue - totalHT) * 100) / 100 } : {}),
      discount_percent: currentInvoice.discount_percent || 0,
      discount_amount: currentInvoice.discount_amount || 0,
      paid_amount: paid,
      ...(paymentMethod === 'check' ? { payment_method: 'check' } : {}),
      ...(isDebtSale && paymentDetails.debt_due_date ? { debt_due_date: paymentDetails.debt_due_date } : {}),
      cash_session_id: cashSession.id,
      employee_id: orderEmployeeId || cashSession.employee_id,
      warehouse_id: cashSession.warehouse_id,
      status,
      items: currentInvoice.lines?.filter(line => !line.deleted).map(line => ({
        product_id: line.product_id,
        primary_variant_id: (line as any).primary_variant_id,
        unit_type: (line as any).unit_type || 'unit',
        pricing_tier: (line as any).pricing_tier || null,
        product_name: line.product_name_ar,
        quantity: line.quantity,
        unit_price: line.unit_price,
        total: line.total,
        discount_percent: line.discount_percent || 0,
        is_gift: !!line.is_gift,
        original_unit_price: line.original_unit_price || line.unit_price,
        added_at: line.added_at || null
      })),
    }
    const payment = paid > 0 ? {
      payment_number: refs.paymentNumber,
      amount: paid,
      payment_method: isDebtSale ? 'cash' : normalizedMethod,
      payment_date: d.toISOString(),
      status: 'completed',
      order_id: null,
      cash_session_id: cashSession.id,
      collected_by: cashSession.employee_id,
      ...paymentMetaColumns(paymentPayer),
    } : null

    const ok = await queueOfflineSale({
      id: refs.saleId,
      created_at: d.toISOString(),
      invoice: invoiceRow,
      client_id: clientId,
      total: totalDue,
      paid,
      status,
      payment,
      warehouse_id: cashSession.warehouse_id || null,
    })
    if (!ok) {
      alert('❌ تعذر حفظ البيع على هذا الجهاز')
      return false
    }

    // Même suite qu'une vente en ligne : ticket / facture puis nouvelle vente
    setConfirmedInvoice({
      ...currentInvoice,
      id: `offline-${refs.saleId}`,
      invoice_number: refs.invoiceNumber,
      paid_amount: paid,
      remaining_amount: Math.max(0, totalDue - paid),
      total_with_tva: calculateWithTVA(totalHT),
      tva_amount: calculateTVA(totalHT),
      enable_tva: enableTVA,
      tva_rate: tvaRate,
      payment_method: paid > 0 ? normalizedMethod : 'credit',
    } as any)
    setShowConfirmationModal(false)
    setShowInvoiceModal(true)
    setShowPrintTypeModal(true)
    setCurrentInvoice(null)
    setInvoiceNumber('')
    setSelectedClient(null)
    setPaidAmount(0)
    setOrderEmployeeId(null)
    return true
  }

  const processSaleAfterTVA = async () => {
    if (!currentInvoice) return

    if (!cashSession) {
      setShowOpenCashModal(true)
      alert('❌ يجب فتح النقدية قبل البيع')
      return
    }

    if (processingSale || processingSaleRef.current) return
    if (returnsExceedSale(currentInvoice)) return
    processingSaleRef.current = true
    setProcessingSale(true)
    // Références fixées AVANT tout envoi : si la connexion coupe en cours de
    // route, la vente mise en attente garde les mêmes numéros (pas de doublon).
    // Gardées avec le ticket : une vente confirmée à nouveau après une erreur (ou
    // après la fermeture de l'application) reprend les mêmes.
    const saleTry = currentInvoice.sale_try || { uid: newId(), pay: `PAY-${Date.now()}-${Math.floor(Math.random() * 1000)}` }
    currentInvoice.sale_try = saleTry
    const keepSaleTry = () => {
      try {
        const t = JSON.parse(localStorage.getItem(TICKET_KEY) || 'null')
        if (t?.invoice) localStorage.setItem(TICKET_KEY, JSON.stringify({ ...t, invoice: { ...t.invoice, sale_try: saleTry } }))
      } catch {}
    }
    const offlineRefs = {
      saleId: saleTry.uid,
      invoiceNumber: String(currentInvoice.invoice_number || `INV-${Date.now()}`),
      paymentNumber: saleTry.pay,
    }
    const canQueueOffline = isNewSaleForOffline(currentInvoice)
    // Vente entièrement enregistrée sur le serveur (facture, paiement, stock)
    let savedOnServer = false
    if (isBrowserOffline()) {
      try {
        if (!canQueueOffline) {
          alert('⚠️ لا يوجد اتصال. بيع الطلبيات أو تعديل فاتورة سابقة يحتاج إلى الاتصال بالخادم.')
          return
        }
        await recordSaleOffline(offlineRefs)
      } finally {
        setProcessingSale(false)
      processingSaleRef.current = false
      }
      return
    }
    try {
      // Commande ou vente reprise : il faut l'état RÉEL du serveur. « Connecté »
      // au wifi ne suffit pas : la copie locale répondait à sa place et la vente
      // était modifiée à partir d'anciennes données.
      if (!canQueueOffline && !(await serverIsReady())) {
        alert('⚠️ الخادم لا يجيب الآن. بيع الطلبيات أو تعديل فاتورة سابقة يحتاج إلى الاتصال بالخادم.\nلم يتم تسجيل أي شيء، والتذكرة محفوظة: أعد المحاولة عند رجوع الاتصال.')
        return
      }
      // Déterminer le client
      // Client choisi, sinon celui de la commande / facture reprise. Avant :
      // une commande ouverte dans la caisse était vendue à « عميل عام » (la
      // dette n'apparaissait pas chez le vrai client).
      // Règle commune (lib/generalClient) : un vrai nom de client n'est jamais
      // enregistré sur « عميل عام » ; une seule fiche « عميل عام » est réutilisée.
      let clientId: string | undefined
      try {
        clientId = (await resolveSaleClientId(
          selectedClient?.id || currentInvoice.client_id,
          selectedClient?.company_name_ar || selectedClient?.company_name_en || currentInvoice.client_name,
          { strict: true },
        )) || undefined
      } catch (clientErr: any) {
        if (clientErr instanceof ClientNotResolvedError) { alert(clientErr.message); return }
        throw clientErr
      }

      // Créer la facture directement (sans créer de commande pour les ventes en caisse)
      let invoiceNumber = offlineRefs.invoiceNumber
      const resolvedClientName = selectedClient?.company_name_ar || selectedClient?.company_name_en || currentInvoice.client_name || 'عميل عام'

      // ---- Ce qui est DÉJÀ payé (reprise de facture / acompte de commande) ----
      // Sans cela, reprendre une facture à crédit déjà partiellement payée, ou
      // livrer une commande avec acompte, ré-encaissait le montant total.
      // Commande déjà facturée (ticket resté ouvert, autre poste, double clic) : on
      // met à jour SA facture. Avant, une deuxième facture était créée et le stock
      // sortait deux fois.
      let orderIdTaken = false
      if (currentInvoice.order_id && !isSavedInvoiceId(currentInvoice.id)) {
        const { data: orderInvoices, error: orderInvoicesError } = await supabase
          .from('invoices')
          .select('id, invoice_number, total_amount, cash_session_id, status')
          .eq('order_id', currentInvoice.order_id)
          .order('created_at', { ascending: false })
        if (orderInvoicesError) throw orderInvoicesError
        orderIdTaken = (orderInvoices || []).some((inv: any) => inv.id === currentInvoice.order_id)
        const active = (orderInvoices || []).filter((inv: any) => !['cancelled', 'canceled'].includes(String(inv.status || '')))
        const known: any = active.find((inv: any) => inv.cash_session_id) || active[0]
        if (known) {
          if (known.cash_session_id && !confirm(`هذا الطلب تم بيعه من قبل (${known.invoice_number || ''} - ${Number(known.total_amount || 0).toFixed(2)} MAD).\nهل تريد تحديث نفس الفاتورة بهذه المنتجات؟ لن يتم إنشاء فاتورة ثانية.`)) return
          currentInvoice.id = known.id
          if (known.invoice_number) {
            invoiceNumber = known.invoice_number
            offlineRefs.invoiceNumber = known.invoice_number
          }
        }
      }
      // Envoi précédent arrivé malgré l'erreur affichée : on termine CETTE vente
      if (saleTry.wrote && !isSavedInvoiceId(currentInvoice.id)) {
        const { data: sent, error: sentError } = await supabase.from('invoices').select('id, invoice_number').eq('id', saleTry.uid).maybeSingle()
        if (sentError) throw sentError
        if (sent) {
          currentInvoice.id = sent.id
          invoiceNumber = sent.invoice_number || invoiceNumber
          offlineRefs.invoiceNumber = invoiceNumber
        }
      }
      const rawInvoiceIdEarly = String(currentInvoice.id || '')
      const isEditingExistingEarly = Boolean(
        rawInvoiceIdEarly &&
        !rawInvoiceIdEarly.startsWith('temp_') &&
        !rawInvoiceIdEarly.startsWith('draft-') &&
        /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(rawInvoiceIdEarly)
      )
      let existingInvoiceRow: any = null
      let alreadyPaid = 0
      let orderDepositPaymentIds: string[] = []
      // Statut de la commande AVANT cette vente : sert à savoir si le stock a
      // déjà été déduit pour elle (une commande jamais livrée n'a rien déduit).
      let orderWasDeliveredBefore = false
      // « vendue, à livrer » : une reprise de la vente ne la fait pas passer à livrée
      let orderStatusAfterSale = 'delivered'
      // Date de la commande : la vente d'une commande garde SA date (avant, la
      // facture prenait la date du jour où l'on passait en caisse / changeait un
      // prix, et la vente « glissait » au lendemain dans Ventes et Dettes).
      let orderDateForInvoice: string | null = null
      if (currentInvoice.order_id) {
        const { data: orderBefore } = await supabase
          .from('orders')
          .select('status, order_date')
          .eq('id', currentInvoice.order_id)
          .maybeSingle()
        orderWasDeliveredBefore = isSoldStatus(orderBefore?.status)
        if (orderBefore?.status === ORDER_SOLD) orderStatusAfterSale = ORDER_SOLD
        const od = (orderBefore as any)?.order_date ? new Date((orderBefore as any).order_date) : null
        // Jour LOCAL (invoice_date est une colonne date : un horodatage UTC
        // décalerait d'un jour une commande passée entre minuit et 1 h).
        orderDateForInvoice = od && !isNaN(od.getTime())
          ? `${od.getFullYear()}-${String(od.getMonth() + 1).padStart(2, '0')}-${String(od.getDate()).padStart(2, '0')}`
          : null
      }
      if (isEditingExistingEarly) {
        const { data: existingRow, error: existingRowError } = await supabase
          .from('invoices')
          .select('id, status, order_id, items, total_amount, paid_amount, amount_paid, payment_method, warehouse_id, cash_session_id, employee_id, invoice_date, payments(amount, status, order_id)')
          .eq('id', rawInvoiceIdEarly)
          .maybeSingle()
        if (existingRowError) throw existingRowError
        existingInvoiceRow = existingRow || null
        const st = String(existingRow?.status || '')
        if (!existingRow || ['cancelled', 'canceled'].includes(st)) {
          alert(existingRow
            ? '❌ هذه الفاتورة ملغاة، لا يمكن تعديلها أو بيعها من جديد. أنشئ فاتورة جديدة.'
            : '❌ هذه الفاتورة لم تعد موجودة. لم يتم تسجيل أي شيء.')
          return
        }
        if (!saleTry.wrote) {
          if (currentInvoice.held && !isHeldTicket(existingRow)) {
            alert('❌ هذه الفاتورة المنتظرة بيعت من قبل على جهاز آخر. لم يتم تسجيل أي شيء.')
            return
          }
          const nowTotal = Number(existingRow.total_amount || 0)
          if (currentInvoice.base_total != null && Math.abs(nowTotal - currentInvoice.base_total) > 0.01 &&
            !confirm(`⚠️ هذه الفاتورة تغيرت على جهاز آخر بعد أن فتحتها.\nالمجموع عند الفتح: ${currentInvoice.base_total.toFixed(2)} MAD\nالمجموع الآن: ${nowTotal.toFixed(2)} MAD\nإذا تابعت، ستعوض نسختك التغييرات الأخرى. هل تريد المتابعة؟`)) return
        }
        // Déjà payé selon la règle commune (paiements faits ailleurs inclus)
        alreadyPaid = existingRow ? invoicePaid(existingRow) : 0
      }
      if (currentInvoice.order_id) {
        // TOUS les paiements déjà faits pour cette commande (acomptes de la page
        // Commandes, paiements rattachés à une ancienne facture...). Avant, ils
        // étaient ignorés quand la commande avait déjà une facture, ou quand
        // l'ancien paiement était rattaché à une autre facture : la caisse
        // ré-encaissait le montant (paiement compté deux fois).
        const { data: orderPayments } = await supabase
          .from('payments')
          .select('id, amount, status, invoice_id')
          .eq('order_id', currentInvoice.order_id)
        const rows = orderPayments || []
        // Acomptes pas encore rattachés : on les rattache à la facture de la vente
        orderDepositPaymentIds = rows
          .filter((p: any) => !p.invoice_id && String(p.status || 'completed') === 'completed')
          .map((p: any) => String(p.id))
        alreadyPaid = Math.max(alreadyPaid, paymentsNet(rows))
      }

      // Nouvel essai après une erreur : la facture était peut-être déjà marquée
      // payée sans que l'argent soit inscrit. On repart de ce qui était payé avant.
      if (saleTry.wrote && saleTry.before != null) {
        const { data: donePay, error: donePayError } = await supabase.from('payments').select('id').eq('payment_number', saleTry.pay).limit(1).maybeSingle()
        if (donePayError) throw donePayError
        if (!donePay) alreadyPaid = Math.max(saleTry.before, paymentsNet(existingInvoiceRow?.payments || []))
      }
      const paidBefore = alreadyPaid

      // Fixer explicitement paid_amount selon le mode de paiement avant de sauvegarder
      const isDebtSale = paymentMethod === 'debt'
      // Facture avec TVA : le montant dû et enregistré est le TTC (avant, le
      // ticket imprimait le TTC mais la vente et la caisse gardaient le HT).
      // currentInvoice.total_amount reste HT (le ticket y ajoute la TVA).
      const totalHT = Number(currentInvoice.total_amount || 0)
      const totalDue = Math.round(calculateWithTVA(totalHT) * 100) / 100
      const ticketHasReturns = (currentInvoice.lines || []).some(l => !l.deleted && isReturnLine(l))
      // Déjà payé plus que le nouveau total : la différence à rendre au client
      // ne serait écrite nulle part. Elle passe par « إرجاع » (espèces / avoir).
      if (ticketHasReturns && alreadyPaid > totalDue + 0.009) {
        alert(`❌ الزبون دفع ${alreadyPaid.toFixed(2)} MAD والمجموع بعد المرتجع ${totalDue.toFixed(2)} MAD.\nسجل البيع بدون سطر المرتجع، ثم استعمل زر « إرجاع » لإرجاع الفرق نقدا أو كرصيد.`)
        return
      }
      // Vente baissée sous le montant déjà payé : l'argent rendu doit être inscrit
      // (avant, il ne l'était nulle part et la caisse ne tombait pas juste)
      const overpaid = ticketHasReturns ? 0 : Math.round((alreadyPaid - totalDue) * 100) / 100
      let refundNow = 0
      if (overpaid > 0.009) {
        if (confirm(`الزبون دفع ${alreadyPaid.toFixed(2)} MAD والمجموع الجديد ${totalDue.toFixed(2)} MAD.\nهل أرجعت له الفرق ${overpaid.toFixed(2)} MAD نقدا؟ (موافق = يسجل خروج المبلغ من الصندوق)`)) refundNow = overpaid
        else if (!confirm(`حفظ التعديل بدون تسجيل إرجاع ${overpaid.toFixed(2)} MAD؟`)) return
      }
      const tvaFields = enableTVA
        ? { tax_rate: tvaRate, tax_amount: Math.round((totalDue - totalHT) * 100) / 100 }
        : {}
      if (isDebtSale) {
        // Vente à crédit : déjà payé (acompte / reprise) ou avance saisie maintenant
        const advanceNow = Math.max(0, Number(paidAmount) || 0)
        currentInvoice.paid_amount = Math.min(Math.max(alreadyPaid, advanceNow), totalDue)
      } else {
        currentInvoice.paid_amount = totalDue
      }
      currentInvoice.remaining_amount = Math.max(0, totalDue - currentInvoice.paid_amount)
      // Seul le montant NOUVEAU est encaissé dans cette session de caisse
      const newPaymentAmount = Math.max(0, Number(currentInvoice.paid_amount || 0) - alreadyPaid)
      // Statut dérivé du montant réellement payé (le mode affiché pouvait rester
      // 'draft' et enregistrer une vente payée comme brouillon).
      const derivedInvoiceStatus = currentInvoice.paid_amount >= totalDue - 0.0001
        ? 'paid'
        : 'sent' // vente validée non soldée = dette ('draft' = en attente, exclu des dettes)

      const buildInvoiceInsert = (num: string, includeDiscounts = true) => ({
        invoice_number: num,
        order_id: currentInvoice.order_id || null,
        order_number: currentInvoice.order_number || null,
        client_id: clientId,
        client_name: resolvedClientName,
        // Jour local (colonne date) : toISOString() donnait la veille entre 0 h et 1 h
        invoice_date: orderDateForInvoice || (() => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}` })(),
        due_date: new Date().toISOString(),
        subtotal: currentInvoice.subtotal,
        total_amount: totalDue,
        ...tvaFields,
        ...(includeDiscounts
          ? {
              discount_percent: currentInvoice.discount_percent || 0,
              discount_amount: currentInvoice.discount_amount || 0,
            }
          : {}),
        paid_amount: currentInvoice.paid_amount,
        // Vente par chèque : la facture suit le statut du chèque (encaissé /
        // rejeté) dans الديون ; sans cela un chèque rejeté restait « payé ».
        ...(paymentMethod === 'check' ? { payment_method: 'check' } : {}),
        cash_session_id: cashSession.id,
        // Priorité au vendeur d'origine de la commande (le caissier sinon)
        employee_id: orderEmployeeId || cashSession.employee_id,
        warehouse_id: cashSession.warehouse_id,
        status: derivedInvoiceStatus,
        items: currentInvoice.lines?.filter(line => !line.deleted).map(line => ({
          product_id: line.product_id,
          primary_variant_id: (line as any).primary_variant_id,
          unit_type: (line as any).unit_type || 'unit',
          pricing_tier: (line as any).pricing_tier || null,
          product_name: line.product_name_ar,
          quantity: line.quantity,
          unit_price: line.unit_price,
          total: line.total,
          discount_percent: line.discount_percent || 0,
          is_gift: !!line.is_gift,
          original_unit_price: line.original_unit_price || line.unit_price,
          added_at: line.added_at || null
        }))
      })

      const isEditingExistingInvoice = isEditingExistingEarly

      // Reprise d'une facture : on conserve sa date, sa session de caisse, son
      // dépôt et son vendeur d'origine (sinon la vente d'hier basculait dans la
      // session du jour et faussait la clôture de caisse).
      const buildInvoiceUpdate = (num: string, includeDiscounts = true) => {
        const payload: any = buildInvoiceInsert(num, includeDiscounts)
        if (existingInvoiceRow?.invoice_date) delete payload.invoice_date
        if (existingInvoiceRow?.cash_session_id) delete payload.cash_session_id
        if (existingInvoiceRow?.warehouse_id) delete payload.warehouse_id
        if (existingInvoiceRow?.employee_id) delete payload.employee_id
        delete payload.due_date
        return payload
      }

      let invoice: any = null
      let invoiceError: any = null
      // La facture créée automatiquement avec une commande (page Commandes) n'est
      // pas une vente : elle n'a jamais déduit de stock (pas de session de caisse,
      // commande pas encore livrée). On ne la prend donc pas comme base, sinon la
      // première vente de la commande déduisait 0 (lignes identiques).
      // Pareil pour un ticket « en attente » : il n'a encore rien sorti du stock.
      const deductedBefore = Boolean(existingInvoiceRow) && !isHeldTicket(existingInvoiceRow) && !(
        currentInvoice.order_id &&
        !existingInvoiceRow?.cash_session_id &&
        !orderWasDeliveredBefore
      )
      // Nouvel essai : ce que la vente avait sorti du stock AVANT le premier envoi
      if (saleTry.stockBefore == null) saleTry.stockBefore = deductedBefore
      saleTry.wrote = true
      saleTry.before = paidBefore
      keepSaleTry()
      // Vente d'une commande : identifiant = celui de la commande. Deux appareils
      // qui la vendent en même temps ne peuvent pas créer deux factures.
      const newInvoiceId = currentInvoice.order_id && !orderIdTaken ? String(currentInvoice.order_id) : saleTry.uid

      if (isEditingExistingInvoice) {
        const updatePayload = buildInvoiceUpdate(invoiceNumber, true)
        const updateRes = await supabase
          .from('invoices')
          .update(updatePayload)
          .eq('id', currentInvoice.id)
          .select()
          .maybeSingle()

        invoice = updateRes.data
        invoiceError = updateRes.error

        // Facture introuvable : ne JAMAIS en créer une autre (la vente se
        // retrouvait en double quand la modification était faite hors ligne).
        if (invoiceError && (invoiceError as any).code === 'PGRST116') {
          throw new Error('الفاتورة الأصلية غير موجودة. لم يتم إنشاء فاتورة ثانية.')
        }
        if (invoiceError && String(invoiceError?.message || '').toLowerCase().includes('discount')) {
          const retryUpdate = await supabase
            .from('invoices')
            .update(buildInvoiceUpdate(invoiceNumber, false))
            .eq('id', currentInvoice.id)
            .select()
            .maybeSingle()

          invoice = retryUpdate.data
          invoiceError = retryUpdate.error
        }

        if (!invoice && !invoiceError) {
          invoice = { id: currentInvoice.id }
        }
      } else {
        const insertRes = await supabase
          .from('invoices')
          .insert({ id: newInvoiceId, ...buildInvoiceInsert(invoiceNumber, true) })
          .select()
          .single()

        invoice = insertRes.data
        invoiceError = insertRes.error

        if (invoiceError && String(invoiceError?.message || '').toLowerCase().includes('discount')) {
          const retryNoDiscounts = await supabase
            .from('invoices')
            .insert({ id: newInvoiceId, ...buildInvoiceInsert(invoiceNumber, false) })
            .select()
            .single()
          invoice = retryNoDiscounts.data
          invoiceError = retryNoDiscounts.error
        }
      }

      if (!isEditingExistingInvoice && invoiceError && String(invoiceError.message || '').includes('_pkey')) {
        alert('❌ هذا الطلب بيع الآن على جهاز آخر. لم يتم إنشاء فاتورة ثانية. افتح الطلب من جديد للتحقق.')
        return
      }
      if (!isEditingExistingInvoice && invoiceError && (invoiceError as any).code === '23505') {
        invoiceNumber = `INV-${Date.now()}-${Math.floor(Math.random() * 1000)}`
        offlineRefs.invoiceNumber = invoiceNumber

        const retry = await supabase
          .from('invoices')
          .insert({ id: newInvoiceId, ...buildInvoiceInsert(invoiceNumber, !String(invoiceError?.message || '').toLowerCase().includes('discount')) })
          .select()
          .single()

        invoice = retry.data
        invoiceError = retry.error
      }

      if (invoiceError) throw invoiceError

      // Les prix de cette vente deviennent le « dernier prix » du client
      // (affiché sous les lignes du prochain ticket) : recharger l'historique.
      if (clientId) {
        clientLastPricesRef.current = { clientId: null, prices: {}, byKey: {} }
        loadClientLastPrices(clientId).catch(() => {})
      }

      // Tous les champs de solde de la facture (amount_paid/amount_due aussi,
      // lus par d'autres écrans) + statut de paiement de la commande liée
      if (invoice?.id) {
        const { error: balErr } = await saveInvoicePaid(
          invoice.id,
          totalDue,
          Number(currentInvoice.paid_amount || 0),
          derivedInvoiceStatus,
          null
        )
        if (balErr) console.warn('Solde facture non synchronisé:', balErr)

        // Vente à crédit : la date d'échéance était demandée mais jamais
        // enregistrée. On la garde sur la facture et sur la commande liée
        // (« prochain paiement » affiché au commercial et à l'admin).
        if (paymentMethod === 'debt' && paymentDetails.debt_due_date) {
          const { error: dueErr } = await supabase
            .from('invoices')
            .update({ debt_due_date: paymentDetails.debt_due_date })
            .eq('id', invoice.id)
          if (dueErr) console.warn('Échéance non enregistrée sur la facture:', dueErr)
          if (currentInvoice.order_id) {
            const { error: dueOrderErr } = await supabase
              .from('orders')
              .update({ debt_due_date: paymentDetails.debt_due_date })
              .eq('id', currentInvoice.order_id)
            if (dueOrderErr) console.warn('Échéance non enregistrée sur la commande:', dueOrderErr)
          }
        }
      }

      // Temporairement désactivé à cause de la politique RLS (42501)
      // Les données sont déjà sauvegardées dans invoices.items (JSON)
      /*
      // Créer les lignes de facture
      const { error: itemsError } = await supabase
        .from('invoice_items')
        .insert(
          currentInvoice.lines?.filter(line => !line.deleted).map(line => ({
            invoice_id: invoice.id,
            description_ar: line.product_name_ar,
            quantity: line.quantity,
            unit_price: line.unit_price,
            tax_rate: 0,
            tax_amount: 0,
            line_total: line.total
          }))
        )

      if (itemsError) throw itemsError
      */

      // Créer l'enregistrement de paiement si payé
      // Unified payment method values: cash, check, card, bank_transfer, credit
      const normalizedPaymentMethod = paymentMethod === 'cash'
        ? 'cash'
        : paymentMethod === 'check'
          ? 'check'
          : 'credit'

      // Rattacher les acomptes de la commande à la facture créée (ils comptent
      // désormais dans son paid_amount ; ils ne doivent pas être ré-encaissés).
      if (orderDepositPaymentIds.length > 0 && invoice?.id) {
        const { error: linkErr } = await supabase
          .from('payments')
          .update({ invoice_id: invoice.id })
          .in('id', orderDepositPaymentIds)
        if (linkErr) console.warn('Rattachement des acomptes à la facture impossible:', linkErr)
      }

      // N'encaisser que le montant NOUVEAU (différence avec le déjà payé).
      if (newPaymentAmount > 0 && invoice?.id) {

        const { error: paymentError } = await insertPaymentRow('payments', {
            invoice_id: invoice.id,
            client_id: clientId,
            payment_number: offlineRefs.paymentNumber,
            amount: newPaymentAmount,
            // Avance versée sur une vente à crédit = espèces encaissées
            payment_method: paymentMethod === 'debt' ? 'cash' : normalizedPaymentMethod,
            payment_date: new Date().toISOString(),
            status: 'completed',
            order_id: currentInvoice.order_id || null,
            cash_session_id: cashSession.id,
            collected_by: cashSession.employee_id,
            ...paymentMetaColumns(paymentPayer),
          })

        if (paymentError) throw paymentError
      }
      if (refundNow > 0 && invoice?.id) {
        const { error: refundError } = await insertPaymentRow('payments', {
          invoice_id: invoice.id,
          client_id: clientId,
          payment_number: offlineRefs.paymentNumber,
          amount: refundNow,
          payment_method: 'cash',
          payment_date: new Date().toISOString(),
          status: 'refunded',
          order_id: currentInvoice.order_id || null,
          cash_session_id: cashSession.id,
          collected_by: cashSession.employee_id,
          notes: `فرق تعديل الفاتورة ${invoiceNumber}`,
          ...paymentMetaColumns(paymentPayer),
        })
        if (refundError) throw refundError
      }

      if (currentInvoice.order_id) {
        const activeLines = currentInvoice.lines?.filter(line => !line.deleted) || []
        const nextOrderTotal = totalDue
        const nextPaidAmount = Number(currentInvoice.paid_amount || 0)
        const nextPaymentStatus = nextPaidAmount >= nextOrderTotal - 0.009
          ? 'paid'
          : nextPaidAmount > 0
            ? 'partial'
            : 'unpaid'

        const orderUpdatePayload: any = {
          // La vente en caisse EST la livraison : c'est ici (vente réussie) que la
          // commande passe à « livrée ». La page Commandes n'écrit plus ce statut
          // avant la vente (une caisse abandonnée laissait une commande « livrée »
          // sans facture ni déduction de stock).
          status: orderStatusAfterSale,
          total_amount: nextOrderTotal,
          discount_amount: Number(currentInvoice.discount_amount || 0),
          payment_method: currentInvoice.payment_method || normalizedPaymentMethod,
          payment_status: nextPaymentStatus,
        }

        // Try progressively smaller payloads to handle any missing columns / schema mismatch
        const orderUpdateAttempts: any[] = [
          orderUpdatePayload,
          {
            status: orderStatusAfterSale,
            total_amount: nextOrderTotal,
            payment_status: nextPaymentStatus,
          },
          {
            total_amount: nextOrderTotal,
          },
        ]

        let orderUpdateError: any = null
        for (const payload of orderUpdateAttempts) {
          const res = await supabase
            .from('orders')
            .update(payload)
            .eq('id', currentInvoice.order_id)
          orderUpdateError = res.error
          if (!orderUpdateError) break
          console.warn('orders update failed, retrying with smaller payload:', orderUpdateError, payload)
        }

        if (orderUpdateError) throw orderUpdateError

        await replaceOrderItems(currentInvoice.order_id, activeLines)
      }

      // Mettre à jour le stock — par ÉCART (delta) entre les nouvelles lignes et,
      // en cas de reprise, les lignes déjà enregistrées. Avant : chaque reprise
      // re-déduisait TOUTES les lignes (facture de 10 → reprise à 8 = -18) et une
      // ligne supprimée n'était jamais rendue au stock.
      // qty > 0 : à déduire ; qty < 0 : à remettre en stock.
      const stockWarehouseId: string | null = existingInvoiceRow?.warehouse_id || cashSession?.warehouse_id || null

      // Facteur « unité vendue → unité de base » (règle unique: utils/units,
      // avec base_factor des variantes). Variantes chargées une fois par produit.
      const variantsCache = new Map<string, any[]>()
      const baseFactorFor = async (pid: string, pvid: string, ut: string) => {
        let variants = variantsCache.get(pid)
        if (!variants) {
          const withFactor = await supabase
            .from('product_variants')
            .select('id, unit_type, is_active, quantity_contained, primary_variant_id, base_factor')
            .eq('product_id', pid)
          if (withFactor.error) {
            const legacy = await supabase
              .from('product_variants')
              .select('id, unit_type, is_active, quantity_contained, primary_variant_id')
              .eq('product_id', pid)
            variants = legacy.data || []
          } else {
            variants = withFactor.data || []
          }
          variants = variants.map(v => ({ ...v, unit_type: normalizeUnitType(v.unit_type) }))
          variantsCache.set(pid, variants)
        }
        const scoped = variantsForLine(variants as any[], pvid)
        return saleBaseFactor(normalizeUnitType(ut || 'unit'), scoped)
      }
      const saleStockLines = async (lines: any[], warehouseId: string | null) => {
        const out: { product_id: string; warehouse_id: string | null; quantity: number }[] = []
        for (const l of lines) {
          const pid = String(l?.product_id || '')
          const qty = Number(l?.quantity) || 0
          if (!pid || !qty) continue
          const factor = await baseFactorFor(pid, String(l?.primary_variant_id || ''), String(l?.unit_type || 'unit'))
          out.push({ product_id: pid, warehouse_id: warehouseId, quantity: -(qty * factor) })
        }
        return out
      }

      const existingInvoiceDeductedStock = saleTry.stockBefore === true

      // Stock unifié : la base retire/rend seulement l'ÉCART entre ce que la
      // facture a déjà sorti du stock et ses lignes actuelles (reprise, ligne
      // supprimée, quantité changée). Rejouer la même vente ne déduit rien.
      try {
        await syncReferenceStock({
          referenceType: 'invoice',
          referenceId: String(invoice.id),
          type: 'sale',
          targets: await saleStockLines(currentInvoice.lines?.filter(l => !l.deleted) || [], stockWarehouseId),
          baseline: existingInvoiceDeductedStock
            ? await saleStockLines((existingInvoiceRow?.items || []) as any[], existingInvoiceRow?.warehouse_id || stockWarehouseId)
            : [],
          note: String((invoice as any).invoice_number || ''),
        })
      } catch (stockErr: any) {
        console.error('[STOCK] sync failed', stockErr)
        if (canQueueOffline && isNetworkError(stockErr)) {
          // Connexion coupée après l'enregistrement : la sortie de stock sera
          // faite à l'envoi automatique (la facture et le paiement ne seront
          // pas recréés : mêmes numéros).
          const totalForQueue = totalDue
          const paidForQueue = Number(currentInvoice.paid_amount || 0)
          await queueOfflineSale({
            id: offlineRefs.saleId,
            created_at: new Date().toISOString(),
            invoice: { id: invoice.id, ...buildInvoiceInsert(invoiceNumber, true) },
            client_id: clientId || null,
            total: totalForQueue,
            paid: paidForQueue,
            status: derivedInvoiceStatus,
            payment: null,
            warehouse_id: stockWarehouseId,
          })
        } else {
          alert(`⚠️ تم حفظ البيع لكن لم يتم تحديث المخزون:
${stockErr?.message || stockErr}`)
        }
      }

      // Lignes « مرتجع » du ticket : inscrites dans la page المرتجعات (journal).
      // À la reprise d'une vente, le retour est mis à jour ou annulé.
      if (invoice?.id && (ticketHasReturns || existingInvoiceRow)) {
        try {
          await syncTicketReturn(String(invoice.id))
        } catch (retErr: any) {
          console.error('Retour du ticket non inscrit au journal:', retErr)
          if (ticketHasReturns) alert(`⚠️ تم حفظ البيع والمخزون، لكن المرتجع لم يسجل في صفحة المرتجعات:\n${retErr?.message || retErr}`)
        }
      }

      // Invalidate product cache so UI reflects new stock values
      try {
        Object.keys(sessionStorage).forEach(k => {
          if (k.startsWith(PRODUCTS_CACHE_KEY_PREFIX)) sessionStorage.removeItem(k)
        })
      } catch {}
      // Reload products in background to refresh stock display
      loadProducts(true).catch(() => {})

      // Créer la facture finale avec TVA
      const finalInvoice = {
        ...currentInvoice,
        id: invoice.id,
        invoice_number: invoiceNumber,
        total_with_tva: calculateWithTVA(currentInvoice.total_amount),
        tva_amount: calculateTVA(currentInvoice.total_amount),
        enable_tva: enableTVA,
        tva_rate: tvaRate,
        payment_method: currentInvoice.paid_amount > 0 ? normalizedPaymentMethod : 'credit'
      }

      savedOnServer = true
      // Afficher la facture et la popup d'impression
      setConfirmedInvoice(finalInvoice)
      setShowConfirmationModal(false)

      const shouldReturnToOrders = returnToOrdersAfterSale
      // Toujours proposer l'impression (ticket + facture), y compris pour une
      // vente issue d'une commande. La navigation de retour vers /orders est
      // gérée à la fermeture du modal d'impression.
      setShowInvoiceModal(true)
      setShowPrintTypeModal(true)
      if (shouldReturnToOrders) {
        // Rafraîchir la page commandes au retour
        try { sessionStorage.removeItem('orders_page_cache') } catch {}
      }

      // Réinitialiser pour la prochaine vente
      setCurrentInvoice(null)
      setInvoiceNumber('')
      setSelectedClient(null)
      setPaidAmount(0)
      setOrderEmployeeId(null)
      window.dispatchEvent(new CustomEvent('payment-updated', {
        detail: {
          orderId: currentInvoice.order_id || null,
          invoiceId: invoice.id,
        }
      }))
      window.dispatchEvent(new CustomEvent('order-payment-updated', {
        detail: {
          orderId: currentInvoice.order_id || null,
          invoiceId: invoice.id,
        }
      }))
      await loadProducts(true)
      await refreshCashSessionSummary(cashSession.id)

      // NB: le retour vers /orders (returnToOrdersAfterSale) est effectué à la
      // fermeture du modal d'impression, après impression du ticket/facture.
    } catch (error) {
      console.error('Error:', error)
      // Connexion perdue pendant la vente : elle est gardée sur le PC et
      // terminée automatiquement au retour du réseau (sans doublon)
      if (canQueueOffline && !savedOnServer && isNetworkError(error)) {
        const queued = await recordSaleOffline(offlineRefs)
        if (queued) return
      }
      alert('❌ حدث خطأ')
    } finally {
      setProcessingSale(false)
      processingSaleRef.current = false
    }
  }

  // Fonction d'impression adaptée selon le type
  const handlePrint = (type: 'invoice' | 'ticket' | 'order') => {
    if (!confirmedInvoice) return

    // Créer le contenu HTML selon le type
    let printContent = ''
    
    // Facture complétée un autre jour : chaque produit porte sa date
    const showLineDates = linesHaveSeveralDays(confirmedInvoice.lines)

    if (type === 'invoice') {
      // Facture A4 - Format complet
      printContent = `
        <div style="direction: rtl; font-family: Arial, sans-serif; color: black; max-width: 210mm; margin: 0 auto; padding: 20px;">
          <div style="text-align: center; margin-bottom: 30px; border-bottom: 2px solid black; padding-bottom: 20px;">
            <h1 style="font-size: 28px; margin: 0; color: black;">${companyInfo.company_name_ar || companyInfo.company_name || 'BA9ALINO'}</h1>
            ${companyInfo.ice ? `<p style="margin: 5px 0; color: black;">ICE: ${companyInfo.ice}</p>` : ''}
            ${companyInfo.address_ar ? `<p style="margin: 5px 0; color: black;">${companyInfo.address_ar}</p>` : '<p style="margin: 5px 0; color: black;">المغرب - الدار البيضاء</p>'}
            ${companyInfo.phone ? `<p style="margin: 5px 0; color: black;">الهاتف: ${companyInfo.phone}</p>` : '<p style="margin: 5px 0; color: black;">الهاتف: 0123456789</p>'}
            ${companyInfo.email ? `<p style="margin: 5px 0; color: black;">البريد الإلكتروني: ${companyInfo.email}</p>` : '<p style="margin: 5px 0; color: black;">البريد الإلكتروني: info@ba9alino.ma</p>'}
          </div>
          
          <div style="display: flex; justify-content: space-between; margin-bottom: 30px;">
            <div style="text-align: right;">
              <p style="margin: 5px 0; color: black;"><strong>رقم الفاتورة:</strong> ${confirmedInvoice.invoice_number}</p>
              <p style="margin: 5px 0; color: black;"><strong>التاريخ:</strong> ${new Date(confirmedInvoice.created_at).toLocaleDateString('ar-DZ')}</p>
            </div>
            <div style="text-align: left;">
              <p style="margin: 5px 0; color: black;"><strong>العميل:</strong> ${confirmedInvoice.client_name}</p>
            </div>
          </div>
          
          <table style="width: 100%; border-collapse: collapse; margin-bottom: 30px;">
            <thead>
              <tr style="background: #f0f0f0; border: 1px solid black;">
                <th style="border: 1px solid black; padding: 10px; text-align: center;">الكمية</th>
                <th style="border: 1px solid black; padding: 10px; text-align: center;">الوحدة</th>
                <th style="border: 1px solid black; padding: 10px; text-align: right;">السلعة</th>
                <th style="border: 1px solid black; padding: 10px; text-align: left;">الثمن</th>
                <th style="border: 1px solid black; padding: 10px; text-align: left;">المجموع</th>
              </tr>
            </thead>
            <tbody>
              ${confirmedInvoice.lines.filter(l => !l.deleted).map(line => `
                <tr style="border: 1px solid black;">
                  <td style="border: 1px solid black; padding: 8px; text-align: center; direction: ltr;">${line.quantity}</td>
                  <td style="border: 1px solid black; padding: 8px; text-align: center;">pièce</td>
                  <td style="border: 1px solid black; padding: 8px; text-align: right;">${line.product_name_ar}${isReturnLine(line) ? '<div style="font-size: 12px; font-weight: bold;">مرتجع</div>' : ''}${showLineDates && line.added_at ? `<div style="font-size: 11px;">${shortLineDate(line.added_at)}</div>` : ''}</td>
                  <td style="border: 1px solid black; padding: 8px; text-align: left;">${(line.unit_price || 0).toFixed(2)} MAD</td>
                  <td style="border: 1px solid black; padding: 8px; text-align: left; font-weight: bold;">${(line.total || 0).toFixed(2)} MAD</td>
                </tr>
              `).join('')}
            </tbody>
          </table>
          
          <div style="text-align: left; width: 50%; margin-left: auto;">
            <table style="width: 100%; border-collapse: collapse;">
              <tr style="border: 1px solid black;">
                <td style="border: 1px solid black; padding: 8px; text-align: right;">الإجمالي:</td>
                <td style="border: 1px solid black; padding: 8px; text-align: left; font-weight: bold;">${confirmedInvoice.subtotal.toFixed(2)} MAD</td>
              </tr>
              ${confirmedInvoice.enable_tva ? `
                <tr style="border: 1px solid black;">
                  <td style="border: 1px solid black; padding: 8px; text-align: right;">ضريبة القيمة المضافة (${confirmedInvoice.tva_rate}%):</td>
                  <td style="border: 1px solid black; padding: 8px; text-align: left; font-weight: bold;">${confirmedInvoice.tva_amount.toFixed(2)} MAD</td>
                </tr>
              ` : ''}
              <tr style="border: 1px solid black; background: #f0f0f0;">
                <td style="border: 1px solid black; padding: 10px; text-align: right; font-weight: bold;">${confirmedInvoice.enable_tva ? 'المجموع مع الضريبة:' : 'المجموع:'}</td>
                <td style="border: 1px solid black; padding: 10px; text-align: left; font-weight: bold; font-size: 16px;">${confirmedInvoice.total_with_tva.toFixed(2)} MAD</td>
              </tr>
              <tr style="border: 1px solid black;">
                <td style="border: 1px solid black; padding: 8px; text-align: right;">الدفع:</td>
                <td style="border: 1px solid black; padding: 8px; text-align: left; font-weight: bold;">${confirmedInvoice.paid_amount.toFixed(2)} MAD</td>
              </tr>
              <tr style="border: 1px solid black;">
                <td style="border: 1px solid black; padding: 8px; text-align: right;">الباقي:</td>
                <td style="border: 1px solid black; padding: 8px; text-align: left; font-weight: bold; color: ${confirmedInvoice.total_with_tva - confirmedInvoice.paid_amount > 0 ? 'red' : 'green'};">${(confirmedInvoice.total_with_tva - confirmedInvoice.paid_amount).toFixed(2)} MAD</td>
              </tr>
            </table>
          </div>
          
          <div style="text-align: center; margin-top: 40px; padding-top: 20px; border-top: 1px solid black;">
            <p style="margin: 5px 0; color: black;">شكرا لثقتكم بنا</p>
          </div>
        </div>
      `
    } else if (type === 'ticket' || type === 'order') {
      // Ticket 80mm - Format compact (model-like). Le bon de commande utilise
      // EXACTEMENT la même mise en page que le ticket de vente (demande client),
      // seul le titre du document change.
      const docTitle = type === 'order' ? 'بون الطلب' : 'تذكرة البيع'
      const ticketDate = new Date(confirmedInvoice.created_at)
      const ticketDateStr = ticketDate.toLocaleDateString('fr-FR')
      const ticketTimeStr = ticketDate.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })
      const totalQty = confirmedInvoice.lines.filter(l => !l.deleted && !isReturnLine(l)).reduce((sum, l) => sum + (Number(l.quantity) || 0), 0)
      const totalWithTva = confirmedInvoice.total_with_tva ?? confirmedInvoice.total_amount
      const remaining = (totalWithTva - (confirmedInvoice.paid_amount || 0))
      const debtAmount = remaining > 0 ? remaining : 0

      // Mise en page du ticket 80 mm (zone imprimable réelle ≈ 72 mm) : tout
      // tient dans le cadre, sur une seule ligne (sauf le nom du produit, qui
      // passe à la ligne entre deux mots s'il est trop long),
      // tableau à la manière du bon papier : الكمية | الوحدة | السلعة | السعر | المجموع.
      const esc = (v: any) => String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      const num = (v: any) => Number(v || 0).toFixed(2)
      const qty = (v: any) => String(Number(Number(v || 0).toFixed(3)))
      const one = 'white-space: nowrap; overflow: hidden; text-overflow: ellipsis;'
      // Nom du produit : jamais coupé par « … ». S'il ne tient pas, il passe à
      // la ligne suivante, toujours entre deux mots (un mot n'est jamais coupé).
      // Seul un mot plus large que toute la colonne est découpé, pour ne pas
      // déborder sur le prix ni perdre de lettres.
      const nameCell = 'border: 1px solid #000; padding: 3px 2px; text-align: right; white-space: normal; word-break: normal; overflow-wrap: anywhere; hyphens: none; line-height: 1.25; vertical-align: middle;'
      // Montants : jamais coupés. Écrits de gauche à droite, police réduite
      // selon la longueur (1050.00 tient dans la colonne).
      const money = (v: any) => {
        const t = num(v)
        const size = t.length >= 8 ? 9.5 : t.length >= 7 ? 10.5 : 11.5
        return `<td style="border: 1px solid #000; padding: 3px 0; white-space: nowrap; overflow: visible; text-align: center; direction: ltr; font-size: ${size}px; letter-spacing: -0.2px;">${t}</td>`
      }
      // Quantité et unité : jamais coupées par « … » (avant : 100 -> « 1… »).
      // Sur une ligne, police réduite selon la longueur (100, 1000, 12.5).
      const fitCell = (text: string, sizes: [number, number, number, number], ltr = false) => {
        const len = text.length
        const size = len <= 2 ? sizes[0] : len === 3 ? sizes[1] : len === 4 ? sizes[2] : sizes[3]
        return `<td style="border: 1px solid #000; padding: 3px 0; white-space: nowrap; overflow: visible; text-align: center; ${ltr ? 'direction: ltr; ' : ''}font-size: ${size}px; letter-spacing: -0.3px;">${text}</td>`
      }
      const row = (label: string, value: string, extra = '') => `
            <div style="display: flex; justify-content: space-between; gap: 2mm; ${extra}">
              <div style="${one} flex: 0 0 auto;">${label}</div>
              <div style="${one} flex: 1 1 auto; text-align: left; direction: ltr; unicode-bidi: plaintext;">${value}</div>
            </div>`
      const lines = confirmedInvoice.lines.filter(l => !l.deleted)

      printContent = `
        <div style="direction: rtl; font-family: Arial, Tahoma, sans-serif; color: #000; width: 100%; max-width: 100%; box-sizing: border-box; margin: 0; padding: 1mm 1.5mm; font-size: 14px; line-height: 1.3; font-weight: bold; overflow: hidden;">
          <div style="text-align: center; margin-bottom: 4px;">
            <div style="font-size: 20px; ${one}">${esc(companyInfo.company_name_ar || companyInfo.company_name || 'BA9ALINO')}</div>
            <div style="font-size: 16px; ${one}">${docTitle}</div>
            ${companyInfo.address_ar ? `<div style="font-size: 11px; ${one}">${esc(companyInfo.address_ar)}</div>` : ''}
            ${companyInfo.phone ? `<div style="font-size: 12px; ${one}">${esc(companyInfo.phone)}</div>` : ''}
          </div>

          <div style="border-top: 1px dashed #000; border-bottom: 1px dashed #000; padding: 4px 0; margin: 4px 0; font-size: 12px;">
            ${row('رقم الطلب :', esc(confirmedInvoice.invoice_number))}
            ${row('التاريخ :', `${ticketDateStr} - ${ticketTimeStr}`)}
            ${row('caisse :', esc(warehouseName || ''))}
            ${row('البائع :', `<span style="direction: rtl;">${esc(cashierName || '')}</span>`)}
            ${row('الزبون :', `<span style="direction: rtl;">${esc(confirmedInvoice.client_name || '')}</span>`)}
          </div>

          <table style="width: 100%; table-layout: fixed; border-collapse: collapse; font-size: 12.5px; border: 1px solid #000;">
            <colgroup>
              <col style="width: 11%;" />
              <col style="width: 12%;" />
              <col style="width: 35%;" />
              <col style="width: 19%;" />
              <col style="width: 23%;" />
            </colgroup>
            <thead>
              <tr>
                <th style="border: 1px solid #000; padding: 3px 0; white-space: nowrap; overflow: visible; text-align: center; font-size: 10.5px;">الكمية</th>
                <th style="border: 1px solid #000; padding: 3px 0; white-space: nowrap; overflow: visible; text-align: center; font-size: 10.5px;">الوحدة</th>
                <th style="border: 1px solid #000; padding: 3px 0; white-space: nowrap; overflow: visible; text-align: center; font-size: 10.5px;">السلعة</th>
                <th style="border: 1px solid #000; padding: 3px 0; white-space: nowrap; overflow: visible; text-align: center; font-size: 10.5px;">السعر</th>
                <th style="border: 1px solid #000; padding: 3px 0; white-space: nowrap; overflow: visible; text-align: center; font-size: 10.5px;">المجموع</th>
              </tr>
            </thead>
            <tbody>
              ${lines.map(line => `
                <tr>
                  ${fitCell(qty(line.quantity), [12.5, 11, 9.5, 8], true)}
                  ${fitCell(esc(unitLabel((line as any).unit_type)), [10.5, 10.5, 10, 9.5])}
                  <td style="${nameCell} font-size: ${String(line.product_name_ar || '').length > 30 ? 10.5 : 11.5}px;">${esc(line.product_name_ar)}${isReturnLine(line) ? '<div style="font-size: 10px;">** مرتجع **</div>' : ''}${showLineDates && line.added_at ? `<div style="font-size: 9px; font-weight: normal;">${shortLineDate(line.added_at)}</div>` : ''}</td>
                  ${money(line.unit_price)}
                  ${money(line.total)}
                </tr>
              `).join('')}
            </tbody>
          </table>

          <div style="margin-top: 5px;">
            ${row('المجموع :', `${num(totalWithTva)}`, 'font-size: 19px;')}
            ${Number(confirmedInvoice.discount_amount || 0) > 0 ? row('مبلغ الخصم :', num(confirmedInvoice.discount_amount)) : ''}
            ${row('مجموع المواد :', qty(totalQty), 'margin-top: 3px;')}
          </div>

          <div style="margin-top: 4px; border-top: 1px dashed #000; padding-top: 4px;">
            ${row('الدفع :', num(confirmedInvoice.paid_amount))}
            ${row('الدين :', num(debtAmount))}
          </div>

          <div style="margin-top: 4px; border-top: 1px dashed #000; padding-top: 4px;">
            ${row('حساب قديم :', '0.00')}
            ${row('مجموع الديون :', num(debtAmount))}
          </div>

          <div style="text-align: center; margin-top: 6px; border-top: 1px dashed #000; padding-top: 5px; font-size: 12px;">
            شكرا لثقتكم بنا
          </div>
        </div>
      `
    }

    // Créer une fenêtre d'impression
    const printWindow = window.open('', '_blank')
    if (printWindow) {
      printWindow.document.write(`
        <!DOCTYPE html>
        <html>
        <head>
          <meta charset="UTF-8">
          <title>${type === 'invoice' ? 'فاتورة' : type === 'ticket' ? 'تذكرة' : 'طلب'}</title>
          <style>
            @media print {
              body { margin: 0; }
              @page { ${type === 'invoice' ? 'margin: 10mm;' : 'size: 80mm auto; margin: 0;'} }
            }
            ${type === 'invoice' ? '' : 'html, body { width: 100%; margin: 0; padding: 0; }'}
          </style>
        </head>
        <body>
          ${printContent}
        </body>
        </html>
      `)
      printWindow.document.close()
      printWindow.focus()
      
      // Attendre que le contenu soit chargé avant d'imprimer
      setTimeout(() => {
        printWindow.print()
        // Ne pas fermer automatiquement la popup de choix d'impression
        // L'utilisateur la fermera manuellement avec le bouton "غلق"
      }, 500)
    }
  }

  const cashierName = cashSession
    ? (employees.find(e => e.id === cashSession.employee_id)?.name || '')
    : ''
  const warehouseName = cashSession
    ? (warehouses.find(w => w.id === cashSession.warehouse_id)?.name || '')
    : ''

  return (
    <div className="h-screen flex flex-col md:flex-row gap-2 md:gap-4 phone:gap-2 overflow-hidden relative" dir="rtl">
      <div className="md:hidden flex-shrink-0 flex gap-2 px-2 pt-2">
        {([['products', 'المنتجات'], ['invoice', `الفاتورة (${currentInvoice?.lines?.length || 0})`]] as const).map(([key, label]) => (
          <button
            key={key}
            type="button"
            onClick={() => setPhonePanel(key)}
            className={`flex-1 py-2.5 rounded-lg font-bold text-sm ${phonePanel === key ? 'bg-green-600 text-white' : 'bg-white text-gray-700'}`}
          >
            {label}
          </button>
        ))}
        {cashSession && (
          <button
            type="button"
            onClick={() => setShowSessionDashboard(!showSessionDashboard)}
            className="px-3 rounded-lg bg-white font-bold"
            title="لوحة الجلسة"
          >
            📊
          </button>
        )}
      </div>
      {cashSession && showSessionDashboard && (
        <div className="absolute top-3 left-3 z-50 bg-white rounded-xl shadow-lg p-4 w-[360px] max-w-[calc(100vw-1.5rem)] max-h-[calc(100%-1.5rem)] overflow-y-auto">
          <div className="flex items-center justify-between mb-2">
            <div className="text-sm font-bold text-gray-800">👤 {cashierName}</div>
            <div className="text-sm font-bold text-gray-800">🏬 {warehouseName}</div>
          </div>
          <button
            onClick={() => setShowSessionDashboard(false)}
            className="w-full mb-3 bg-gray-100 hover:bg-gray-200 text-gray-800 py-2 rounded-lg font-bold text-sm"
          >
            إخفاء لوحة الجلسة
          </button>
          <div className="text-xs text-gray-500 mb-3">
            🟢 مفتوحة منذ: {new Date(cashSession.opened_at).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })}
          </div>
          <div className="grid grid-cols-2 gap-2 text-sm">
            <div className="bg-green-50 rounded-lg p-2">
              <div className="text-xs text-gray-500">نقدي</div>
              <div className="font-bold text-green-700">{cashSessionSummary.totalCash.toFixed(2)} MAD</div>
            </div>
            <div className="bg-blue-50 rounded-lg p-2">
              <div className="text-xs text-gray-500">كارت</div>
              <div className="font-bold text-blue-700">{cashSessionSummary.totalCard.toFixed(2)} MAD</div>
            </div>
            <div className="bg-purple-50 rounded-lg p-2">
              <div className="text-xs text-gray-500">تحويل</div>
              <div className="font-bold text-purple-700">{cashSessionSummary.totalTransfer.toFixed(2)} MAD</div>
            </div>
            <div className="bg-orange-50 rounded-lg p-2">
              <div className="text-xs text-gray-500">ديون</div>
              <div className="font-bold text-orange-700">{cashSessionSummary.totalCredit.toFixed(2)} MAD</div>
            </div>
          </div>
          <div className="mt-3 bg-gray-900 text-white rounded-lg p-3">
            <div className="text-xs text-gray-200 mb-1">💵 النقدي النظري</div>
            <div className="text-lg font-bold">{cashSessionSummary.expectedCash.toFixed(2)} MAD</div>
          </div>
          <button
            onClick={() => setShowCloseCashModal(true)}
            className="w-full mt-3 bg-red-600 hover:bg-red-700 text-white py-2 rounded-lg font-bold"
          >
            🔒 إغلاق النقدية
          </button>
        </div>
      )}

      {cashSession && !showSessionDashboard && (
        <button
          onClick={() => setShowSessionDashboard(true)}
          className="absolute top-3 left-3 z-50 hidden md:block phone:md:top-1 phone:md:left-1 phone:md:px-2 phone:md:py-1 phone:md:text-xs bg-white hover:bg-gray-50 border border-gray-200 rounded-xl shadow-lg px-4 py-3 font-bold"
        >
          📊 إظهار لوحة الجلسة
        </button>
      )}

      {showOpenCashModal && (
        <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-[80]" onClick={() => setShowOpenCashModal(false)}>
          <div className="bg-white rounded-2xl shadow-2xl w-[520px] max-w-[92vw] p-6" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between mb-6">
              <span className="inline-block bg-gray-200 text-gray-800 font-bold px-4 py-2 rounded-md">
                فتح النقدية
              </span>
              <button
                onClick={() => setShowOpenCashModal(false)}
                className="text-gray-500 hover:text-gray-700 text-2xl font-bold"
              >
                ✕
              </button>
            </div>

            <div className="space-y-4">
              <div>
                <label className="block text-sm font-bold text-gray-700 mb-2">اسم الموظف</label>
                {isEmployeeMode ? (
                  <div className="w-full p-3 border-2 border-gray-200 rounded-lg bg-gray-50 text-gray-800 font-bold">
                    {employeeNameFromAuth || 'موظف'}
                  </div>
                ) : (
                  <select
                    value={openEmployeeId}
                    onChange={(e) => setOpenEmployeeId(e.target.value)}
                    className="w-full p-3 border-2 border-gray-200 rounded-lg focus:border-green-500 focus:outline-none"
                  >
                    <option value="">اختر الموظف</option>
                    {employees.map((emp) => (
                      <option key={emp.id} value={emp.id}>{emp.name}</option>
                    ))}
                  </select>
                )}
              </div>

              <div>
                <label className="block text-sm font-bold text-gray-700 mb-2">المخزن</label>
                <select
                  value={openWarehouseId}
                  onChange={(e) => setOpenWarehouseId(e.target.value)}
                  className="w-full p-3 border-2 border-gray-200 rounded-lg focus:border-green-500 focus:outline-none"
                >
                  <option value="">اختر المخزن</option>
                  {warehouses.map((w) => (
                    <option key={w.id} value={w.id}>{w.name}</option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-sm font-bold text-gray-700 mb-2">Fond de caisse initial</label>
                <button
                  type="button"
                  onClick={() =>
                    inputPad.open({
                      title: 'Fond de caisse initial',
                      mode: 'decimal',
                      dir: 'ltr',
                      initialValue: openingCashInput || '0',
                      min: 0,
                      onConfirm: (v) => setOpeningCashInput(v),
                    })
                  }
                  className="w-full p-3 border-2 border-gray-200 rounded-lg focus:border-green-500 focus:outline-none bg-white text-left font-bold"
                >
                  {openingCashInput || '0'}
                </button>
              </div>

              <button
                onClick={handleOpenCashSession}
                className="w-full bg-green-600 hover:bg-green-700 text-white py-4 rounded-lg font-bold text-lg"
              >
                Ouvrir la caisse
              </button>
            </div>
          </div>
        </div>
      )}

      {showCloseCashModal && cashSession && (
        <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-[80]" onClick={() => setShowCloseCashModal(false)}>
          <div className="bg-white rounded-2xl shadow-2xl w-[520px] max-w-[92vw] p-6" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between mb-6">
              <span className="inline-block bg-gray-200 text-gray-800 font-bold px-4 py-2 rounded-md">
                إغلاق النقدية
              </span>
              <button
                onClick={() => setShowCloseCashModal(false)}
                className="text-gray-500 hover:text-gray-700 text-2xl font-bold"
              >
                ✕
              </button>
            </div>

            <div className="space-y-3 text-sm">
              <div className="flex justify-between">
                <span className="text-gray-600">Fond initial</span>
                <span className="font-bold">{Number(cashSession.opening_cash || 0).toFixed(2)} MAD</span>
              </div>
              <div className="flex justify-between">
                <span className="text-gray-600">Espèces encaissées</span>
                <span className="font-bold">{cashSessionSummary.totalCash.toFixed(2)} MAD</span>
              </div>
              <div className="flex justify-between">
                <span className="text-gray-600">💰 Cash théorique</span>
                <span className="font-bold">{cashSessionSummary.expectedCash.toFixed(2)} MAD</span>
              </div>
            </div>

            <div className="mt-4 space-y-3">
              <div>
                <label className="block text-sm font-bold text-gray-700 mb-2">Cash réel compté</label>
                <button
                  type="button"
                  onClick={() =>
                    inputPad.open({
                      title: 'Cash réel compté',
                      mode: 'decimal',
                      dir: 'ltr',
                      initialValue: closingCashInput || '0',
                      min: 0,
                      onConfirm: (v) => setClosingCashInput(v),
                    })
                  }
                  className="w-full p-3 border-2 border-gray-200 rounded-lg focus:border-red-500 focus:outline-none bg-white text-left font-bold"
                >
                  {closingCashInput || '0'}
                </button>
                {closingCashInput !== '' && (
                  <div className="text-xs text-gray-600 mt-1">
                    Écart: {(Number(closingCashInput || 0) - cashSessionSummary.expectedCash).toFixed(2)} MAD
                  </div>
                )}
              </div>

              <div>
                <label className="block text-sm font-bold text-gray-700 mb-2">ملاحظة (إجباري إذا كان هناك فرق)</label>
                <button
                  type="button"
                  onClick={() =>
                    inputPad.open({
                      title: 'ملاحظة',
                      mode: 'text',
                      initialValue: closingNoteInput || '',
                      onConfirm: (v) => setClosingNoteInput(v),
                    })
                  }
                  className="w-full p-3 border-2 border-gray-200 rounded-lg focus:border-red-500 focus:outline-none bg-white text-right font-bold whitespace-pre-wrap min-h-[92px]"
                >
                  {closingNoteInput || 'اضغط لإدخال ملاحظة...'}
                </button>
              </div>

              <div className="flex gap-3">
                <button
                  onClick={handleCloseCashSession}
                  className="flex-1 bg-red-600 hover:bg-red-700 text-white py-3 rounded-lg font-bold"
                >
                  Fermer
                </button>
                <button
                  onClick={() => setShowCloseCashModal(false)}
                  className="flex-1 bg-gray-200 hover:bg-gray-300 text-gray-800 py-3 rounded-lg font-bold"
                >
                  Annuler
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
      {/* Liste des produits */}
      <div className={`flex-1 min-h-0 bg-white rounded-xl shadow-lg p-4 phone:p-2 flex-col overflow-hidden ${phonePanel === 'products' ? 'flex' : 'hidden md:flex'}`}>
        <div className="flex items-center justify-between gap-2 mb-3 phone:mb-1">
          <button
            // La caisse est la page d'arrivée après connexion : « retour » suivait
            // l'historique et pouvait ramener à l'écran de connexion. Comme avant :
            // retour à la page d'origine (commande / dettes) sinon à l'ACCUEIL.
            onClick={() => navigate(returnToPath || (isEmployeeMode ? '/employee/dashboard' : '/'))}
            className="p-2 bg-red-600 hover:bg-red-700 text-white font-bold rounded-lg transition-colors flex items-center gap-2"
          >
            <ArrowRight size={20} className="text-white" />
            <span className="text-white">العودة</span>
          </button>
          <div className="relative flex-1">
            <Search className="absolute right-3 top-3 text-gray-400" size={20} />
            <input
              type="text"
              placeholder="ابحث عن منتج أو امسح الباركود..."
              className="w-full pr-10 pl-4 py-2 border-2 border-gray-200 rounded-lg text-lg focus:border-green-500 focus:outline-none"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault()
                  handleBarcodeSearch()
                }
                if (e.key === 'Escape') {
                  e.preventDefault()
                  setSearchQuery('')
                  focusInvoicePanel()
                }
              }}
              ref={searchInputRef}
            />
            {searchQuery && (
              <button
                onClick={() => setSearchQuery('')}
                className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-600"
              >
                <X size={20} />
              </button>
            )}
          </div>
        </div>

        {/* Raccourcis (admin) : produits, achats, dettes… les pages ouvertes le
            plus souvent depuis la caisse, sans repasser par l'accueil. Le ticket
            en cours est sauvegardé automatiquement. */}
        {/* Connexion et ventes en attente d'envoi (caisse hors ligne) */}
        <div className="flex justify-end items-center gap-1 mb-1">
          {!isEmployeeMode && <OpenCommercialSpace labeled />}
          <OfflineModeToggle />
          <OfflineStatusBadge />
        </div>
        {!isEmployeeMode && <QuickLinks compact className="mb-2 pb-1 phone:hidden" />}

        {/* Catégories */}
        <div className="mb-2">
          <div className="flex items-center gap-2">
            <span className="text-xs font-bold text-gray-700 whitespace-nowrap">العائلات:</span>
            <select
              value={selectedCategory ?? '__all__'}
              onChange={(e) => {
                const value = e.target.value
                setSelectedCategory(value === '__all__' ? null : value)
              }}
              className="text-xs border border-gray-300 rounded px-2 py-1 min-w-[190px] bg-white focus:border-green-500 focus:outline-none"
            >
              <option value="__all__">الكل ({products.length})</option>
              <option value="no-category">بدون عائلة ({categoryCounts.noCategoryCount})</option>
              {categories.map((category) => {
                const productCount = categoryCounts.counts.get(category.id) || 0
                return (
                  <option key={category.id} value={category.id}>
                    {category.name_ar} ({productCount})
                  </option>
                )
              })}
            </select>
            {/* Ajouter un nouveau produit (meme formulaire que la page Produits) */}
            <button
              type="button"
              onClick={openAddProductForm}
              className="mr-auto flex items-center gap-1 bg-purple-600 hover:bg-purple-700 text-white text-xs font-bold px-3 py-1.5 rounded-lg transition-colors"
              title="إضافة منتج جديد"
            >
              <Plus size={16} />
              <span>منتج جديد</span>
            </button>
          </div>
        </div>

        {/* Liste des produits */}
        <div className="flex-1 overflow-y-auto">
          {filteredProducts.length > pageSize && (
            <div className="text-xs text-gray-500 text-center py-1 bg-yellow-50 rounded mb-2">
              صفحة {currentPage} / {totalPages} — عرض {visibleProducts.length} من {filteredProducts.length} منتج
            </div>
          )}
          <div className="grid grid-cols-3 sm:grid-cols-4 lg:grid-cols-6 gap-2">
            {visibleProducts.map((product, productIndex) => {
              const unitTypes = getAvailableUnitTypes(product.primary_variant_id, product.id)
              const defaultUnit = defaultSaleUnitFor(product.primary_variant_id, product.id)
              const otherUnits = unitTypes.filter(u => u !== defaultUnit)
              const priceFor = (unit: string) =>
                getProductPrice({ ...product, ...getPricingForPrimaryAndUnitType(product.primary_variant_id, unit, product.id) } as any)
              return (
                <div
                  key={`${product.id}-${product.primary_variant_id}`}
                  role="button"
                  tabIndex={0}
                  onClick={() => addToInvoice(product, { unitType: defaultUnit })}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault()
                      addToInvoice(product, { unitType: defaultUnit })
                    }
                  }}
                  className="p-1.5 rounded border bg-white border-gray-200 hover:border-green-500 hover:shadow transition-all text-right cursor-pointer"
                >
                  <div className="w-full h-24 mb-1 flex items-center justify-center bg-gray-50 rounded overflow-hidden">
                    {product.image_url ? (
                      <img
                        src={fixImageUrl(product.image_url)}
                        alt={product.name_ar}
                        className="w-full h-full object-contain rounded"
                        width={96}
                        height={96}
                        loading={productIndex < 16 ? 'eager' : 'lazy'}
                        fetchpriority={productIndex < 8 ? 'high' : 'auto'}
                        decoding="async"
                        onError={(e) => {
                          e.currentTarget.style.display = 'none'
                          e.currentTarget.parentElement?.classList.add('bg-gray-100')
                        }}
                      />
                    ) : (
                      <div className="w-full h-full flex items-center justify-center bg-gray-100 rounded">
                        <ShoppingCart size={14} className="text-gray-400" />
                      </div>
                    )}
                  </div>
                  <div className="text-[11px] font-bold text-gray-800 leading-tight line-clamp-2 min-h-[30px]">
                    {product.name_ar}
                  </div>
                  <div className="text-[12px] font-bold text-green-600">
                    {priceFor(defaultUnit).toFixed(2)}
                    {defaultUnit !== 'unit' && <span className="text-[10px] text-gray-500 font-normal"> / {unitLabel(defaultUnit)}</span>}
                  </div>
                  {(() => {
                    // Prix d'achat dans la même unité que le prix affiché au-dessus
                    const cost = getCostForPrimaryAndUnitType(product.primary_variant_id, defaultUnit, product.id)
                    return cost > 0 ? (
                      <div className="text-[10px] text-gray-400">
                        شراء: {cost.toFixed(2)}
                      </div>
                    ) : null
                  })()}
                  {otherUnits.length > 0 && (
                    <div className="mt-1 flex flex-wrap gap-1">
                      {otherUnits.map(unit => {
                        const Icon = SALE_UNIT_ICONS[unit]
                        return (
                          <button
                            key={unit}
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation()
                              addToInvoice(product, { unitType: unit })
                            }}
                            title={`بيع ب${unitLabel(unit)}: ${priceFor(unit).toFixed(2)}`}
                            className="flex items-center gap-0.5 rounded border border-green-200 bg-green-50 px-1 py-0.5 text-[10px] font-bold text-green-800 hover:bg-green-100"
                          >
                            {Icon && <Icon size={11} />}
                            {unitLabel(unit)} {priceFor(unit).toFixed(0)}
                          </button>
                        )
                      })}
                    </div>
                  )}
                </div>
              )
            })}
          </div>

          {filteredProducts.length > pageSize && (
            <div className="mt-3 flex items-center justify-center gap-2 pb-2">
              <button
                type="button"
                onClick={() => setCurrentPage((p) => Math.max(1, p - 1))}
                disabled={currentPage <= 1}
                className="px-3 py-1.5 text-xs rounded border border-gray-300 bg-white hover:bg-gray-50 disabled:opacity-50 disabled:cursor-not-allowed"
              >
                السابق
              </button>
              <span className="text-xs font-semibold text-gray-700">
                {currentPage} / {totalPages}
              </span>
              <button
                type="button"
                onClick={() => setCurrentPage((p) => Math.min(totalPages, p + 1))}
                disabled={currentPage >= totalPages}
                className="px-3 py-1.5 text-xs rounded border border-gray-300 bg-white hover:bg-gray-50 disabled:opacity-50 disabled:cursor-not-allowed"
              >
                التالي
              </button>
            </div>
          )}
        </div>
      </div>

      {/* 🧾 FACTURE EN COURS - Nouvelle Interface Professionnelle */}
      <div
        ref={invoicePanelRef}
        tabIndex={-1}
        className={`w-full flex-1 min-h-0 md:flex-none md:w-[440px] phone:md:w-[360px] bg-white rounded-xl shadow-lg p-3 flex-col overflow-auto ${phonePanel === 'invoice' ? 'flex' : 'hidden md:flex'}`}
      >
        {/* EN-TÊTE FACTURE */}
        {currentInvoice ? (
          <>
            {/* Numéro et Statut */}
            <div className="mb-3 pb-3 border-b-2 border-gray-200">
              <div className="flex justify-between items-start mb-2">
                <div>
                  <p className="text-xs text-gray-500">رقم الفاتورة</p>
                  <p className="font-bold text-sm text-gray-800 break-all leading-5">{currentInvoice.invoice_number}</p>
                </div>
                <div className={`px-3 py-1 rounded-full text-xs font-bold text-white ${
                  currentInvoice.status === 'paid' ? 'bg-green-600' :
                  currentInvoice.status === 'partial' ? 'bg-yellow-600' :
                  currentInvoice.status === 'credit' ? 'bg-red-600' :
                  'bg-blue-600'
                }`}>
                  {currentInvoice.status === 'paid' ? 'مدفوعة' :
                   currentInvoice.status === 'partial' ? 'جزئية' :
                   currentInvoice.status === 'credit' ? 'دين' :
                   'مسودة'}
                </div>
              </div>
              <p className="text-[11px] text-gray-500 leading-4">
                {new Date(currentInvoice.created_at).toLocaleString('ar-DZ')}
              </p>
            </div>

            {/* العميل */}
            <div className="mb-3 flex items-stretch gap-2">
            <button
              onClick={() => {
                setClientSearchQuery('') // Réinitialiser la recherche à l'ouverture
                setShowClientModal(true)
              }}
              className="flex-1 min-w-0 p-2 border-2 border-dashed border-gray-300 rounded-lg hover:border-green-500 transition-colors text-right text-sm"
            >
              <p className="text-xs text-gray-500">العميل</p>
              <p className="font-bold text-gray-800">{currentInvoice.client_name}</p>
            </button>
            {selectedClient?.id && selectedClient.company_name_ar !== 'عميل عام' && (
              <button
                type="button"
                onClick={() => setPlaceClient(selectedClient)}
                className="px-3 flex flex-col items-center justify-center gap-0.5 rounded-lg border-2 border-orange-300 bg-orange-50 text-orange-700 text-[10px] font-bold hover:bg-orange-100"
                title="موقع وصورة المحل"
              >
                <Camera size={18} />
                الموقع والصورة
              </button>
            )}
            </div>

            {/* LIGNES FACTURE - TABLEAU PROFESSIONNEL */}
            <div className="mb-2 border-b-2 border-gray-200 pb-2">
              {/* Même produit ajouté deux fois : quantité + 1, ou nouvelle ligne */}
              <button
                type="button"
                aria-pressed={separateLines}
                onClick={() => {
                  const next = !separateLines
                  setSeparateLines(next)
                  try { localStorage.setItem('pos_separate_lines', next ? '1' : '0') } catch {}
                }}
                className={`w-full mb-1.5 px-2 py-1.5 rounded-lg border-2 text-xs font-bold text-right ${
                  separateLines ? 'bg-emerald-600 border-emerald-700 text-white' : 'bg-white border-gray-300 text-gray-700 hover:border-emerald-500'
                }`}
              >
                {separateLines ? '✓ كل منتج في سطر جديد' : 'كل منتج في سطر جديد (الآن: تزيد الكمية)'}
              </button>
              {!currentInvoice.lines || currentInvoice.lines.length === 0 ? (
                <div className="text-center text-gray-400 py-8 text-sm">
                  لا توجد منتجات
                </div>
              ) : (
                <div className="text-[11px]">
                  {/* En-tête du tableau */}
                  <div className="grid grid-cols-12 gap-0.5 mb-1 pb-1 border-b border-gray-300 font-bold text-gray-700 text-[11px]">
                    <div className="col-span-5">المنتج</div>
                    <div className="col-span-2 text-center">الثمن</div>
                    <div className="col-span-2 text-center">الكمية</div>
                    <div className="col-span-2 text-center">المجموع</div>
                    <div className="col-span-1 text-center">حذف</div>
                  </div>
                  
                  {/* Lignes du tableau */}
                  <div className="space-y-0.5">
                    {currentInvoice.lines?.map((line) => (
                      <div
                        key={line.id}
                        className={`grid grid-cols-12 gap-0.5 p-0.5 rounded border transition-colors items-center ${
                          isReturnLine(line) ? 'bg-orange-50 border-orange-400' : 'bg-gray-50 border-gray-200'
                        } ${
                          line.deleted ? 'opacity-60' : 'hover:border-green-500 hover:bg-green-50'
                        }`}
                      >
                        {/* Produit */}
                        <div className="col-span-5 flex items-center gap-1">
                          {/* Vignette image */}
                          {line.image_url ? (
                            <img
                              src={fixImageUrl(line.image_url)}
                              alt={line.product_name_ar}
                              className="w-6 h-6 object-contain rounded border border-gray-300"
                              onError={(e) => {
                                e.currentTarget.style.display = 'none'
                              }}
                            />
                          ) : (
                            <div className="w-6 h-6 bg-gray-100 rounded border border-gray-300 flex items-center justify-center">
                              <ShoppingCart size={12} className="text-gray-400" />
                            </div>
                          )}
                          
                          <div className="flex-1 min-w-0">
                            <button
                              onClick={() => {
                                if (!line.deleted) openEditInvoiceLineModal(line)
                              }}
                              className={`w-full font-semibold truncate text-left text-[11px] ${line.deleted ? 'text-gray-500 line-through cursor-not-allowed' : 'text-gray-800 hover:text-green-700 hover:underline'}`}
                              type="button"
                            >
                              {line.product_name_ar}
                            </button>
                            <div className="mt-0.5 flex flex-wrap gap-1">
                              {!line.deleted && (
                                <button
                                  type="button"
                                  onClick={() => duplicateInvoiceLine(line.id)}
                                  className="px-1.5 py-0.5 rounded text-[9px] font-bold border bg-emerald-50 text-emerald-700 border-emerald-300 hover:bg-emerald-100"
                                  title="نفس المنتج في سطر جديد"
                                >
                                  + سطر
                                </button>
                              )}
                              {/* Produit déjà vendu dans cette facture : le bouton « إرجاع » plus bas s'en charge */}
                              {!line.deleted && (isReturnLine(line) || !(returnInfo && line.from_saved)) && (
                                <button
                                  type="button"
                                  aria-pressed={isReturnLine(line)}
                                  onClick={() => toggleReturnLine(line.id)}
                                  className={`px-1.5 py-0.5 rounded text-[9px] font-bold border ${
                                    isReturnLine(line)
                                      ? 'bg-orange-600 text-white border-orange-700'
                                      : 'bg-orange-50 text-orange-700 border-orange-300 hover:bg-orange-100'
                                  }`}
                                  title={isReturnLine(line) ? 'اضغط لإلغاء المرتجع' : 'الزبون يرجع هذا المنتج: ينقص من المجموع ويرجع إلى المخزون'}
                                >
                                  {isReturnLine(line) ? '✓ مرتجع' : 'مرتجع'}
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={() => !line.deleted && toggleGiftLine(line.id)}
                                className={`px-1.5 py-0.5 rounded text-[9px] font-bold border ${
                                  line.deleted || isReturnLine(line)
                                    ? 'bg-gray-100 text-gray-400 border-gray-200 cursor-not-allowed'
                                    : line.is_gift
                                      ? 'bg-amber-500 text-white border-amber-600'
                                      : 'bg-amber-50 text-amber-700 border-amber-200 hover:bg-amber-100'
                                }`}
                                disabled={!!line.deleted || isReturnLine(line)}
                              >
                                هدية
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  if (line.deleted) return
                                  inputPad.open({
                                    title: 'خصم المنتج (%)',
                                    mode: 'number',
                                    min: 0,
                                    max: 100,
                                    initialValue: String(line.discount_percent || 0),
                                    onConfirm: (v) => applyLineDiscount(line.id, parseFloat(v) || 0),
                                  })
                                }}
                                className={`px-1.5 py-0.5 rounded text-[9px] font-bold border ${
                                  line.deleted
                                    ? 'bg-gray-100 text-gray-400 border-gray-200 cursor-not-allowed'
                                    : 'bg-blue-50 text-blue-700 border-blue-200 hover:bg-blue-100'
                                }`}
                                disabled={!!line.deleted}
                              >
                                خصم
                              </button>
                              {(line.discount_percent || 0) > 0 && !line.is_gift && (
                                <span className="text-[9px] font-semibold text-blue-700 bg-blue-50 border border-blue-200 rounded px-1.5 py-0.5">
                                  -{line.discount_percent}%
                                </span>
                              )}
                              {line.is_gift && (
                                <span className="text-[9px] font-semibold text-amber-700 bg-amber-50 border border-amber-200 rounded px-1.5 py-0.5">
                                  هدية مجانية
                                </span>
                              )}
                              {normalizeUnitType(line.unit_type) !== 'unit' && (
                                <span className="text-[9px] font-bold text-green-800 bg-green-50 border border-green-200 rounded px-1.5 py-0.5">
                                  {unitLabel(line.unit_type)}
                                </span>
                              )}
                              {/* Date du produit : vente reprise, ou produits de jours différents */}
                              {line.added_at && (currentInvoice.is_edit || linesHaveSeveralDays(currentInvoice.lines)) && (
                                <span className={`text-[9px] font-bold rounded px-1.5 py-0.5 border ${
                                  currentInvoice.is_edit && !line.from_saved
                                    ? 'text-emerald-800 bg-emerald-100 border-emerald-300'
                                    : 'text-gray-600 bg-white border-gray-300'
                                }`}>
                                  {currentInvoice.is_edit && !line.from_saved ? 'جديد · ' : ''}{shortLineDate(line.added_at)}
                                </span>
                              )}
                              {returnInfo && line.from_saved && !line.deleted && !line.is_gift && !isReturnLine(line) && (() => {
                                const k = returnLineKey(line)
                                const back = returnInfo.returned[k] || 0
                                return (
                                  <>
                                    <button
                                      type="button"
                                      onClick={() => setReturnLineKeyOpen(k)}
                                      className="px-1.5 py-0.5 rounded text-[9px] font-bold border bg-orange-50 text-orange-700 border-orange-300 hover:bg-orange-100"
                                      title="إرجاع هذا المنتوج (يرجع إلى المخزون)"
                                    >
                                      إرجاع
                                    </button>
                                    {back > 0 && (
                                      <span className="text-[9px] font-bold text-orange-800 bg-orange-100 border border-orange-300 rounded px-1.5 py-0.5">
                                        مرتجع {Number(back.toFixed(3))}
                                      </span>
                                    )}
                                  </>
                                )
                              })()}
                            </div>
                            {/* Dernier prix vendu à ce client pour ce produit : un clic l'applique */}
                            {!line.deleted && !line.is_gift && (() => {
                              const last = lastClientSaleFor(line)
                              if (!last) return null
                              const same = Math.abs(last.price - Number(line.unit_price || 0)) < 0.005
                              const dateLabel = last.date ? new Date(last.date).toLocaleDateString('fr-FR', { day: '2-digit', month: '2-digit', year: '2-digit' }) : ''
                              return (
                                <button
                                  type="button"
                                  disabled={same}
                                  onClick={() => applyLastClientPrice(line.id, last.price)}
                                  title={same ? 'نفس الثمن المطبق آخر مرة' : `تطبيق ${last.price.toFixed(2)} (فاتورة ${last.invoiceNumber})`}
                                  className={`mt-0.5 w-full text-right text-[10px] rounded px-1.5 py-0.5 border ${
                                    same
                                      ? 'bg-gray-50 text-gray-500 border-gray-200 cursor-default'
                                      : 'bg-orange-50 text-orange-800 border-orange-300 hover:bg-orange-100 font-bold'
                                  }`}
                                >
                                  آخر ثمن لهذا الزبون: {last.price.toFixed(2)}{dateLabel ? ` · ${dateLabel}` : ''}{same ? ' ✓' : ' ← تطبيق'}
                                </button>
                              )
                            })()}
                          </div>
                        </div>
                        
                        {/* Prix unitaire */}
                        <button
                          onClick={() => {
                            if (!line.deleted) openEditInvoiceLineModal(line)
                          }}
                          className={`col-span-2 text-center ${line.deleted ? 'text-gray-500 line-through cursor-not-allowed' : 'text-gray-600 hover:text-green-700 hover:underline'}`}
                          type="button"
                          disabled={!!line.deleted}
                        >
                          {line.deleted ? '0.00' : (line.unit_price || 0).toFixed(2)}
                        </button>
                        
                        {/* Quantité avec boutons */}
                        <div className="col-span-2 flex items-center justify-center gap-0.5">
                          <button
                            onClick={() => {
                              if (!line.deleted) updateInvoiceLineQuantity(line.id, Math.abs(line.quantity) - 1)
                            }}
                            className={`w-5 h-5 rounded text-xs font-bold ${
                              line.deleted ? 'bg-gray-100 text-gray-400 cursor-not-allowed' : 'bg-gray-200 hover:bg-gray-300'
                            }`}
                            disabled={!!line.deleted}
                          >
                            −
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              if (line.deleted) return
                              const decimal = allowsDecimalQuantity(line.unit_type)
                              inputPad.open({
                                title: `الكمية (${unitLabel(line.unit_type)})`,
                                mode: decimal ? 'decimal' : 'number',
                                dir: 'ltr',
                                initialValue: String(Math.abs(line.quantity) || 1),
                                min: decimal ? 0.001 : 1,
                                onConfirm: (v) =>
                                  updateInvoiceLineQuantity(line.id, decimal ? Number((parseFloat(v) || 1).toFixed(3)) : parseInt(v) || 1),
                              })
                            }}
                            className={`w-10 text-center text-xs font-bold border border-gray-200 rounded py-1 ${
                              line.deleted ? 'bg-gray-100 text-gray-400 cursor-not-allowed' : 'bg-white hover:bg-gray-50'
                            }`}
                            disabled={!!line.deleted}
                          >
                            <span dir="ltr">{line.deleted ? 0 : Number(Number(line.quantity).toFixed(3))}</span>
                          </button>
                          <button
                            onClick={() => {
                              if (!line.deleted) updateInvoiceLineQuantity(line.id, Math.abs(line.quantity) + 1)
                            }}
                            className={`w-5 h-5 rounded text-xs font-bold ${
                              line.deleted ? 'bg-gray-100 text-gray-400 cursor-not-allowed' : 'bg-green-600 hover:bg-green-700 text-white'
                            }`}
                            disabled={!!line.deleted}
                          >
                            +
                          </button>
                        </div>
                        
                        {/* Total ligne */}
                        <div className={`col-span-2 text-center font-bold ${line.deleted ? 'text-gray-500 line-through' : isReturnLine(line) ? 'text-orange-700' : 'text-green-600'}`} dir="ltr">
                          {(line.deleted ? 0 : (line.total || 0)).toFixed(2)}
                        </div>
                        
                        {/* Bouton supprimer */}
                        <div className="col-span-1 flex justify-center">
                          <button
                            onClick={() => (line.deleted ? restoreInvoiceLine(line.id) : removeInvoiceLine(line.id))}
                            className={`w-5 h-5 rounded flex items-center justify-center text-xs font-bold ${
                              line.deleted ? 'bg-gray-500 hover:bg-gray-600 text-white' : 'bg-red-500 hover:bg-red-600 text-white'
                            }`}
                          >
                            {line.deleted ? '↺' : '✕'}
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>

            <div className="space-y-2">
              {/* RÉSUMÉ FINANCIER */}
              <div className="p-1.5 rounded-lg border border-gray-200 bg-gray-50 space-y-0.5">
                <div className="flex justify-between text-[11px]">
                  <span className="text-gray-600">الإجمالي:</span>
                  <span className="font-bold text-gray-800">{currentInvoice.subtotal.toFixed(2)} MAD</span>
                </div>
                <div className="flex items-center justify-between text-[11px]">
                  <span className="text-gray-600">خصم الفاتورة:</span>
                  <div className="flex items-center gap-2">
                    {currentInvoice.discount_percent ? (
                      <span className="text-[10px] font-semibold text-blue-700">
                        -{((currentInvoice.subtotal || 0) * (currentInvoice.discount_percent / 100)).toFixed(2)} MAD
                      </span>
                    ) : null}
                    <button
                      type="button"
                      onClick={() =>
                        inputPad.open({
                          title: 'خصم الفاتورة (%)',
                          mode: 'number',
                          min: 0,
                          max: 100,
                          initialValue: String(currentInvoice.discount_percent || 0),
                          onConfirm: (v) => applyInvoiceDiscount(parseFloat(v) || 0),
                        })
                      }
                      className="text-[10px] font-bold text-blue-700 bg-blue-50 border border-blue-200 rounded px-1.5 py-0.5 hover:bg-blue-100"
                    >
                      {currentInvoice.discount_percent || 0}%
                    </button>
                  </div>
                </div>
                {(currentInvoice.discount_amount || 0) > 0 && (
                  <div className="flex justify-between text-[11px] text-blue-700">
                    <span>قيمة الخصم:</span>
                    <span>-{(currentInvoice.discount_amount || 0).toFixed(2)} MAD</span>
                  </div>
                )}
                <div className="flex justify-between text-sm font-bold text-green-600">
                  <span>المجموع:</span>
                  <span>{currentInvoice.total_amount.toFixed(2)} MAD</span>
                </div>
                <div className="flex justify-between text-[11px] font-semibold text-gray-700">
                  <span>المبلغ المدفوع:</span>
                  <span>{(paidAmount ?? 0).toFixed(2)} MAD</span>
                </div>
                <div className="flex justify-between text-[11px] font-semibold text-gray-700">
                  <span>الباقي:</span>
                  <span className={currentInvoice.remaining_amount > 0 ? 'text-red-600' : 'text-green-600'}>
                    {currentInvoice.remaining_amount.toFixed(2)} MAD
                  </span>
                </div>
              </div>

              {/* ZONE PAIEMENT */}
              <div className="p-1.5 rounded-lg border border-gray-200 bg-white space-y-1.5">
                <div>
                  <label className="text-[11px] font-bold text-gray-600 block mb-1">المبلغ المدفوع:</label>
                  <button
                    type="button"
                    onClick={() =>
                      inputPad.open({
                        title: 'المبلغ المدفوع',
                        mode: 'decimal',
                        dir: 'ltr',
                        initialValue: String(paidAmount ?? 0),
                        min: 0,
                        onConfirm: (v) => updatePaidAmount(parseFloat(v) || 0),
                      })
                    }
                    className="w-full p-1 border-2 border-gray-200 rounded-lg font-bold text-[11px] focus:border-green-500 focus:outline-none bg-gray-50 text-left"
                  >
                    {(paidAmount ?? 0).toFixed(2)}
                  </button>
                </div>
                <div className="flex items-center justify-between rounded-lg px-2 py-1 bg-gray-100">
                  <span className="text-[11px] font-bold text-gray-600">الباقي:</span>
                  <span className={`text-sm font-extrabold ${currentInvoice.remaining_amount > 0 ? 'text-red-600' : 'text-green-600'}`}>
                    {currentInvoice.remaining_amount.toFixed(2)} MAD
                  </span>
                </div>
              </div>
            </div>

            {/* BOUTONS ACTIONS */}
            <div className="mt-4 space-y-2 sticky phone:md:static bottom-0 bg-white pt-2">
              <div className="grid grid-cols-2 gap-2">
                <button
                  onClick={() => {
                    setCurrentInvoice(null)
                    setInvoiceNumber('')
                  }}
                  className="bg-gray-500 hover:bg-gray-600 text-white py-1 rounded font-bold text-xs transition-all"
                >
                  جديدة
                </button>
                <button
                  onClick={async () => {
                    if (currentInvoice.order_id) {
                      alert('هذا طلب محفوظ من قبل، لا يحتاج إلى الانتظار.\nلحفظ التعديلات اضغط « حفظ تعديلات الطلب (بدون بيع) ».')
                      return
                    }
                    if (holdingRef.current) return
                    if (currentInvoice.lines && currentInvoice.lines.length > 0) {
                    holdingRef.current = true
                    try {
                      // Get or create general client
                      let clientId: string | undefined
                      try {
                        clientId = (await resolveSaleClientId(
                          selectedClient?.id || currentInvoice.client_id,
                          selectedClient?.company_name_ar || selectedClient?.company_name_en || currentInvoice.client_name,
                          { strict: true },
                        )) || undefined
                      } catch (clientErr: any) {
                        if (clientErr instanceof ClientNotResolvedError) { alert(clientErr.message); return }
                        throw clientErr
                      }

                      const resolvedClientName = selectedClient?.company_name_ar || selectedClient?.company_name_en || currentInvoice.client_name || 'عميل عام'
                      const content = {
                        client_id: clientId,
                        client_name: resolvedClientName,
                        subtotal: currentInvoice.subtotal || 0,
                        total_amount: currentInvoice.total_amount || 0,
                        paid_amount: currentInvoice.paid_amount || 0,
                        remaining_amount: (currentInvoice.total_amount || 0) - (currentInvoice.paid_amount || 0),
                        payment_method: currentInvoice.payment_method || 'cash',
                        discount_percent: currentInvoice.discount_percent || null,
                        discount_amount: currentInvoice.discount_amount || null,
                        items: currentInvoice.lines?.filter(line => !line.deleted).map(line => ({
                          product_id: line.product_id,
                          primary_variant_id: (line as any).primary_variant_id,
                          unit_type: (line as any).unit_type || 'unit',
                          product_name: line.product_name_ar,
                          quantity: line.quantity,
                          unit_price: line.unit_price,
                          total: line.total,
                          added_at: line.added_at || null
                        }))
                      }

                      // Ticket repris : la MÊME ligne est mise à jour. Avant, chaque
                      // « انتظار » créait une facture de plus (même client, même montant).
                      let held: { id: string; invoice_number: string } | null = null
                      if (isSavedInvoiceId(currentInvoice.id)) {
                        const { data: saved, error: savedError } = await supabase
                          .from('invoices')
                          .select('id, invoice_number, status, cash_session_id, order_id')
                          .eq('id', currentInvoice.id)
                          .maybeSingle()
                        if (savedError) throw savedError
                        if (saved && !isHeldTicket(saved)) {
                          alert(`هذه الفاتورة مسجلة من قبل في المبيعات (${saved.invoice_number || ''}).\nلا يمكن وضعها في الانتظار حتى لا تتكرر. لحفظ التعديلات اضغط « تأكيد البيع »، أو « جديدة » للخروج بدون تغيير.`)
                          return
                        }
                        if (saved) {
                          const { error } = await supabase.from('invoices').update(content).eq('id', saved.id)
                          if (error) throw error
                          held = saved
                        }
                      }
                      if (!held) {
                        const newInvoiceNumber = generateInvoiceNumber()
                        const { data, error } = await supabase
                          .from('invoices')
                          .insert({
                            ...content,
                            invoice_number: newInvoiceNumber,
                            status: 'draft',
                            invoice_date: new Date().toISOString(),
                            due_date: new Date().toISOString(),
                            created_at: new Date().toISOString(),
                            order_id: null,
                            employee_id: isEmployeeMode ? employeeIdFromAuth : null,
                          })
                          .select()
                          .single()
                        if (error) throw error
                        held = { id: data.id, invoice_number: newInvoiceNumber }
                      }

                      // Update local state - new invoice should be at the top
                      const heldTicket = { ...currentInvoice, client_id: clientId || null, client_name: resolvedClientName, status: 'draft' as const, id: held.id, invoice_number: held.invoice_number }
                      setOnHoldInvoices(prev => [heldTicket, ...prev.filter(inv => inv.id !== heldTicket.id)])
                      setCurrentInvoice(null)
                      setInvoiceNumber('')
                      setSelectedClient(null)
                      setPaidAmount(0)
                      alert('✅ تم حفظ الفاتورة في الانتظار بنجاح')
                    } catch (error) {
                      console.error('Error putting invoice on hold:', error)
                      alert('❌ حدث خطأ أثناء حفظ الفاتورة في الانتظار')
                    } finally {
                      holdingRef.current = false
                    }
                  }
                }}
                disabled={!currentInvoice.lines || currentInvoice.lines.length === 0}
                className="bg-orange-500 hover:bg-orange-600 text-white py-1 rounded font-bold text-xs disabled:opacity-50 transition-all"
              >
                  انتظار
                </button>
              </div>
              <button
                onClick={() => setShowDraftsModal(true)}
                className="bg-blue-500 hover:bg-blue-600 text-white py-2 rounded font-bold text-xs transition-all w-full"
              >
                قائمة الانتظار ({onHoldInvoices.length})
              </button>
              {currentInvoice.order_id && (
                <button
                  onClick={saveOrderChanges}
                  disabled={savingOrderChanges || !currentInvoice.lines || currentInvoice.lines.length === 0}
                  className="bg-indigo-600 hover:bg-indigo-700 text-white py-2 rounded-lg font-bold text-sm disabled:opacity-50 transition-all w-full"
                  title="حفظ التعديلات على الطلب بدون بيع وبدون تغيير الحالة"
                >
                  {savingOrderChanges ? '...' : 'حفظ تعديلات الطلب (بدون بيع)'}
                </button>
              )}
              <button
                onClick={handleCheckout}
                disabled={!currentInvoice.lines || currentInvoice.lines.length === 0}
                className="bg-green-600 hover:bg-green-700 text-white py-3 rounded-lg font-bold text-sm disabled:opacity-50 transition-all w-full"
              >
                {currentInvoice.order_id ? 'تأكيد البيع والتسليم' : 'تأكيد البيع'}
              </button>
            </div>
          </>
        ) : (
          <div className="flex flex-col items-center justify-center h-full text-center">
            <p className="text-gray-400 text-sm mb-4">لا توجد فاتورة في الانتظار</p>
            <button
              onClick={() => createNewInvoice()}
              className="bg-green-600 hover:bg-green-700 text-white px-4 py-2 rounded-lg font-bold"
            >
              إنشاء فاتورة جديدة
            </button>
          </div>
        )}
      </div>

      {/* Modal sélection client */}
      {showClientModal && (
        <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50" onClick={() => setShowClientModal(false)}>
          <div className="bg-white rounded-xl p-6 w-96 max-h-96 overflow-auto" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between mb-4">
              <h3 className="text-xl font-bold text-gray-800">اختر عميل</h3>
              <button
                onClick={() => {
                  setShowClientModal(false)
                  setShowAddClientModal(true)
                }}
                className="bg-green-600 hover:bg-green-700 text-white px-4 py-2 rounded-lg font-bold text-sm transition-colors"
              >
                إضافة عميل جديد
              </button>
            </div>
            
            {/* Barre de recherche client */}
            <div className="mb-4">
              <div className="relative">
                <Search className="absolute right-3 top-1/2 transform -translate-y-1/2 text-gray-400" size={20} />
                <input
                  type="text"
                  placeholder="البحث عن عميل..."
                  value={clientSearchQuery}
                  onChange={(e) => setClientSearchQuery(e.target.value)}
                  className="w-full pr-10 pl-4 py-2 border border-gray-300 rounded-lg focus:border-green-500 focus:outline-none text-right"
                  dir="rtl"
                />
                {clientSearchQuery && (
                  <button
                    onClick={() => setClientSearchQuery('')}
                    className="absolute left-3 top-1/2 transform -translate-y-1/2 text-gray-400 hover:text-gray-600"
                  >
                    <X size={16} />
                  </button>
                )}
              </div>
            </div>
            
            <div className="space-y-2">
              {filteredClients.length === 0 ? (
                <div className="text-center text-gray-500 py-8">
                  {clientSearchQuery ? 'لا توجد نتائج للبحث' : 'لا توجد عملاء'}
                </div>
              ) : (
                filteredClients.map(client => (
                  <button
                    key={client.id}
                    onClick={() => handleSelectClient(client)}
                    className="w-full text-right p-3 hover:bg-green-100 rounded-lg transition-colors text-gray-800 font-medium border-2 border-gray-200"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="flex-1 truncate">{client.company_name_ar || client.company_name_en || client.name_ar || client.name || 'عميل بدون اسم'}</span>
                      {client.subscription_tier && (
                        <span className="text-xs px-2 py-1 rounded-full bg-gray-100 text-gray-700 border">{getCategoryLabelArabic(client.subscription_tier)}</span>
                      )}
                    </div>
                  </button>
                ))
              )}
            </div>
          </div>
        </div>
      )}

      {/* Modal d'édition ligne facture */}
      {showEditInvoiceLineModal && editingInvoiceLine && (
        <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50 p-2" onClick={() => handleEditInvoiceLineCancel()}>
          <div className="bg-white rounded-xl shadow-2xl w-full max-w-[95vw] sm:w-[420px] max-h-[95vh] overflow-hidden flex flex-col" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between p-3 border-b border-gray-200">
              <h3 className="text-base font-bold text-gray-800">{editingInvoiceLine.product_name_ar}</h3>
              <div className="flex items-center gap-2">
                {/* Achat (carton, kilo…) et prix de vente de chaque unité */}
                <button
                  type="button"
                  onClick={() => setUnitsProductId(editingInvoiceLine.product_id)}
                  className="flex items-center gap-1 bg-amber-500 hover:bg-amber-600 text-white text-xs font-bold px-3 py-1.5 rounded-lg transition-colors"
                  title="الوحدات والأثمنة"
                >
                  <Boxes size={14} />
                  <span>الوحدات</span>
                </button>
                {/* Modifier le produit lui-meme (meme formulaire que la page Produits) */}
                <button
                  type="button"
                  onClick={() => openEditProductForm(editingInvoiceLine.product_id)}
                  className="flex items-center gap-1 bg-purple-600 hover:bg-purple-700 text-white text-xs font-bold px-3 py-1.5 rounded-lg transition-colors"
                  title="تعديل المنتج"
                >
                  <FileText size={14} />
                  <span>تعديل المنتج</span>
                </button>
                <button onClick={handleEditInvoiceLineCancel} className="text-gray-500 hover:text-gray-700 transition-colors">
                  <X size={20} />
                </button>
              </div>
            </div>

            <div className="p-3 overflow-y-auto flex-1">
              <div className="space-y-3">
                <button
                  type="button"
                  onClick={() => setUnitsProductId(editingInvoiceLine.product_id)}
                  className="w-full flex items-center gap-2 rounded-xl border-2 border-amber-300 bg-amber-50 hover:bg-amber-100 px-3 py-2 text-right"
                >
                  <Boxes size={22} className="text-amber-600 flex-shrink-0" />
                  <span className="flex-1">
                    <span className="block text-sm font-bold text-amber-900">الكرتون، العدد، ثمن الشراء وأثمنة البيع</span>
                    <span className="block text-[11px] text-amber-700">اضغط لتعديل وحدات هذا المنتج</span>
                  </span>
                </button>
                <div>
                  <label className="block text-xs font-bold text-gray-700 mb-1">الكمية ({unitLabel(editLineUnitType)})</label>
                  <button
                    type="button"
                    onClick={() => {
                      const decimal = allowsDecimalQuantity(editLineUnitType)
                      inputPad.open({
                        title: `الكمية (${unitLabel(editLineUnitType)})`,
                        mode: decimal ? 'decimal' : 'number',
                        dir: 'ltr',
                        initialValue: editLineQuantity || '1',
                        min: decimal ? 0.001 : 1,
                        onConfirm: (v) =>
                          setEditLineQuantity(String(decimal ? Number((parseFloat(v) || 1).toFixed(3)) : parseInt(v) || 1)),
                      })
                    }}
                    className="w-full p-2.5 border border-gray-200 rounded-lg hover:border-green-500 focus:border-green-500 focus:outline-none transition-colors text-left bg-gray-50"
                  >
                    <span className="text-base font-semibold text-gray-800">{editLineQuantity || '1'}</span>
                  </button>
                </div>

                <div>
                  <label className="block text-xs font-bold text-gray-700 mb-1">الثمن (MAD)</label>
                  <button
                    type="button"
                    onClick={() =>
                      inputPad.open({
                        title: 'الثمن (MAD)',
                        mode: 'decimal',
                        dir: 'ltr',
                        initialValue: editLinePrice || '0',
                        min: 0,
                        onConfirm: (v) => setEditLinePrice((parseFloat(v) || 0).toFixed(2)),
                      })
                    }
                    className="w-full p-2.5 border border-gray-200 rounded-lg hover:border-green-500 focus:border-green-500 focus:outline-none transition-colors text-left bg-gray-50"
                  >
                    <span className="text-base font-semibold text-gray-800">{editLinePrice || '0.00'}</span>
                  </button>
                </div>

                {/* Prix d'achat (lecture seule) + marge — dépend du نوع البيع sélectionné */}
                {(() => {
                  const pid = (editingInvoiceLine as any).primary_variant_id
                  const cost = getCostForPrimaryAndUnitType(pid, editLineUnitType, editingInvoiceLine.product_id)
                  if (cost <= 0) return null
                  const sale = parseFloat(editLinePrice || '0') || 0
                  const margin = sale - cost
                  return (
                    <div className="flex items-center justify-between bg-amber-50 border border-amber-200 rounded-lg px-2.5 py-2 text-xs">
                      <span className="font-bold text-amber-800">ثمن الشراء: {cost.toFixed(2)} MAD</span>
                      {sale > 0 && (
                        <span className={margin >= 0 ? 'text-green-700 font-bold' : 'text-red-600 font-bold'}>
                          الهامش: {margin.toFixed(2)}
                        </span>
                      )}
                    </div>
                  )
                })()}

                {/* Stock restant par prix d'achat (le plus ancien est vendu en premier) */}
                {(lineLots.loading || lineLots.lots.length > 0) && (() => {
                  const pid = (editingInvoiceLine as any).primary_variant_id
                  const factor = saleBaseFactor(editLineUnitType, saleVariantsFor(pid, editingInvoiceLine.product_id))
                  const sameUnit = Math.abs(factor - 1) < 1e-9
                  return (
                    <div className="border border-gray-200 rounded-lg p-2.5 text-xs space-y-1.5">
                      <div className="font-bold text-gray-700">المخزون حسب ثمن الشراء</div>
                      {lineLots.loading ? (
                        <div className="text-gray-400">جارٍ الحساب…</div>
                      ) : (
                        lineLots.lots.map((lot, i) => (
                          <div
                            key={`${lot.date}-${i}`}
                            className={`flex items-center justify-between rounded px-2 py-1 ${i === 0 ? 'bg-amber-50 text-amber-900' : 'bg-gray-50 text-gray-700'}`}
                          >
                            <span>
                              {lot.date ? new Date(lot.date).toLocaleDateString('fr-MA') : 'بدون فاتورة شراء'}
                              {i === 0 && lineLots.lots.length > 1 && <span className="font-bold"> · يباع الآن</span>}
                            </span>
                            <span className="font-bold" dir="ltr">
                              {(lot.unitCost * factor).toFixed(2)} MAD{!sameUnit && ` / ${unitLabel(editLineUnitType)}`} · {lot.remaining}
                              {!sameUnit && factor > 0 && ` (${Number((lot.remaining / factor).toFixed(2))} ${unitLabel(editLineUnitType)})`}
                            </span>
                          </div>
                        ))
                      )}
                    </div>
                  )
                })()}

                <div>
                  <label className="block text-xs font-bold text-gray-700 mb-1">نوع البيع</label>
                  <div className="grid grid-cols-3 gap-1.5">
                    {(() => {
                      const pid = (editingInvoiceLine as any).primary_variant_id
                      const available = getAvailableUnitTypes(pid, editingInvoiceLine.product_id)

                      return available.map((t) => {
                        const Icon = SALE_UNIT_ICONS[t]
                        return (
                          <button
                            key={t}
                            type="button"
                            onClick={() => {
                              setEditLineUnitType(t)
                              if (!allowsDecimalQuantity(t)) {
                                setEditLineQuantity(String(Math.max(1, Math.round(parseFloat(editLineQuantity) || 1))))
                              }
                              const base = baseProductFor(pid, editingInvoiceLine.product_id)
                              if (base) {
                                const pricing = getPricingForPrimaryAndUnitType(pid, t, editingInvoiceLine.product_id)
                                const nextPrice = getProductPriceWithTierOverride({ ...base, ...pricing } as any, editLinePricingTier)
                                setEditLinePrice(Number(nextPrice || 0).toFixed(2))
                              }
                            }}
                            className={`${editLineUnitType === t ? 'bg-green-600 text-white border-green-600' : 'bg-gray-50 text-gray-800 border-gray-200 hover:border-green-500'} border rounded-lg py-2 text-sm font-bold transition-colors flex items-center justify-center gap-1`}
                          >
                            {Icon && <Icon size={16} />}
                            {unitLabel(t)}
                          </button>
                        )
                      })
                    })()}
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-bold text-gray-700 mb-1">نوع الزبون</label>
                  <div className="grid grid-cols-3 gap-1.5">
                    {(['auto', 'A', 'B', 'C', 'D', 'E'] as const).map((tier) => (
                      <button
                        key={tier}
                        type="button"
                        onClick={() => {
                          setEditLinePricingTier(tier)
                          const pid = (editingInvoiceLine as any).primary_variant_id
                          const base = baseProductFor(pid, editingInvoiceLine.product_id)
                          if (base) {
                            const pricing = getPricingForPrimaryAndUnitType(pid, editLineUnitType, editingInvoiceLine.product_id)
                            const nextPrice = getProductPriceWithTierOverride({ ...base, ...pricing } as any, tier)
                            setEditLinePrice(Number(nextPrice || 0).toFixed(2))
                          }
                        }}
                        className={`${editLinePricingTier === tier ? 'bg-green-600 text-white border-green-600' : 'bg-gray-50 text-gray-800 border-gray-200 hover:border-green-500'} border rounded-lg py-2 text-sm font-bold transition-colors`}
                      >
                        {tier === 'auto' ? 'تلقائي' : getCategoryLabelArabic(tier)}
                      </button>
                    ))}
                  </div>
                </div>

                {!editingInvoiceLine.is_gift && (
                  <label className="flex items-start gap-2 rounded-lg border border-purple-200 bg-purple-50 p-2.5 text-xs text-purple-900 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={saveLinePriceToProduct}
                      onChange={(e) => setSaveLinePriceToProduct(e.target.checked)}
                      className="mt-0.5 w-4 h-4"
                    />
                    <span>
                      <span className="font-bold">احفظ هذا الثمن في بطاقة المنتج</span>
                      <span className="block text-purple-700">
                        ثمن {unitLabel(editLineUnitType)} لفئة {getCategoryLabelArabic(effectiveTierFor(editLinePricingTier))} — يستعمل في البيعات القادمة.
                      </span>
                    </span>
                  </label>
                )}
              </div>
            </div>

            <div className="p-3 border-t border-gray-200 bg-white flex gap-2">
              <button
                onClick={handleEditInvoiceLineConfirm}
                className="flex-1 bg-green-600 hover:bg-green-700 text-white py-2.5 px-3 rounded-lg font-bold transition-colors shadow-lg"
              >
                تأكيد
              </button>
              <button
                onClick={handleEditInvoiceLineCancel}
                className="flex-1 bg-gray-200 hover:bg-gray-300 text-gray-700 py-2.5 px-3 rounded-lg font-bold transition-colors"
              >
                إلغاء
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Modal Ajout Client */}
      {showAddClientModal && (
        <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50 p-4" onClick={() => setShowAddClientModal(false)}>
          <div className="bg-white rounded-xl shadow-2xl p-4 sm:p-6 lg:p-8 max-w-md sm:max-w-lg w-full max-h-[95vh] overflow-y-auto" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between mb-4 sm:mb-6">
              <h2 className="text-xl sm:text-2xl font-bold text-gray-800">
                إضافة عميل جديد
              </h2>
              <button
                type="button"
                onClick={() => setShowAddClientModal(false)}
                className="p-2 text-gray-400 hover:text-gray-600 rounded-lg hover:bg-gray-100 transition"
              >
                <svg className="w-5 h-5 sm:w-6 sm:h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                </svg>
              </button>
            </div>
            
            <form onSubmit={handleAddClient} className="space-y-3 sm:space-y-4">
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1 sm:mb-2">اسم الشركة (عربي)</label>
                <button
                  type="button"
                  onClick={() => {
                    inputPad.open({
                      title: 'اسم الشركة (عربي)',
                      mode: 'text',
                      initialValue: clientFormData.company_name_ar || '',
                      onConfirm: (v) => setClientFormData({ ...clientFormData, company_name_ar: v }),
                    })
                  }}
                  className="w-full px-3 sm:px-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-indigo-600 outline-none text-sm sm:text-base bg-white text-right font-bold"
                >
                  {clientFormData.company_name_ar || 'أدخل اسم الشركة بالعربي...'}
                </button>
              </div>
              
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1 sm:mb-2">اسم الشركة (English)</label>
                <button
                  type="button"
                  onClick={() => {
                    inputPad.open({
                      title: 'Company name (English)',
                      mode: 'alphanumeric',
                      dir: 'ltr',
                      initialValue: clientFormData.company_name_en || '',
                      onConfirm: (v) => setClientFormData({ ...clientFormData, company_name_en: v }),
                    })
                  }}
                  className="w-full px-3 sm:px-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-indigo-600 outline-none text-sm sm:text-base bg-white text-left font-bold"
                >
                  {clientFormData.company_name_en || 'Enter company name in English...'}
                </button>
              </div>
              
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1 sm:mb-2">اسم جهة الاتصال</label>
                <button
                  type="button"
                  onClick={() => {
                    inputPad.open({
                      title: 'اسم جهة الاتصال',
                      mode: 'text',
                      initialValue: clientFormData.contact_person_name || '',
                      onConfirm: (v) => setClientFormData({ ...clientFormData, contact_person_name: v }),
                    })
                  }}
                  className="w-full px-3 sm:px-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-indigo-600 outline-none text-sm sm:text-base bg-white text-right font-bold"
                >
                  {clientFormData.contact_person_name || 'أدخل اسم جهة الاتصال...'}
                </button>
              </div>
              
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1 sm:mb-2">البريد الإلكتروني</label>
                <button
                  type="button"
                  onClick={() => {
                    inputPad.open({
                      title: 'Email',
                      mode: 'alphanumeric',
                      dir: 'ltr',
                      initialValue: clientFormData.contact_person_email || '',
                      onConfirm: (v) => setClientFormData({ ...clientFormData, contact_person_email: v }),
                    })
                  }}
                  className="w-full px-3 sm:px-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-indigo-600 outline-none text-sm sm:text-base bg-white text-left font-bold"
                >
                  {clientFormData.contact_person_email || 'example@email.com'}
                </button>
              </div>
              
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1 sm:mb-2">الهاتف</label>
                <button
                  type="button"
                  onClick={() => {
                    inputPad.open({
                      title: 'الهاتف',
                      mode: 'alphanumeric',
                      dir: 'ltr',
                      initialValue: clientFormData.contact_person_phone || '',
                      onConfirm: (v) => setClientFormData({ ...clientFormData, contact_person_phone: v }),
                    })
                  }}
                  className="w-full px-3 sm:px-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-indigo-600 outline-none text-sm sm:text-base bg-white text-left font-bold"
                >
                  {clientFormData.contact_person_phone || '06xxxxxxxx ou 07xxxxxxxx'}
                </button>
              </div>
              
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1 sm:mb-2">العنوان</label>
                <button
                  type="button"
                  onClick={() => {
                    inputPad.open({
                      title: 'العنوان',
                      mode: 'text',
                      initialValue: clientFormData.address || '',
                      onConfirm: (v) => setClientFormData({ ...clientFormData, address: v }),
                    })
                  }}
                  className="w-full px-3 sm:px-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-indigo-600 outline-none text-sm sm:text-base bg-white text-right font-bold whitespace-pre-wrap min-h-[80px]"
                >
                  {clientFormData.address || 'أدخل العنوان الكامل...'}
                </button>
              </div>
              
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1 sm:mb-2">الفئة</label>
                <select
                  value={clientFormData.subscription_tier}
                  onChange={(e) => setClientFormData({ ...clientFormData, subscription_tier: e.target.value })}
                  className="w-full px-3 sm:px-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-indigo-600 outline-none text-sm sm:text-base"
                >
                  <option value="A">{getCategoryLabelArabic('A')}</option>
                  <option value="B">{getCategoryLabelArabic('B')}</option>
                  <option value="C">{getCategoryLabelArabic('C')}</option>
                  <option value="D">{getCategoryLabelArabic('D')}</option>
                  <option value="E">{getCategoryLabelArabic('E')}</option>
                </select>
              </div>
              
              <ClientPlaceFields value={newClientPlace} onChange={(p) => setNewClientPlace((prev) => ({ ...prev, ...p }))} onBusy={setClientPlaceBusy} />

              <div className="flex flex-col sm:flex-row gap-2 sm:gap-3 pt-3 sm:pt-4">
                <SubmitButton
                  type="submit"
                  loading={addingClient}
                  disabled={clientPlaceBusy}
                  className="flex-1 bg-indigo-600 text-white py-2 px-3 sm:px-4 rounded-lg hover:bg-indigo-700 transition font-medium text-sm sm:text-base"
                >
                  إضافة
                </SubmitButton>
                <button
                  type="button"
                  onClick={() => setShowAddClientModal(false)}
                  className="flex-1 bg-gray-200 text-gray-800 py-2 px-3 sm:px-4 rounded-lg hover:bg-gray-300 transition font-medium text-sm sm:text-base"
                >
                  إلغاء
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {returnInfo && returnLineKeyOpen && (
        <ReturnFormModal
          invoiceId={returnInfo.invoiceId}
          onlyKey={returnLineKeyOpen}
          source="pos"
          cashSessionId={cashSession?.id || null}
          onClose={() => setReturnLineKeyOpen(null)}
          onDone={afterLineReturn}
        />
      )}

      {placeClient && (
        <ClientPlaceModal
          client={placeClient}
          onClose={() => setPlaceClient(null)}
          onSaved={(p) => {
            setClients((prev: any[]) => prev.map(c => (c.id === placeClient.id ? { ...c, ...p } : c)))
            setSelectedClient((prev: any) => (prev?.id === placeClient.id ? { ...prev, ...p } : prev))
          }}
        />
      )}

      {/* Modal Liste d'attente */}
      {showDraftsModal && (
        <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50" onClick={() => setShowDraftsModal(false)}>
          <div className="bg-white rounded-xl p-6 w-[500px] max-h-[80vh] overflow-auto" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between mb-4">
              <h3 className="text-xl font-bold flex items-center gap-2">
                <Clock className="text-blue-600" />
                قائمة الانتظار ({onHoldInvoices.length})
              </h3>
              <button onClick={() => setShowDraftsModal(false)} className="text-gray-500 hover:text-gray-700">
                <X size={24} />
              </button>
            </div>
            
            {onHoldInvoices.length === 0 ? (
              <div className="text-center text-gray-400 py-8">
                <Clock size={48} className="mx-auto mb-2" />
                <p>لا توجد مبيعات في الانتظار</p>
              </div>
            ) : (
              <div className="space-y-3">
                {onHoldInvoices.map(invoice => (
                  <div key={invoice.id} className="bg-gray-50 p-4 rounded-lg border-2 border-gray-200">
                    <div className="flex justify-between items-start mb-2">
                      <div>
                        <p className="font-bold text-gray-800">{invoice.client_name || 'عميل عام'}</p>
                        <p className="text-sm text-gray-600">
                          {new Date(invoice.created_at).toLocaleString('fr-FR')}
                        </p>
                        <p className="text-sm text-gray-600">
                          {invoice.lines?.length || 0} منتج/منتجات
                        </p>
                      </div>
                      <div className="text-right">
                        <p className="text-2xl font-bold text-green-600">{invoice.total_amount?.toFixed(2) || '0.00'} MAD</p>
                      </div>
                    </div>
                    <div className="flex gap-2 mt-3">
                      <button
                        onClick={() => resumeInvoice(invoice)}
                        className="flex-1 bg-green-600 text-white py-2 rounded-lg font-bold hover:bg-green-700 transition-colors flex items-center justify-center gap-2"
                      >
                        <Play size={18} />
                        استئناف
                      </button>
                      <button
                        onClick={() => deleteInvoice(invoice.id)}
                        className="bg-red-500 text-white py-2 px-4 rounded-lg font-bold hover:bg-red-600 transition-colors"
                      >
                        <Trash size={18} />
                        حذف
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Modal d'édition de produit */}
      {showEditItemModal && editingItem && (
        <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50" onClick={() => handleEditItemCancel()}>
          <div className="bg-white rounded-xl p-6 w-[400px]" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between mb-4">
              <h3 className="text-xl font-bold">{editingItem.name_ar}</h3>
              <button onClick={handleEditItemCancel} className="text-gray-500 hover:text-gray-700">
                <X size={24} />
              </button>
            </div>
            
            <div className="space-y-4">
              <div>
                <label className="block text-sm font-bold text-gray-700 mb-1">الكمية</label>
                <button
                  type="button"
                  onClick={() =>
                    inputPad.open({
                      title: 'الكمية',
                      mode: 'number',
                      initialValue: editQuantity || '1',
                      min: 1,
                      onConfirm: (v) => setEditQuantity(String(parseInt(v) || 1)),
                    })
                  }
                  className="w-full px-4 py-2 border-2 border-gray-200 rounded-lg focus:border-green-500 focus:outline-none bg-white text-left font-bold"
                >
                  {editQuantity || '1'}
                </button>
              </div>
              
              <div>
                <label className="block text-sm font-bold text-gray-700 mb-1">الثمن (MAD)</label>
                <button
                  type="button"
                  onClick={() =>
                    inputPad.open({
                      title: 'الثمن (MAD)',
                      mode: 'decimal',
                      dir: 'ltr',
                      initialValue: editPrice || '0',
                      min: 0,
                      onConfirm: (v) => setEditPrice((parseFloat(v) || 0).toFixed(2)),
                    })
                  }
                  className="w-full px-4 py-2 border-2 border-gray-200 rounded-lg focus:border-green-500 focus:outline-none bg-white text-left font-bold"
                >
                  {editPrice || '0.00'}
                </button>
              </div>
              
              <div className="flex gap-2">
                <button
                  onClick={handleEditItemConfirm}
                  className="flex-1 bg-green-600 hover:bg-green-700 text-white py-2 px-4 rounded-lg font-bold transition-colors"
                >
                  تأكيد
                </button>
                <button
                  onClick={handleEditItemCancel}
                  className="flex-1 bg-gray-200 hover:bg-gray-300 text-gray-700 py-2 px-4 rounded-lg font-bold transition-colors"
                >
                  إلغاء
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Modal de confirmation de vente - Affichage comme facture BA9ALINO */}
      {showConfirmationModal && currentInvoice && (
        <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50" onClick={() => setShowConfirmationModal(false)}>
          <div className="bg-white shadow-2xl max-w-4xl w-full max-h-[95vh] overflow-hidden flex flex-col" onClick={(e) => e.stopPropagation()}>
            {/* En-tête de la facture - Style BA9ALINO */}
            <div className="bg-gradient-to-r from-blue-600 to-blue-700 text-white p-6">
              <div className="flex justify-between items-start mb-4">
                <div className="text-right">
                  <h1 className="text-4xl font-bold mb-2">{companyInfo.company_name_ar || companyInfo.company_name || 'BA9ALINO'}</h1>
                  {companyInfo.ice && <p className="text-blue-100 text-sm">ICE: {companyInfo.ice}</p>}
                  {companyInfo.address_ar && <p className="text-blue-100 text-sm">{companyInfo.address_ar}</p>}
                  {companyInfo.phone && <p className="text-blue-100 text-sm">الهاتف: {companyInfo.phone}</p>}
                  {companyInfo.email && <p className="text-blue-100 text-sm">البريد الإلكتروني: {companyInfo.email}</p>}
                </div>
                <div className="text-left">
                  <div className="bg-white/10 backdrop-blur-sm px-4 py-2 rounded-lg">
                    <p className="text-xs text-blue-100">رقم الفاتورة</p>
                    <p className="text-xl font-bold">{currentInvoice.invoice_number}</p>
                  </div>
                  <p className="text-sm text-blue-100 mt-2">{new Date(currentInvoice.created_at).toLocaleDateString('ar-DZ')}</p>
                </div>
              </div>
              
              {/* Option TVA dans l'en-tête */}
              <div className="mt-4 flex justify-center">
                <label className="flex items-center gap-2 cursor-pointer bg-white/20 backdrop-blur-sm px-4 py-2 rounded-lg">
                  <input
                    type="checkbox"
                    checked={enableTVA}
                    onChange={(e) => setEnableTVA(e.target.checked)}
                    className="w-4 h-4 text-green-600 border-white rounded focus:ring-green-500"
                  />
                  <span className="text-sm font-medium text-white">إضافة ضريبة القيمة المضافة (TVA)</span>
                </label>
              </div>
              
              {enableTVA && (
                <div className="mt-2 flex justify-center gap-4">
                  <label className="flex items-center gap-1 cursor-pointer">
                    <input
                      type="radio"
                      name="tvaRate"
                      checked={tvaRate === 7}
                      onChange={() => setTvaRate(7)}
                      className="w-3 h-3 text-white border-white focus:ring-green-500"
                    />
                    <span className="text-xs text-white">7%</span>
                  </label>
                  <label className="flex items-center gap-1 cursor-pointer">
                    <input
                      type="radio"
                      name="tvaRate"
                      checked={tvaRate === 10}
                      onChange={() => setTvaRate(10)}
                      className="w-3 h-3 text-white border-white focus:ring-green-500"
                    />
                    <span className="text-xs text-white">10%</span>
                  </label>
                  <label className="flex items-center gap-1 cursor-pointer">
                    <input
                      type="radio"
                      name="tvaRate"
                      checked={tvaRate === 20}
                      onChange={() => setTvaRate(20)}
                      className="w-3 h-3 text-white border-white focus:ring-green-500"
                    />
                    <span className="text-xs text-white">20%</span>
                  </label>
                </div>
              )}
            </div>

            {/* Contenu de la facture */}
            <div className="flex-1 overflow-y-auto p-8">
              {/* Informations client */}
              <div className="mb-6 text-right">
                <p className="text-sm text-gray-600 mb-1">العميل:</p>
                <p className="text-lg font-bold text-gray-800">{currentInvoice.client_name}</p>
              </div>

              {/* Tableau des articles - Style facture */}
              <div className="mb-6">
                <table className="w-full border-collapse">
                  <thead>
                    <tr className="bg-gray-100 border-2 border-gray-800">
                      <th className="border border-gray-800 py-3 px-4 text-center font-bold text-gray-800">الكمية</th>
                      <th className="border border-gray-800 py-3 px-4 text-center font-bold text-gray-800">الوحدة</th>
                      <th className="border border-gray-800 py-3 px-4 text-right font-bold text-gray-800">السلعة</th>
                      <th className="border border-gray-800 py-3 px-4 text-left font-bold text-gray-800">الثمن</th>
                      <th className="border border-gray-800 py-3 px-4 text-left font-bold text-gray-800">المجموع</th>
                    </tr>
                  </thead>
                  <tbody>
                    {currentInvoice.lines?.map((line, index) => (
                      <tr key={line.id} className="border border-gray-800">
                        <td className="border border-gray-800 py-3 px-4 text-center text-gray-700" dir="ltr">{line.quantity}</td>
                        <td className="border border-gray-800 py-3 px-4 text-center text-gray-700">pièce</td>
                        <td className="border border-gray-800 py-3 px-4 text-right font-medium text-gray-800">{line.product_name_ar}{isReturnLine(line) && <div className="text-xs font-bold text-orange-700">مرتجع</div>}{line.added_at && linesHaveSeveralDays(currentInvoice?.lines) && <div className="text-xs text-gray-500">{shortLineDate(line.added_at)}</div>}</td>
                        <td className="border border-gray-800 py-3 px-4 text-left text-gray-700">{(line.unit_price || 0).toFixed(2)} MAD</td>
                        <td className="border border-gray-800 py-3 px-4 text-left font-bold text-gray-800" dir="ltr">{(line.total || 0).toFixed(2)} MAD</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              {/* Résumé financier */}
              <div className="flex justify-end mb-6">
                <div className="w-1/2">
                  <table className="w-full border-collapse">
                    <tbody>
                      <tr>
                        <td className="border border-gray-800 py-2 px-4 text-right text-gray-600">الإجمالي:</td>
                        <td className="border border-gray-800 py-2 px-4 text-left font-bold text-gray-800">{currentInvoice.subtotal.toFixed(2)} MAD</td>
                      </tr>
                      {enableTVA && (
                        <tr>
                          <td className="border border-gray-800 py-2 px-4 text-right text-gray-600">ضريبة القيمة المضافة ({tvaRate}%):</td>
                          <td className="border border-gray-800 py-2 px-4 text-left font-bold text-blue-600">{calculateTVA(currentInvoice.subtotal).toFixed(2)} MAD</td>
                        </tr>
                      )}
                      <tr>
                        <td className="border border-gray-800 py-2 px-4 text-right text-gray-600">المبلغ المدفوع:</td>
                        <td className="border border-gray-800 py-2 px-4 text-left font-bold text-green-600">{currentInvoice.paid_amount.toFixed(2)} MAD</td>
                      </tr>
                      <tr className="bg-gray-100">
                        <td className="border border-gray-800 py-3 px-4 text-right font-bold text-gray-800">
                          {enableTVA ? 'المجموع مع الضريبة:' : 'المجموع:'}
                        </td>
                        <td className="border border-gray-800 py-3 px-4 text-left font-bold text-lg text-blue-700">
                          {calculateWithTVA(currentInvoice.total_amount).toFixed(2)} MAD
                        </td>
                      </tr>
                      <tr>
                        <td className="border border-gray-800 py-2 px-4 text-right text-gray-600">الباقي:</td>
                        <td className={`border border-gray-800 py-2 px-4 text-left font-bold ${
                          calculateWithTVA(currentInvoice.total_amount) - currentInvoice.paid_amount > 0 ? 'text-red-600' : 'text-green-600'
                        }`}>
                          {(calculateWithTVA(currentInvoice.total_amount) - currentInvoice.paid_amount).toFixed(2)} MAD
                        </td>
                      </tr>
                    </tbody>
                  </table>
                </div>
              </div>

              {/* Statut du paiement */}
              <div className="flex justify-center mb-6">
                <span className={`px-6 py-3 rounded-full text-lg font-bold text-white ${
                  currentInvoice.status === 'paid' ? 'bg-green-600' :
                  currentInvoice.status === 'partial' ? 'bg-yellow-600' :
                  currentInvoice.status === 'credit' ? 'bg-red-600' :
                  'bg-blue-600'
                }`}>
                  {currentInvoice.status === 'paid' ? 'مدفوعة' :
                   currentInvoice.status === 'partial' ? 'جزئية' :
                   currentInvoice.status === 'credit' ? 'دين' :
                   'مسودة'}
                </span>
              </div>
            </div>

            {/* Pied du modal - Boutons d'action */}
            <div className="bg-gray-100 p-4 border-t flex gap-2">
              <button
                onClick={() => setShowConfirmationModal(false)}
                className="flex-1 bg-gray-300 hover:bg-gray-400 text-gray-800 py-3 px-4 rounded-lg font-bold transition-colors"
              >
                إلغاء
              </button>
              <button
                onClick={() => {
                  setShowConfirmationModal(false)
                  if (editDebtDefault && currentInvoice) {
                    setPaymentMethod('debt')
                    setPaymentDetails({ bank_name_ar: '', check_number: '', check_date: '', debt_due_date: editDebtDefault.due ? String(editDebtDefault.due).slice(0, 10) : '' })
                    setCurrentInvoice({ ...currentInvoice, status: 'credit', paid_amount: 0 })
                    setPaidAmount(0)
                  }
                  setPaymentPayer(''); setPaymentChosen(!!editDebtDefault)
                  setShowPaymentTypeModal(true)
                }}
                className="flex-1 bg-green-600 hover:bg-green-700 text-white py-3 px-4 rounded-lg font-bold transition-colors flex items-center justify-center gap-2"
              >
                <Check size={16} />
                تأكيد البيع
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Modal de facture professionnelle après confirmation */}
      {showInvoiceModal && confirmedInvoice && (
        <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50" onClick={() => setShowInvoiceModal(false)}>
          <div className="bg-white rounded-xl shadow-2xl max-w-4xl w-full max-h-[90vh] overflow-hidden" onClick={(e) => e.stopPropagation()}>
            {/* En-tête du modal */}
            <div className="bg-gradient-to-r from-blue-600 to-blue-700 text-white p-6">
              <div className="flex items-center justify-between">
                <div>
                  <h2 className="text-2xl font-bold mb-1">فاتورة مؤكدة</h2>
                  <p className="text-blue-100">تم تأكيد البيع بنجاح</p>
                </div>
                <div className="text-left">
                  <p className="text-sm text-blue-100">رقم الفاتورة</p>
                  <p className="text-xl font-bold">{confirmedInvoice.invoice_number}</p>
                </div>
              </div>
            </div>

            {/* Contenu de la facture */}
            <div className="p-6 overflow-y-auto max-h-[60vh]">
              {/* En-tête de l'entreprise */}
              <div className="text-center mb-6 border-b pb-4">
                <h1 className="text-3xl font-bold text-gray-800 mb-2">{companyInfo.company_name_ar || companyInfo.company_name || 'BA9ALINO'}</h1>
                {companyInfo.ice && <p className="text-gray-600">ICE: {companyInfo.ice}</p>}
                {companyInfo.address_ar && <p className="text-gray-600">{companyInfo.address_ar}</p>}
                {companyInfo.phone && <p className="text-gray-600">الهاتف: {companyInfo.phone}</p>}
                {companyInfo.email && <p className="text-gray-600">البريد الإلكتروني: {companyInfo.email}</p>}
              </div>

              {/* Informations client et facture */}
              <div className="grid grid-cols-2 gap-6 mb-6">
                <div className="bg-gray-50 p-4 rounded-lg">
                  <h3 className="font-bold text-gray-800 mb-2">معلومات الفاتورة</h3>
                  <div className="space-y-1 text-sm">
                    <div className="flex justify-between">
                      <span className="text-gray-600">رقم الفاتورة:</span>
                      <span className="font-semibold">{confirmedInvoice.invoice_number}</span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-gray-600">التاريخ:</span>
                      <span className="font-semibold">{new Date(confirmedInvoice.created_at).toLocaleDateString('ar-DZ')}</span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-gray-600">الوقت:</span>
                      <span className="font-semibold">{new Date(confirmedInvoice.created_at).toLocaleTimeString('ar-DZ')}</span>
                    </div>
                  </div>
                </div>
                <div className="bg-gray-50 p-4 rounded-lg">
                  <h3 className="font-bold text-gray-800 mb-2">معلومات العميل</h3>
                  <div className="space-y-1 text-sm">
                    <div className="flex justify-between">
                      <span className="text-gray-600">اسم العميل:</span>
                      <span className="font-semibold">{confirmedInvoice.client_name}</span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-gray-600">حالة الدفع:</span>
                      <span className={`font-semibold px-2 py-1 rounded text-xs text-white ${
                        confirmedInvoice.status === 'paid' ? 'bg-green-600' :
                        confirmedInvoice.status === 'partial' ? 'bg-yellow-600' :
                        'bg-red-600'
                      }`}>
                        {confirmedInvoice.status === 'paid' ? 'مدفوعة' :
                         confirmedInvoice.status === 'partial' ? 'جزئية' : 'دين'}
                      </span>
                    </div>
                  </div>
                </div>
              </div>

              {/* Tableau des articles */}
              <div className="mb-6">
                <h3 className="font-bold text-gray-800 mb-3">تفاصيل المنتجات</h3>
                <div className="border rounded-lg overflow-hidden">
                  <table className="w-full">
                    <thead className="bg-gray-100 border-b">
                      <tr>
                        <th className="text-center py-3 px-4 font-semibold text-gray-800">الكمية</th>
                        <th className="text-center py-3 px-4 font-semibold text-gray-800">الوحدة</th>
                        <th className="text-right py-3 px-4 font-semibold text-gray-800">السلعة</th>
                        <th className="text-left py-3 px-4 font-semibold text-gray-800">الثمن</th>
                        <th className="text-left py-3 px-4 font-semibold text-gray-800">المجموع</th>
                      </tr>
                    </thead>
                    <tbody>
                      {confirmedInvoice.lines.map((line, index) => (
                        <tr key={line.id} className="border-b hover:bg-gray-50">
                          <td className="py-3 px-4 text-center text-gray-700" dir="ltr">{line.quantity}</td>
                          <td className="py-3 px-4 text-center text-gray-700">pièce</td>
                          <td className="py-3 px-4 font-medium text-gray-800">{line.product_name_ar}{isReturnLine(line) && <div className="text-xs font-bold text-orange-700">مرتجع</div>}{line.added_at && linesHaveSeveralDays(confirmedInvoice.lines) && <div className="text-xs text-gray-500">{shortLineDate(line.added_at)}</div>}</td>
                          <td className="py-3 px-4 text-left text-gray-700">{(line.unit_price || 0).toFixed(2)} MAD</td>
                          <td className="py-3 px-4 text-left font-semibold text-gray-800" dir="ltr">{(line.total || 0).toFixed(2)} MAD</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>

              {/* Résumé financier */}
              <div className="bg-blue-50 p-4 rounded-lg">
                <h3 className="font-bold text-gray-800 mb-3">الملخص المالي</h3>
                <div className="space-y-2">
                  <div className="flex justify-between text-sm">
                    <span className="text-gray-600">الإجمالي:</span>
                    <span className="font-semibold">{(confirmedInvoice.subtotal || 0).toFixed(2)} MAD</span>
                  </div>
                  {confirmedInvoice.enable_tva && (
                    <div className="flex justify-between text-sm">
                      <span className="text-gray-600">ضريبة القيمة المضافة ({confirmedInvoice.tva_rate}%):</span>
                      <span className="font-semibold text-blue-600">{(confirmedInvoice.tva_amount || 0).toFixed(2)} MAD</span>
                    </div>
                  )}
                  <div className="flex justify-between text-sm">
                    <span className="text-gray-600">المبلغ المدفوع:</span>
                    <span className="font-semibold text-green-600">{(confirmedInvoice.paid_amount || 0).toFixed(2)} MAD</span>
                  </div>
                  <div className="border-t pt-2 mt-2">
                    <div className="flex justify-between">
                      <span className="font-bold text-gray-800">
                        {confirmedInvoice.enable_tva ? 'المجموع مع الضريبة:' : 'المجموع:'}
                      </span>
                      <span className="font-bold text-lg text-blue-700">
                        {(confirmedInvoice.total_with_tva || confirmedInvoice.total_amount || 0).toFixed(2)} MAD
                      </span>
                    </div>
                    <div className="flex justify-between text-sm mt-1">
                      <span className="text-gray-600">الباقي:</span>
                      <span className={`font-semibold ${
                        (confirmedInvoice.total_with_tva || confirmedInvoice.total_amount || 0) - (confirmedInvoice.paid_amount || 0) > 0 ? 'text-red-600' : 'text-green-600'
                      }`}>
                        {((confirmedInvoice.total_with_tva || confirmedInvoice.total_amount || 0) - (confirmedInvoice.paid_amount || 0)).toFixed(2)} MAD
                      </span>
                    </div>
                  </div>
                </div>
              </div>
            </div>

            {/* Pied du modal */}
            <div className="bg-gray-50 p-4 border-t">
              {/* Options d'impression */}
              <div className="mb-4 p-4 bg-white rounded-lg border">
                <div className="mb-3">
                  <label className="flex items-center gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={printTicket}
                      onChange={(e) => setPrintTicket(e.target.checked)}
                      className="w-4 h-4 text-green-600 border-gray-300 rounded focus:ring-green-500"
                    />
                    <span className="text-sm font-medium text-gray-700">طباعة الفاتورة</span>
                  </label>
                </div>
                
                {printTicket && (
                  <div className="mr-6 space-y-2">
                    <label className="flex items-center gap-2 cursor-pointer">
                      <input
                        type="radio"
                        name="printFormat"
                        checked={printFormat === 'ticket'}
                        onChange={() => setPrintFormat('ticket')}
                        className="w-4 h-4 text-green-600 border-gray-300 focus:ring-green-500"
                      />
                      <span className="text-sm text-gray-600">Ticket (10/10)</span>
                    </label>
                    <label className="flex items-center gap-2 cursor-pointer">
                      <input
                        type="radio"
                        name="printFormat"
                        checked={printFormat === 'a4'}
                        onChange={() => setPrintFormat('a4')}
                        className="w-4 h-4 text-green-600 border-gray-300 focus:ring-green-500"
                      />
                      <span className="text-sm text-gray-600">A4</span>
                    </label>
                  </div>
                )}
              </div>
              
              <div className="flex justify-between items-center">
                <div className="text-sm text-gray-600">
                  <p>شكرا لثقتكم بنا</p>
                </div>
                <div className="flex gap-2">
                  <button
                    onClick={() => {
                      setShowInvoiceModal(false)
                      setShowConfirmationModal(true)
                    }}
                    className="bg-green-600 hover:bg-green-700 text-white px-4 py-2 rounded-lg font-semibold transition-colors flex items-center gap-2"
                  >
                    <DollarSign size={16} />
                    نوع الأداء
                  </button>
                  <button
                    onClick={() => {
                      setShowPrintTypeModal(true)
                    }}
                    className="bg-blue-600 hover:bg-blue-700 text-white px-4 py-2 rounded-lg font-semibold transition-colors flex items-center gap-2"
                  >
                    <Printer size={16} />
                    طباعة الفاتورة
                  </button>
                  <button
                    onClick={() => setShowInvoiceModal(false)}
                    className="bg-gray-200 hover:bg-gray-300 text-gray-700 px-4 py-2 rounded-lg font-semibold transition-colors"
                  >
                    إغلاق
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Popup "اختر نوع الطباعة" au-dessus de la facture */}
      {showPrintTypeModal && confirmedInvoice && (
        <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-[70]" onClick={() => {
          setShowPrintTypeModal(false)
          setShowInvoiceModal(false)
          if (returnToOrdersAfterSale) {
            setReturnToOrdersAfterSale(false)
            navigate('/orders')
          } else if (returnToPath) {
            const dest = returnToPath
            setReturnToPath(null)
            navigate(dest)
          }
        }}>
          <div className="bg-white rounded-2xl shadow-2xl w-[420px] max-w-[92vw] p-6" onClick={(e) => e.stopPropagation()}>
            <div className="text-center mb-6">
              <span className="inline-block bg-gray-200 text-gray-800 font-bold px-4 py-2 rounded-md">
                اختر نوع الطباعة
              </span>
            </div>

            <div className="space-y-4">
              <button
                onClick={() => {
                  handlePrint('invoice')
                  // Ne pas fermer la popup automatiquement
                }}
                className="w-full bg-green-600 hover:bg-green-700 text-white py-4 rounded-lg font-bold text-lg transition-colors flex items-center justify-center gap-3"
              >
                <FileText size={20} />
                طباعة الفاتورة
              </button>
              <button
                onClick={() => {
                  handlePrint('ticket')
                  // Ne pas fermer la popup automatiquement
                }}
                className="w-full bg-cyan-600 hover:bg-cyan-700 text-white py-4 rounded-lg font-bold text-lg transition-colors flex items-center justify-center gap-3"
              >
                <Receipt size={20} />
                طباعة التذكرة
              </button>
              <button
                onClick={() => {
                  handlePrint('order')
                  // Ne pas fermer la popup automatiquement
                }}
                className="w-full bg-yellow-500 hover:bg-yellow-600 text-white py-4 rounded-lg font-bold text-lg transition-colors flex items-center justify-center gap-3"
              >
                <ClipboardList size={20} />
                طباعة الطلب
              </button>
              <button
                onClick={() => {
                  setShowPrintTypeModal(false)
                  setShowInvoiceModal(false)
                  if (returnToOrdersAfterSale) {
                    setReturnToOrdersAfterSale(false)
                    navigate('/orders')
                  } else if (returnToPath) {
                    const dest = returnToPath
                    setReturnToPath(null)
                    navigate(dest)
                  }
                }}
                className="w-full bg-red-600 hover:bg-red-700 text-white py-4 rounded-lg font-bold text-lg transition-colors flex items-center justify-center gap-3"
              >
                <X size={20} />
                غلق
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Popup نوع الأداء */}
      {showPaymentTypeModal && (
        <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-[70]" onClick={() => setShowPaymentTypeModal(false)}>
          <div className="bg-white rounded-2xl shadow-2xl w-[420px] max-w-[92vw] max-h-[95vh] overflow-y-auto p-6" onClick={(e) => e.stopPropagation()}>
            <div className="text-center mb-6">
              <span className="inline-block bg-gray-200 text-gray-800 font-bold px-4 py-2 rounded-md">
                نوع الأداء
              </span>
            </div>

            {orderAdvance && currentInvoice && orderAdvance.orderId === currentInvoice.order_id && (
              <div className="mb-4 bg-green-50 border border-green-200 rounded-lg p-3 text-center">
                <p className="text-sm text-gray-700">سبق تحصيل {orderAdvance.paid.toFixed(2)} MAD على هذا الطلب</p>
                <p className="font-bold text-green-800">المطلوب الآن: {Math.max(0, calculateWithTVA(currentInvoice.total_amount) - orderAdvance.paid).toFixed(2)} MAD</p>
              </div>
            )}

            <div className="space-y-4 mb-6">
              <button
                onClick={() => {
                  if (editDebtDefault && paymentMethod !== 'cash' && !window.confirm(
                    `هذا الطلب مسجل كدين (الباقي ${editDebtDefault.remaining.toFixed(2)} MAD).
` +
                    `اختيار « نقدي » سيسجل أن العميل دفع المبلغ كاملا الآن.

هل العميل دفع فعلا؟`
                  )) return
                  setPaymentMethod('cash')
                  setPaymentChosen(true)
                  setPaymentDetails({ bank_name_ar: '', check_number: '', check_date: '', debt_due_date: '' })
                  // Mettre à jour le statut de la facture pour cash
                  if (currentInvoice) {
                    setCurrentInvoice({
                      ...currentInvoice,
                      status: 'paid',
                      paid_amount: currentInvoice.total_amount
                    })
                    setPaidAmount(currentInvoice.total_amount)
                  }
                }}
                className={`w-full py-4 rounded-lg font-bold text-lg transition-colors flex items-center justify-center gap-3 ${
                  paymentChosen && paymentMethod === 'cash' 
                    ? 'bg-green-600 text-white' 
                    : 'bg-gray-100 hover:bg-gray-200 text-gray-800'
                }`}
              >
                <DollarSign size={20} />
                نقدي
              </button>
              <button
                onClick={() => {
                  setPaymentMethod('check')
                  setPaymentChosen(true)
                  setPaymentDetails({ bank_name_ar: '', check_number: '', check_date: '', debt_due_date: '' })
                  // Mettre à jour le statut de la facture pour chèque (payé)
                  if (currentInvoice) {
                    setCurrentInvoice({
                      ...currentInvoice,
                      status: 'paid',
                      paid_amount: currentInvoice.total_amount
                    })
                    setPaidAmount(currentInvoice.total_amount)
                  }
                }}
                className={`w-full py-4 rounded-lg font-bold text-lg transition-colors flex items-center justify-center gap-3 ${
                  paymentChosen && paymentMethod === 'check' 
                    ? 'bg-blue-600 text-white' 
                    : 'bg-gray-100 hover:bg-gray-200 text-gray-800'
                }`}
              >
                <FileText size={20} />
                شيك
              </button>
              <button
                onClick={() => {
                  setPaymentMethod('debt')
                  setPaymentChosen(true)
                  setPaymentDetails({ bank_name_ar: '', check_number: '', check_date: '', debt_due_date: orderDueRef.current && orderDueRef.current.orderId === currentInvoice?.order_id ? orderDueRef.current.due : '' })
                  // Dette : on garde l'avance déjà saisie (paiement partiel), sinon 0
                  if (currentInvoice) {
                    const advance = Math.max(0, Math.min(Number(paidAmount) || 0, currentInvoice.total_amount))
                    const collected = orderAdvance && orderAdvance.orderId === currentInvoice.order_id ? Math.min(orderAdvance.paid, currentInvoice.total_amount) : 0
                    const keep = Math.max(advance < currentInvoice.total_amount - 0.0001 ? advance : 0, collected)
                    setCurrentInvoice({
                      ...currentInvoice,
                      status: keep > 0 ? 'partial' : 'credit',
                      paid_amount: keep,
                      remaining_amount: currentInvoice.total_amount - keep,
                    })
                    setPaidAmount(keep)
                  }
                }}
                className={`w-full py-4 rounded-lg font-bold text-lg transition-colors flex items-center justify-center gap-3 ${
                  paymentChosen && paymentMethod === 'debt' 
                    ? 'bg-orange-600 text-white' 
                    : 'bg-gray-100 hover:bg-gray-200 text-gray-800'
                }`}
              >
                <Clock size={20} />
                دين (سلف)
              </button>
            </div>

            {/* Formulaire conditionnel */}
            {paymentChosen && paymentMethod === 'check' && (
              <div className="space-y-4 mb-6 p-4 bg-blue-50 rounded-lg">
                <div>
                  <label className="block text-sm font-bold text-gray-700 mb-2">البنك</label>
                  <select
                    value={paymentDetails.bank_name_ar}
                    onChange={(e) => setPaymentDetails({...paymentDetails, bank_name_ar: e.target.value})}
                    className="w-full p-3 border-2 border-gray-200 rounded-lg focus:border-blue-500 focus:outline-none"
                  >
                    <option value="">اختر البنك</option>
                    <option value="البنك الشعبي">البنك الشعبي</option>
                    <option value="البنك الوطني للتجارة">البنك الوطني للتجارة</option>
                    <option value="التجاري وفا بنك">التجاري وفا بنك</option>
                    <option value="البركة">البركة</option>
                    <option value="الإفريقيا">الإفريقيا</option>
                    <option value="القرض الفلاحي">القرض الفلاحي</option>
                    <option value="سوسيتي جنرال">سوسيتي جنرال</option>
                    <option value="البنك المغربي للتجارة الخارجية">البنك المغربي للتجارة الخارجية</option>
                    <option value="البنك الأوروبي">البنك الأوروبي</option>
                    <option value="البنك الزراعي">البنك الزراعي</option>
                    <option value="الكريدي أغريكول">الكريدي أغريكول</option>
                    <option value="HSBC">HSBC</option>
                    <option value="BMCE">BMCE</option>
                    <option value="CIH">CIH</option>
                    <option value="اتصالات المغرب">اتصالات المغرب</option>
                  </select>
                </div>
                <div>
                  <label className="block text-sm font-bold text-gray-700 mb-2">رقم الشيك</label>
                  <button
                    type="button"
                    onClick={() =>
                      inputPad.open({
                        title: 'رقم الشيك',
                        mode: 'alphanumeric',
                        dir: 'ltr',
                        initialValue: paymentDetails.check_number || '',
                        onConfirm: (v) => setPaymentDetails({ ...paymentDetails, check_number: v }),
                      })
                    }
                    className="w-full p-3 border-2 border-gray-200 rounded-lg focus:border-blue-500 focus:outline-none bg-white text-left font-bold"
                  >
                    {paymentDetails.check_number || 'أدخل رقم الشيك'}
                  </button>
                </div>
                <div>
                  <label className="block text-sm font-bold text-gray-700 mb-2">تاريخ الشيك</label>
                  <input
                    type="date"
                    value={paymentDetails.check_date}
                    onChange={(e) => setPaymentDetails({...paymentDetails, check_date: e.target.value})}
                    className="w-full p-3 border-2 border-gray-200 rounded-lg focus:border-blue-500 focus:outline-none"
                  />
                </div>
              </div>
            )}

            {paymentChosen && paymentMethod === 'debt' && (
              <div className="space-y-4 mb-6 p-4 bg-orange-50 rounded-lg">
                <div>
                  <label className="block text-sm font-bold text-gray-700 mb-2">
                    {orderAdvance && orderAdvance.orderId === currentInvoice?.order_id
                      ? `مجموع المدفوع (منه ${orderAdvance.paid.toFixed(2)} محصلة من قبل)`
                      : 'تسبيق مدفوع الآن (اختياري)'}
                  </label>
                  <input
                    type="number"
                    min={0}
                    step="0.01"
                    inputMode="decimal"
                    value={paidAmount ? String(paidAmount) : ''}
                    placeholder="0.00"
                    onChange={(e) => {
                      if (!currentInvoice) return
                      const v = Math.max(0, Math.min(parseFloat(e.target.value) || 0, currentInvoice.total_amount))
                      setPaidAmount(v)
                      setCurrentInvoice({ ...currentInvoice, paid_amount: v, remaining_amount: currentInvoice.total_amount - v, status: v > 0 ? 'partial' : 'credit' })
                    }}
                    className="w-full p-3 border-2 border-gray-200 rounded-lg focus:border-orange-500 focus:outline-none text-left"
                    dir="ltr"
                  />
                  <div className="text-xs text-gray-600 mt-1">
                    الباقي دين: {(Math.max(0, (currentInvoice?.total_amount || 0) - (Number(paidAmount) || 0))).toFixed(2)} MAD
                  </div>
                </div>
                <div>
                  <label className="block text-sm font-bold text-gray-700 mb-2">تاريخ الدين</label>
                  <input
                    type="date"
                    value={paymentDetails.debt_due_date}
                    onChange={(e) => setPaymentDetails({...paymentDetails, debt_due_date: e.target.value})}
                    className="w-full p-3 border-2 border-gray-200 rounded-lg focus:border-orange-500 focus:outline-none"
                  />
                </div>
              </div>
            )}

            {paymentChosen && (paymentMethod !== 'debt' || Number(paidAmount) > 0) && (
              <div className="mb-4">
                <PaymentMetaFields
                  showDate={false}
                  value={{ date: '', payer: paymentPayer }}
                  onChange={(m) => setPaymentPayer(m.payer)}
                />
              </div>
            )}

            <div className="flex gap-3">
              <SubmitButton
                loading={processingSale}
                onClick={async () => {
                  // Validation
                  if (!paymentChosen) {
                    alert('اختر طريقة الأداء: نقدي، شيك أو دين')
                    return
                  }
                  if (paymentMethod === 'check' && (!paymentDetails.bank_name_ar || !paymentDetails.check_number || !paymentDetails.check_date)) {
                    alert('يرجى ملء جميع حقول الشيك')
                    return
                  }
                  if (paymentMethod === 'debt' && !paymentDetails.debt_due_date) {
                    alert('يرجى تحديد تاريخ الدين')
                    return
                  }

                  setShowPaymentTypeModal(false)
                  await processSaleAfterTVA()
                }}
                className="flex-1 bg-green-600 hover:bg-green-700 text-white py-4 rounded-lg font-bold text-lg transition-colors flex items-center justify-center gap-3"
              >
                <Check size={20} />
                تأكيد البيع
              </SubmitButton>
              <button
                onClick={() => setShowPaymentTypeModal(false)}
                className="flex-1 bg-red-600 hover:bg-red-700 text-white py-4 rounded-lg font-bold text-lg transition-colors flex items-center justify-center gap-3"
              >
                <X size={20} />
                إلغاء
              </button>
            </div>
          </div>
        </div>
      )}

      {inputPad.Modal}

      <ProductUnitsModal
        isOpen={Boolean(unitsProductId)}
        productId={unitsProductId}
        onClose={() => setUnitsProductId(null)}
        onSaved={handleProductFormSaved}
      />

      {/* Formulaire produit (ajout / modification) — meme que la page Produits */}
      <ProductFormModal
        isOpen={showProductFormModal}
        mode={productFormMode}
        productId={productFormProductId}
        onClose={() => setShowProductFormModal(false)}
        onSaved={handleProductFormSaved}
      />
    </div>
  )
}
