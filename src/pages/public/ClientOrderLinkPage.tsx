// Page publique de commande du client (https://ba9alino.ma/c/<token>), sans
// connexion. Le client voit les produits avec les prix de SON niveau (calculés
// par le serveur), remplit son panier et envoie la commande. Les prix sont
// recalculés par le serveur à l'envoi : le navigateur n'envoie que produits,
// unités et quantités.
import { useEffect, useMemo, useState } from 'react'
import { useParams } from 'react-router-dom'
import { createClient } from '@supabase/supabase-js'
import { CheckCircle2, Minus, Plus, Search, ShoppingCart, Trash2, X } from 'lucide-react'
import OrderProductCard from '../../components/commercial/OrderProductCard'
import { allowsDecimalQuantity, unitLabel } from '../../utils/units'
import { normalizeSearch, searchMatches } from '../../utils/searchNormalize'

// Client à part : pas de copie hors ligne, pas de session (page publique)
const publicApi = createClient(import.meta.env.VITE_SUPABASE_URL, import.meta.env.VITE_SUPABASE_ANON_KEY, {
  auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false, storageKey: 'ba9alino-client-link' },
})

interface LinkUnit { unit: string; price: number; pieces: number }
interface LinkProduct {
  id: string
  name_ar: string
  image_url?: string | null
  category_id?: string | null
  in_stock: boolean
  units: LinkUnit[]
}
interface Catalog {
  client: { name: string; tier: string }
  shop_name?: string | null
  categories: Array<{ id: string; name_ar: string }>
  products: LinkProduct[]
}
interface CartLine { product_id: string; unit: string; quantity: number }

const PAGE_SIZE = 30
const money = (n: number) => `${Number(n || 0).toFixed(2)} دم`
const lineKey = (productId: string, unit: string) => `${productId}|${unit}`

