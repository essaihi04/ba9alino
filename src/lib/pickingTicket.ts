import { supabase } from './supabase'
import { baseSaleUnit, isPackUnit, normalizeUnitType, piecesPerSaleUnit, splitInPacks } from '../utils/units'

// ======== BON DE RASSEMBLEMENT (ticket 80 mm, pleine largeur) ========
// Plusieurs documents (commandes ou ventes) → un seul bon : chaque produit
// regroupé avec son TOTAL, le détail par client en dessous et une case à
// cocher par ligne pour préparer/emballer ; puis la liste de livraison par
// client (adresse, téléphone, vendeur) avec une case à cocher.
// Écriture petite et lignes serrées pour économiser le papier.
// options.productsOnly : seulement les produits regroupés avec leur total.

export interface PickingItem {
  product_id?: string | null
  name: string
  quantity: number
  unit_type?: string | null
}

export interface PickingDoc {
  number: string
  clientName: string
  sellerName?: string
  amount: number
  phone?: string | null
  address?: string | null
  items: PickingItem[]
}

/** Styles communs des tickets 80 mm : le contenu occupe toute la largeur du papier. */
export const TICKET_PAGE_STYLE =
  '@page { size: 80mm auto; margin: 0; } html, body { width: 100%; margin: 0; padding: 0; } * { -webkit-print-color-adjust: exact; print-color-adjust: exact; }'
export const TICKET_BOX_STYLE =
  'width: 100%; max-width: 100%; box-sizing: border-box; margin: 0; padding: 1mm 1.5mm;'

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

/**
 * Ouvre la fenêtre d'impression du bon. `loadDocs` est appelé APRÈS l'ouverture
 * de la fenêtre (sinon le navigateur la bloque comme pop-up).
 */
