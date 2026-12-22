import { supabase } from './supabase'
import { normalizeUnitType } from '../utils/units'

// Dernier prix vendu à un client pour chaque produit + unité, d'après ses
// ventes (factures) ET ses commandes (bons du commercial pas encore facturés).
// La vente / commande la plus récente l'emporte.

export interface ClientPriceHit {
  price: number
  date: string | null
  /** Numéro de la facture ou de la commande d'origine */
  reference: string
  /** id de la facture / commande (pour exclure celle en cours de modification) */
  sourceId: string
}

export const clientPriceKey = (productId: string, unitType?: string | null) =>
  `${productId}|${normalizeUnitType(unitType || 'unit')}`

export async function fetchClientLastPrices(clientId: string): Promise<Record<string, ClientPriceHit[]>> {
  const hitsByKey: Record<string, ClientPriceHit[]> = {}
  const push = (productId: string, unitType: string | null | undefined, hit: ClientPriceHit) => {
    if (!productId || !(hit.price > 0)) return
    const key = clientPriceKey(productId, unitType)
    const list = hitsByKey[key] || (hitsByKey[key] = [])
    if (!list.some((h) => h.sourceId === hit.sourceId)) list.push(hit)
  }

  const [invRes, ordRes] = await Promise.all([
    supabase
      .from('invoices')
      .select('id, invoice_number, invoice_date, created_at, status, items')
      .eq('client_id', clientId)
      .order('created_at', { ascending: false })
      .limit(120),
    supabase
      .from('orders')
      .select('id, order_number, order_date, created_at, status, order_items(product_id, unit_price, unit_type, quantity)')
      .eq('client_id', clientId)
      .order('order_date', { ascending: false })
      .limit(120),
  ])

  for (const inv of (invRes.data || []) as any[]) {
    if (inv.status === 'cancelled') continue
    for (const it of (Array.isArray(inv.items) ? inv.items : []) as any[]) {
      if (it?.is_gift || Number(it?.quantity) < 0) continue
      push(it?.product_id, it?.unit_type, {
        price: Number(it?.unit_price || 0),
        date: inv.invoice_date || inv.created_at || null,
        reference: inv.invoice_number || '',
        sourceId: String(inv.id),
      })
    }
  }
  for (const ord of (ordRes.data || []) as any[]) {
    if (ord.status === 'cancelled') continue
    for (const it of (ord.order_items || []) as any[]) {
      if (Number(it?.quantity) < 0) continue
      push(it?.product_id, it?.unit_type, {
        price: Number(it?.unit_price || 0),
        date: ord.order_date || ord.created_at || null,
        reference: ord.order_number || '',
        sourceId: String(ord.id),
      })
    }
  }

  // Le plus récent d'abord
  for (const key of Object.keys(hitsByKey)) {
    hitsByKey[key].sort((a, b) => new Date(b.date || 0).getTime() - new Date(a.date || 0).getTime())
  }
  return hitsByKey
}

export const formatPriceDate = (d?: string | null) => {
  if (!d) return ''
  const date = new Date(d)
  return isNaN(date.getTime()) ? '' : date.toLocaleDateString('fr-FR', { day: '2-digit', month: '2-digit', year: '2-digit' })
}