export default function ClientOrderLinkPage() {
  const { token = '' } = useParams()
  const cartKey = `ba9alino:client-link-cart:${token}`

  const [catalog, setCatalog] = useState<Catalog | null>(null)
  const [status, setStatus] = useState<'loading' | 'ready' | 'invalid' | 'error'>('loading')
  const [search, setSearch] = useState('')
  const [category, setCategory] = useState<string | null>(null)
  const [visible, setVisible] = useState(PAGE_SIZE)
  const [cardUnits, setCardUnits] = useState<Record<string, string>>({})
  const [cart, setCart] = useState<CartLine[]>(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(cartKey) || '[]')
      return Array.isArray(saved) ? saved : []
    } catch { return [] }
  })
  const [showCart, setShowCart] = useState(false)
  const [note, setNote] = useState('')
  const [sending, setSending] = useState(false)
  const [done, setDone] = useState<{ order_number: string; total: number } | null>(null)
  const [qtyEdit, setQtyEdit] = useState<{ key: string; value: string } | null>(null)

  useEffect(() => {
    document.documentElement.dir = 'rtl'
    let cancelled = false
    const load = async () => {
      setStatus('loading')
      const { data, error } = await publicApi.rpc('client_link_catalog', { p_token: token })
      if (cancelled) return
      if (error) { setStatus('error'); return }
      if (!data) { setStatus('invalid'); return }
      const c = data as Catalog
      setCatalog(c)
      document.title = c.shop_name ? `${c.shop_name} — الطلب` : 'الطلب'
      setStatus('ready')
    }
    load()
    return () => { cancelled = true }
  }, [token])

  useEffect(() => {
    try { localStorage.setItem(cartKey, JSON.stringify(cart)) } catch {}
  }, [cart, cartKey])

  const productMap = useMemo(() => new Map((catalog?.products || []).map(p => [p.id, p])), [catalog])

  // Panier : lignes dont le produit / l'unité existent encore dans le catalogue
  const cartLines = useMemo(() => cart
    .map(l => {
      const product = productMap.get(l.product_id)
      const unit = product?.units.find(u => u.unit === l.unit)
      return product && unit ? { ...l, product, price: unit.price, total: unit.price * l.quantity } : null
    })
    .filter(Boolean) as Array<CartLine & { product: LinkProduct; price: number; total: number }>, [cart, productMap])
  const cartTotal = cartLines.reduce((s, l) => s + l.total, 0)
  const cartCount = cartLines.length

  const usedCategories = useMemo(() => {
    const used = new Set((catalog?.products || []).map(p => p.category_id).filter(Boolean))
    return (catalog?.categories || []).filter(c => used.has(c.id))
  }, [catalog])

  const filtered = useMemo(() => {
    const q = normalizeSearch(search)
    return (catalog?.products || []).filter(p =>
      (!category || p.category_id === category) && (!q || searchMatches(q, p.name_ar)))
  }, [catalog, search, category])

  useEffect(() => { setVisible(PAGE_SIZE) }, [search, category])

  const defaultUnit = (p: LinkProduct) => (p.units.some(u => u.unit === 'carton') ? 'carton' : p.units[0]?.unit || 'unit')
  const shownUnit = (p: LinkProduct) => (p.units.some(u => u.unit === cardUnits[p.id]) ? cardUnits[p.id] : defaultUnit(p))

  const setQty = (productId: string, unit: string, quantity: number) => {
    const q = allowsDecimalQuantity(unit) ? Math.round(quantity * 1000) / 1000 : Math.round(quantity)
    setCart(prev => {
      const key = lineKey(productId, unit)
      const rest = prev.filter(l => lineKey(l.product_id, l.unit) !== key)
      if (!(q > 0)) return rest
      const exists = prev.some(l => lineKey(l.product_id, l.unit) === key)
      return exists
        ? prev.map(l => (lineKey(l.product_id, l.unit) === key ? { ...l, quantity: q } : l))
        : [...prev, { product_id: productId, unit, quantity: q }]
    })
  }
  const qtyOf = (productId: string, unit: string) =>
    cart.find(l => lineKey(l.product_id, l.unit) === lineKey(productId, unit))?.quantity || 0

  const submit = async () => {
    if (sending || cartLines.length === 0) return
    setSending(true)
    try {
      const items = cartLines.map(l => ({ product_id: l.product_id, unit: l.unit, quantity: l.quantity }))
      const { data, error } = await publicApi.rpc('client_link_place_order', { p_token: token, p_items: items, p_note: note || null })
      if (error) throw error
      setDone(data as any)
      setCart([])
      setNote('')
      setShowCart(false)
    } catch (e: any) {
      const msg = String(e?.message || '')
      alert(msg.includes('trop de commandes')
        ? 'صيفطتي بزاف ديال الطلبات دابا، عاود من بعد شوية.'
        : msg.includes('lien invalide')
          ? 'هاد الرابط ما بقاش خدام. تواصل معانا باش نصيفطو ليك رابط جديد.'
          : 'وقع مشكل فالإرسال. تأكد من الأنترنت وعاود.')
    } finally {
      setSending(false)
    }
  }

  if (status === 'loading') {
    return (
      <div dir="rtl" className="min-h-screen flex items-center justify-center bg-gray-50">
        <div className="animate-spin rounded-full h-10 w-10 border-b-2 border-emerald-600" />
      </div>
    )
  }
  if (status !== 'ready' || !catalog) {
    return (
      <div dir="rtl" className="min-h-screen flex items-center justify-center bg-gray-50 p-6">
        <div className="bg-white rounded-2xl shadow p-6 max-w-sm text-center space-y-3">
          <p className="text-lg font-bold text-gray-800">
            {status === 'invalid' ? 'هاد الرابط ما بقاش خدام' : 'ما قدرناش نحلّو الصفحة'}
          </p>
          <p className="text-gray-600 text-sm">
            {status === 'invalid' ? 'تواصل معانا باش نصيفطو ليك رابط جديد.' : 'تأكد من الأنترنت وعاود.'}
          </p>
          {status === 'error' && (
            <button onClick={() => window.location.reload()} className="bg-emerald-600 text-white rounded-full px-6 py-2 font-bold">
              عاود
            </button>
          )}
        </div>
      </div>
    )
  }

  if (done) {
    return (
      <div dir="rtl" className="min-h-screen flex items-center justify-center bg-gray-50 p-6">
        <div className="bg-white rounded-2xl shadow p-6 max-w-sm w-full text-center space-y-3">
          <CheckCircle2 size={56} className="text-emerald-500 mx-auto" />
          <p className="text-xl font-extrabold text-gray-900">توصلنا بالطلب ديالك، شكرا!</p>
          <p className="text-gray-600">رقم الطلب : <span className="font-bold" dir="ltr">{done.order_number}</span></p>
          <p className="text-gray-600">المجموع : <span className="font-bold">{money(done.total)}</span></p>
          <p className="text-sm text-gray-500">غادي نتاصلو بيك باش نأكدو الطلب.</p>
          <button onClick={() => setDone(null)} className="w-full bg-emerald-600 text-white rounded-full py-3 font-bold">
            طلب جديد
          </button>
        </div>
      </div>
    )
  }

  const displayed = filtered.slice(0, visible)

  return (
    <div dir="rtl" className="min-h-screen bg-gray-50 pb-28">
      {/* En-tête */}
      <header className="sticky top-0 z-20 bg-emerald-600 text-white shadow">
        <div className="max-w-6xl mx-auto px-4 pt-3 pb-3 space-y-2">
          <div className="flex items-center justify-between gap-2">
            <div className="min-w-0">
              <p className="text-xs opacity-90">{catalog.shop_name || 'Ba9alino'}</p>
              <h1 className="text-lg font-extrabold truncate">مرحبا {catalog.client.name}</h1>
            </div>
            <button onClick={() => setShowCart(true)} className="relative bg-white/15 rounded-full p-2.5" aria-label="السلة">
              <ShoppingCart size={24} />
              {cartCount > 0 && (
                <span className="absolute -top-1 -left-1 bg-amber-400 text-gray-900 text-xs font-extrabold rounded-full min-w-[20px] h-5 px-1 flex items-center justify-center">
                  {cartCount}
                </span>
              )}
            </button>
          </div>
          <div className="relative">
            <Search size={18} className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-400" />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="قلّب على منتوج..."
              className="w-full rounded-full bg-white text-gray-900 pr-10 pl-4 py-2.5 outline-none"
            />
          </div>
        </div>
        {usedCategories.length > 0 && (
          <div className="bg-white border-b">
            <div className="max-w-6xl mx-auto px-3 py-2 flex gap-2 overflow-x-auto">
              <button
                onClick={() => setCategory(null)}
                className={`whitespace-nowrap rounded-full px-3 py-1.5 text-sm font-bold border ${!category ? 'bg-emerald-600 text-white border-emerald-600' : 'bg-white text-gray-700 border-gray-200'}`}
              >
                الكل
              </button>
              {usedCategories.map(c => (
                <button
                  key={c.id}
                  onClick={() => setCategory(c.id)}
                  className={`whitespace-nowrap rounded-full px-3 py-1.5 text-sm font-bold border ${category === c.id ? 'bg-emerald-600 text-white border-emerald-600' : 'bg-white text-gray-700 border-gray-200'}`}
                >
                  {c.name_ar}
                </button>
              ))}
            </div>
          </div>
        )}
      </header>

      {/* Produits */}
      <main className="max-w-6xl mx-auto px-3 pt-3">
        {filtered.length === 0 ? (
          <div className="text-center py-12 text-gray-500">ما لقينا حتى منتوج</div>
        ) : (
          <>
            <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3">
              {displayed.map(p => {
                const unit = shownUnit(p)
                const qty = qtyOf(p.id, unit)
                const piece = p.units.find(u => u.unit === 'unit')
                return (
                  <OrderProductCard
                    key={p.id}
                    name={p.name_ar}
                    imageUrl={p.image_url || undefined}
                    outOfStock={!p.in_stock}
                    units={p.units}
                    selectedUnit={unit}
                    onSelectUnit={(un) => setCardUnits(prev => ({ ...prev, [p.id]: un }))}
                    piecePrice={piece?.price || 0}
                    inCartQty={qty}
                    onAdd={() => setQty(p.id, unit, 1)}
                    onInc={() => setQty(p.id, unit, qty + 1)}
                    onDec={() => setQty(p.id, unit, qty - 1)}
                    onEditQty={() => setQtyEdit({ key: lineKey(p.id, unit), value: String(qty) })}
                  />
                )
              })}
            </div>
            {filtered.length > visible && (
              <div className="text-center mt-5">
                <button onClick={() => setVisible(v => v + PAGE_SIZE)} className="bg-white border border-emerald-600 text-emerald-700 rounded-full px-8 py-2.5 font-bold">
                  شوف المزيد ({filtered.length - visible})
                </button>
              </div>
            )}
          </>
        )}
      </main>

      {/* Barre du panier */}
      {cartCount > 0 && !showCart && (
        <div className="fixed bottom-0 inset-x-0 z-30 p-3 bg-gradient-to-t from-gray-50 via-gray-50">
          <button
            onClick={() => setShowCart(true)}
            className="max-w-xl mx-auto w-full flex items-center justify-between bg-emerald-600 text-white rounded-2xl px-5 py-4 shadow-lg font-extrabold"
          >
            <span className="flex items-center gap-2"><ShoppingCart size={22} /> شوف السلة ({cartCount})</span>
            <span>{money(cartTotal)}</span>
          </button>
        </div>
      )}

      {/* Panier */}
      {showCart && (
        <div className="fixed inset-0 z-40 bg-black/40 flex items-end md:items-center justify-center" onClick={() => setShowCart(false)}>
          <div className="bg-white w-full md:max-w-lg rounded-t-3xl md:rounded-3xl max-h-[90vh] flex flex-col" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between p-4 border-b">
              <h2 className="text-lg font-extrabold">السلة ديالك</h2>
              <button onClick={() => setShowCart(false)} className="p-1 text-gray-500" aria-label="سدّ"><X size={24} /></button>
            </div>
            <div className="flex-1 overflow-y-auto p-4 space-y-3">
              {cartLines.length === 0 ? (
                <p className="text-center text-gray-500 py-8">السلة خاوية</p>
              ) : cartLines.map(l => (
                <div key={lineKey(l.product_id, l.unit)} className="flex items-center gap-3 border rounded-2xl p-2">
                  <div className="w-14 h-14 flex-shrink-0 flex items-center justify-center">
                    {l.product.image_url && <img src={l.product.image_url} alt="" className="max-w-full max-h-full object-contain" />}
                  </div>
                  <div className="flex-1 min-w-0">
                    <p className="text-sm font-bold text-gray-900 line-clamp-2">{l.product.name_ar}</p>
                    <p className="text-xs text-gray-500">{unitLabel(l.unit)} × {money(l.price)}</p>
                    <p className="text-sm font-extrabold text-emerald-700">{money(l.total)}</p>
                  </div>
                  <div className="flex flex-col items-center gap-1">
                    <div className="flex items-center gap-1">
                      <button onClick={() => setQty(l.product_id, l.unit, l.quantity + 1)} className="w-8 h-8 rounded-full bg-emerald-500 text-white flex items-center justify-center"><Plus size={16} /></button>
                      <button onClick={() => setQtyEdit({ key: lineKey(l.product_id, l.unit), value: String(l.quantity) })} className="min-w-[2.5rem] text-center font-extrabold">
                        {Number(l.quantity.toFixed(3))}
                      </button>
                      <button onClick={() => setQty(l.product_id, l.unit, l.quantity - 1)} className="w-8 h-8 rounded-full bg-gray-100 text-gray-700 flex items-center justify-center"><Minus size={16} /></button>
                    </div>
                    <button onClick={() => setQty(l.product_id, l.unit, 0)} className="text-red-500 text-xs flex items-center gap-1"><Trash2 size={13} /> حيّد</button>
                  </div>
                </div>
              ))}
              {cartLines.length > 0 && (
                <textarea
                  value={note}
                  onChange={(e) => setNote(e.target.value)}
                  maxLength={500}
                  rows={2}
                  placeholder="ملاحظة (اختياري)"
                  className="w-full border rounded-2xl p-3 text-sm outline-none focus:border-emerald-500"
                />
              )}
            </div>
            {cartLines.length > 0 && (
              <div className="p-4 border-t space-y-2">
                <div className="flex items-center justify-between font-extrabold text-lg">
                  <span>المجموع</span>
                  <span>{money(cartTotal)}</span>
                </div>
                <button
                  onClick={submit}
                  disabled={sending}
                  className="w-full bg-emerald-600 disabled:bg-gray-400 text-white rounded-2xl py-4 font-extrabold text-lg"
                >
                  {sending ? 'كنصيفطو...' : 'صيفط الطلب'}
                </button>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Saisie de la quantité */}
      {qtyEdit && (
        <div className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-6" onClick={() => setQtyEdit(null)}>
          <form
            className="bg-white rounded-2xl p-5 w-full max-w-xs space-y-3"
            onClick={(e) => e.stopPropagation()}
            onSubmit={(e) => {
              e.preventDefault()
              const [productId, unit] = qtyEdit.key.split('|')
              const n = Number(String(qtyEdit.value).replace(',', '.'))
              if (Number.isFinite(n)) setQty(productId, unit, n)
              setQtyEdit(null)
            }}
          >
            <p className="font-bold text-gray-800">شحال بغيتي ؟</p>
            <input
              autoFocus
              inputMode="decimal"
              value={qtyEdit.value}
              onChange={(e) => setQtyEdit({ ...qtyEdit, value: e.target.value })}
              className="w-full border rounded-xl px-3 py-2 text-xl text-center font-bold outline-none focus:border-emerald-500"
            />
            <div className="flex gap-2">
              <button type="submit" className="flex-1 bg-emerald-600 text-white rounded-xl py-2 font-bold">تأكيد</button>
              <button type="button" onClick={() => setQtyEdit(null)} className="flex-1 bg-gray-100 rounded-xl py-2 font-bold">إلغاء</button>
            </div>
          </form>
        </div>
      )}
    </div>
  )
}