export async function printPickingTicket(
  loadDocs: () => Promise<PickingDoc[]>,
  options?: { productsOnly?: boolean; kindLabel?: string }
) {
  const productsOnly = !!options?.productsOnly
  const kindLabel = options?.kindLabel || 'الطلبات'
  const printWindow = window.open('', '_blank', 'width=420,height=900')
  if (!printWindow) { alert('يرجى السماح بالنوافذ المنبثقة للطباعة'); return }
  printWindow.document.write('<p style="font-family:sans-serif;text-align:center;margin-top:40px">... جاري التحضير</p>')
  try {
    const list = await loadDocs()
    if (list.length === 0) { printWindow.close(); alert('لا توجد عناصر صالحة للتجميع'); return }

    // Unités de vente des produits (contenu du carton, du sac…) pour regrouper
    // cartons et pièces d'un même produit : 40 pièces -> « 3 كرتون + 4 pièce ».
    const productIds = Array.from(new Set(list.flatMap(d => d.items.map(it => it.product_id)).filter(Boolean))) as string[]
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
    for (const d of list) {
      for (const it of d.items) {
        const qty = Number(it.quantity) || 0
        // Quantité négative = retour du client : rien à préparer
        if (!(qty > 0)) continue
        const name = it.name
        const unit = normalizeUnitType(it.unit_type || 'unit')
        const vs = (it.product_id && variantsByProduct.get(it.product_id)) || []
        const base = baseSaleUnit(vs)
        const content = piecesPerSaleUnit(unit, vs)
        const convertible = unit === base || (isPackUnit(unit) && content > 1)
        const key = convertible ? `${it.product_id || name}|${base}` : `${it.product_id || name}|${unit}`
        const g = groups.get(key) || { name, unit: convertible ? base : unit, total: 0, lines: [] as Line[], vs: convertible ? vs : [] }
        g.total += convertible ? qty * content : qty
        const existing = g.lines.find(l => l.order === d.number && l.unit === unit)
        if (existing) existing.qty += qty
        else g.lines.push({ client: d.clientName, order: d.number, qty, unit })
        groups.set(key, g)
      }
    }
    const totalText = (p: { total: number; unit: string; vs: any[] }) =>
      p.vs.length > 0
        ? splitInPacks(p.total, p.vs).map(x => `${fmt(x.quantity)} ${unitLabel(x.unit)}`).join(' + ')
        : `${fmt(p.total)} ${unitLabel(p.unit)}`
    const products = Array.from(groups.values()).sort((a, b) => a.name.localeCompare(b.name, 'ar'))
    const totalsByUnit = new Map<string, number>()
    products.forEach(p => totalsByUnit.set(p.unit, (totalsByUnit.get(p.unit) || 0) + p.total))
    const grandAmount = list.reduce((s, d) => s + (Number(d.amount) || 0), 0)

    let companyInfo: any = {}
    try { companyInfo = JSON.parse(localStorage.getItem('companyInfo') || '{}') || {} } catch { companyInfo = {} }
    const companyName = companyInfo.company_name_ar || companyInfo.company_name || 'BA9ALINO'
    const now = new Date()
    const box = '<span style="display:inline-block;width:11px;height:11px;border:1px solid #000;margin-left:4px;vertical-align:middle;"></span>'
    const sellers = Array.from(new Set(list.map(d => d.sellerName || '').filter(Boolean)))

    const productsOnlyHtml = products.map((p, i) => `
      <div style="display:flex; align-items:center; gap:4px; border-bottom: 1px dashed #000; padding: 2px 0; font-size: 12px; page-break-inside: avoid;">
        ${box}<div style="flex:1;">${i + 1}. ${esc(p.name)}</div>
        <div style="white-space:nowrap; font-size: 13.5px;">${totalText(p)}</div>
      </div>`).join('')

    const productsHtml = productsOnly ? productsOnlyHtml : products.map((p, i) => `
      <div style="border-bottom: 1px dashed #000; padding: 2px 0; page-break-inside: avoid;">
        <div style="display:flex; align-items:flex-start; gap:4px; font-size: 12px;">
          ${box}<div style="flex:1;">${i + 1}. ${esc(p.name)}</div>
        </div>
        ${p.lines.map(l => `
          <div style="display:flex; justify-content:space-between; align-items:center; font-size: 10px; padding: 2px 0; margin-right: 16px;">
            <div>${box}${esc(l.client)} <span style="font-size: 10px;">(${esc(l.order)})</span></div>
            <div style="white-space:nowrap;">${fmt(l.qty)} ${unitLabel(l.unit)}</div>
          </div>`).join('')}
        <div style="display:flex; justify-content:space-between; font-size: 12.5px; margin-top: 3px; border-top: 1px solid #000; padding-top: 3px;">
          <div>المجموع</div>
          <div>${totalText(p)}</div>
        </div>
      </div>`).join('')

    const deliveryHtml = productsOnly ? '' : list.map((d, i) => `
      <div style="border-bottom: 1px dashed #000; padding: 2px 0; page-break-inside: avoid;">
        <div style="display:flex; justify-content:space-between; font-size: 11px;">
          <div>${box}${i + 1}. ${esc(d.clientName)}</div>
          <div style="white-space:nowrap;">${(Number(d.amount) || 0).toFixed(2)} د.م</div>
        </div>
        <div style="font-size: 10px; margin-right: 16px;">
          ${esc(d.number)}${d.sellerName ? ` • ${esc(d.sellerName)}` : ''}
          ${d.phone ? `<br/>📞 ${esc(d.phone)}` : ''}
          ${d.address ? `<br/>📍 ${esc(d.address)}` : ''}
        </div>
      </div>`).join('')

    const html = `
      <html>
        <head>
          <title>بون التجميع (${list.length})</title>
          <style>${TICKET_PAGE_STYLE}</style>
        </head>
        <body>
          <div style="direction: rtl; font-family: Arial, Tahoma, sans-serif; color: #000; ${TICKET_BOX_STYLE} font-size: 10px; line-height: 1.2; font-weight: 900; -webkit-text-stroke: 0.35px #000;">
            <div style="text-align: center; margin-bottom: 3px;">
              <div style="font-size: 14px;">${esc(companyName)}</div>
              <div style="font-size: 13.5px; border: 2px solid #000; padding: 2px; margin-top: 2px;">بون التجميع والتحضير</div>
              <div style="font-size: 10px; margin-top: 2px;">${now.toLocaleDateString('fr-MA')} ${now.toLocaleTimeString('fr-MA', { hour: '2-digit', minute: '2-digit' })}</div>
            </div>
            ${productsOnly ? '<div style="border-top: 2px solid #000; margin: 3px 0 0;"></div>' : `<div style="border-top: 2px solid #000; border-bottom: 2px solid #000; padding: 2px 0; margin: 3px 0; font-size: 10px;">
              <div style="display:flex; justify-content:space-between;"><div>عدد ${kindLabel}</div><div>${list.length}</div></div>
              <div style="display:flex; justify-content:space-between;"><div>عدد المنتجات</div><div>${products.length}</div></div>
              ${sellers.length ? `<div>الباعة: ${sellers.map(esc).join('، ')}</div>` : ''}
            </div>

            <div style="font-size: 12px; text-align:center; background:#000; color:#fff; -webkit-text-stroke: 0; padding: 1px 0;">المنتجات مجمّعة</div>`}
            ${productsHtml || '<div style="text-align:center;padding:8px;">لا توجد منتجات</div>'}

            ${productsOnly ? '' : `<div style="border: 2px solid #000; padding: 4px; margin: 4px 0; font-size: 10px;">
              <div style="text-align:center; font-size: 11px;">المجموع العام</div>
              ${Array.from(totalsByUnit.entries()).map(([u, q]) => `<div style="display:flex; justify-content:space-between;"><div>${unitLabel(u)}</div><div>${fmt(q)}</div></div>`).join('')}
              <div style="display:flex; justify-content:space-between; border-top:1px solid #000; margin-top:3px; padding-top:3px;"><div>القيمة</div><div>${grandAmount.toFixed(2)} د.م</div></div>
            </div>`}

            ${productsOnly ? '' : `<div style="font-size: 12px; text-align:center; background:#000; color:#fff; -webkit-text-stroke: 0; padding: 1px 0; margin-top: 5px;">التوصيل حسب الزبون</div>
            ${deliveryHtml}`}

            ${productsOnly ? '' : `<div style="margin-top: 12px; font-size: 10px;">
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
