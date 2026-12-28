// File des ventes de caisse faites SANS connexion.
//
// Une vente hors ligne est gardée sur le PC (IndexedDB) avec tout ce qu'il faut
// pour l'enregistrer plus tard : la facture (numéro déjà attribué), le
// paiement (numéro déjà attribué) et les lignes pour la sortie de stock.
// Dès que la connexion revient, elle est envoyée au serveur.
//
// L'envoi est SANS DOUBLON, même s'il est relancé ou interrompu :
//   - facture : recherchée par son numéro + session de caisse avant création ;
//   - paiement : recherché par son numéro avant création ;
//   - stock : sync_reference_stock n'applique que l'écart (rejouer = 0).

import { supabase } from '../supabase'
import { syncReferenceStock } from '../stockMovements'
import { syncTicketReturn } from '../returns'
import { saveInvoicePaid } from '../invoiceBalance'
import { normalizeUnitType, saleBaseFactor, variantsForLine } from '../../utils/units'
import { idbGet, idbSet } from './idb'
import { isNetworkError } from './network'
import { isOfflineModeOn } from './mode'
import { resolveSaleClientId } from '../generalClient'

export type OfflineSale = {
  id: string                 // identifiant local
  created_at: string
  invoice: Record<string, any>   // ligne invoices à créer (sans client_id si client général)
  client_id: string | null       // null = client général « عميل عام »
  total: number
  paid: number
  status: string
  payment: Record<string, any> | null  // ligne payments à créer (sans invoice_id)
  warehouse_id: string | null
  attempts: number
  last_error?: string | null
}

const QUEUE_KEY = 'pos_offline_sales'
const DONE_KEY = 'pos_offline_sales_done'
export const OFFLINE_QUEUE_EVENT = 'ba9alino-offline-queue-changed'

const notify = (detail: any = {}) => {
  try { window.dispatchEvent(new CustomEvent(OFFLINE_QUEUE_EVENT, { detail })) } catch {}
}

export async function getOfflineSales(): Promise<OfflineSale[]> {
  const q = await idbGet<OfflineSale[]>(QUEUE_KEY)
  return Array.isArray(q) ? q : []
}

async function saveQueue(q: OfflineSale[]) {
  await idbSet(QUEUE_KEY, q)
  // Copie de secours dans localStorage (petite taille : quelques ventes)
  try { localStorage.setItem(QUEUE_KEY + '_backup', JSON.stringify(q)) } catch {}
  notify({ pending: q.length })
}

export async function queueOfflineSale(sale: Omit<OfflineSale, 'attempts' | 'last_error'>): Promise<boolean> {
  if (!isOfflineModeOn()) return false
const q = await getOfflineSales()
  if (q.some(s => s.id === sale.id)) return true
  q.push({ ...sale, attempts: 0, last_error: null })
  await saveQueue(q)
  return true
}

// Récupère la file depuis la copie localStorage si IndexedDB a été vidée
export async function restoreQueueBackup() {
  const q = await getOfflineSales()
  if (q.length > 0) return
  try {
    const raw = localStorage.getItem(QUEUE_KEY + '_backup')
    const b = raw ? JSON.parse(raw) : []
    if (Array.isArray(b) && b.length > 0) await saveQueue(b)
  } catch {}
}

// ---- Facteur « unité vendue → unité de base » (même règle que la caisse) ----
async function saleStockLines(items: any[], warehouseId: string | null) {
  const cache = new Map<string, any[]>()
  const out: { product_id: string; warehouse_id: string | null; quantity: number }[] = []
  for (const l of items || []) {
    const pid = String(l?.product_id || '')
    const qty = Number(l?.quantity) || 0
    if (!pid || !qty) continue
    let variants = cache.get(pid)
    if (!variants) {
      const withFactor = await supabase
        .from('product_variants')
        .select('id, unit_type, is_active, quantity_contained, primary_variant_id, base_factor')
        .eq('product_id', pid)
      if (withFactor.error) {
        if (isNetworkError(withFactor.error)) throw withFactor.error
        const legacy = await supabase
          .from('product_variants')
          .select('id, unit_type, is_active, quantity_contained, primary_variant_id')
          .eq('product_id', pid)
        if (legacy.error) throw legacy.error
        variants = legacy.data || []
      } else {
        variants = withFactor.data || []
      }
      variants = variants.map((v: any) => ({ ...v, unit_type: normalizeUnitType(v.unit_type) }))
      cache.set(pid, variants)
    }
    const pvid = String(l?.primary_variant_id || '')
    const scoped = variantsForLine(variants as any[], pvid)
    const factor = saleBaseFactor(normalizeUnitType(String(l?.unit_type || 'unit')), scoped as any)
    out.push({ product_id: pid, warehouse_id: warehouseId, quantity: -(qty * factor) })
  }
  return out
}

// Enregistre UNE vente sur le serveur (idempotent)
async function pushSale(sale: OfflineSale) {
  // Vrai nom de client : rattaché à sa fiche, jamais à « عميل عام » (non strict :
  // sans fiche unique, repli sur le client général pour ne pas bloquer la file).
  const clientId = await resolveSaleClientId(sale.client_id, sale.invoice?.client_name)

  // 1. Facture : déjà créée lors d'un envoi précédent ?
  let invoiceId: string | null = null
  if (sale.invoice.id) {
    const { data, error } = await supabase.from('invoices').select('id').eq('id', sale.invoice.id).maybeSingle()
    if (error) throw error
    invoiceId = data?.id || null
  }
  if (!invoiceId) {
    let q = supabase.from('invoices').select('id').eq('invoice_number', sale.invoice.invoice_number)
    if (sale.invoice.cash_session_id) q = q.eq('cash_session_id', sale.invoice.cash_session_id)
    const { data, error } = await q.limit(1).maybeSingle()
    if (error) throw error
    invoiceId = data?.id || null
  }
  if (!invoiceId) {
    const payload = { ...sale.invoice, client_id: clientId }
    let ins = await supabase.from('invoices').insert(payload).select('id').single()
    if (ins.error && String(ins.error.message || '').toLowerCase().includes('discount')) {
      const { discount_percent: _dp, discount_amount: _da, ...rest } = payload as any
      ins = await supabase.from('invoices').insert(rest).select('id').single()
    }
    if (ins.error) throw ins.error
    invoiceId = ins.data.id
  }

  // 2. Soldes de la facture
  const { error: balErr } = await saveInvoicePaid(String(invoiceId), sale.total, sale.paid, sale.status, null)
  if (balErr) console.warn('[offline] solde facture non synchronisé', balErr)

  // 3. Paiement (une seule fois)
  if (sale.payment && Number(sale.payment.amount) > 0) {
    const { data: existing, error } = await supabase
      .from('payments').select('id').eq('payment_number', sale.payment.payment_number).limit(1).maybeSingle()
    if (error) throw error
    if (!existing) {
      const ins = await supabase.from('payments').insert({ ...sale.payment, invoice_id: invoiceId, client_id: clientId })
      if (ins.error) throw ins.error
    }
  }

  // 4. Sortie de stock (n'applique que l'écart : rejouer ne déduit rien de plus)
  await syncReferenceStock({
    referenceType: 'invoice',
    referenceId: String(invoiceId),
    type: 'sale',
    targets: await saleStockLines(sale.invoice.items || [], sale.warehouse_id),
    baseline: [],
    note: `${sale.invoice.invoice_number} (hors ligne)`,
  })

  // 5. Lignes « مرتجع » du ticket : page المرتجعات et journal
  if ((sale.invoice.items || []).some((it: any) => Number(it?.quantity) < 0)) {
    try {
      await syncTicketReturn(String(invoiceId))
    } catch (e) {
      if (isNetworkError(e)) throw e
      console.warn('[offline] retour du ticket non inscrit', e)
    }
  }
}

let syncing = false

export type SyncResult = { sent: number; failed: number; pending: number; offline: boolean }

// Envoie toutes les ventes en attente. S'arrête à la première coupure réseau.
export async function syncOfflineSales(): Promise<SyncResult> {
  if (syncing) return { sent: 0, failed: 0, pending: (await getOfflineSales()).length, offline: false }
  syncing = true
  notify({ syncing: true })
  let sent = 0, failed = 0, offline = false
  try {
    await restoreQueueBackup()
    let queue = await getOfflineSales()
    if (queue.length === 0) return { sent, failed, pending: 0, offline }
    // Session valide (rafraîchit le jeton expiré pendant la coupure)
    try { await supabase.auth.getSession() } catch {}

    for (const sale of [...queue]) {
      try {
        await pushSale(sale)
        sent++
        queue = (await getOfflineSales()).filter(s => s.id !== sale.id)
        await saveQueue(queue)
        const done = (await idbGet<any[]>(DONE_KEY)) || []
        done.unshift({ id: sale.id, invoice_number: sale.invoice.invoice_number, total: sale.total, synced_at: new Date().toISOString() })
        await idbSet(DONE_KEY, done.slice(0, 100))
      } catch (e: any) {
        if (isNetworkError(e)) { offline = true; break }
        failed++
        queue = (await getOfflineSales()).map(s => s.id === sale.id
          ? { ...s, attempts: (s.attempts || 0) + 1, last_error: String(e?.message || e) }
          : s)
        await saveQueue(queue)
        console.error('[offline] vente non envoyée', sale.invoice.invoice_number, e)
      }
    }
    return { sent, failed, pending: queue.length, offline }
  } finally {
    syncing = false
    notify({ syncing: false })
  }
}

let started = false

// Envoi automatique : au retour de la connexion, au démarrage, puis chaque minute
export function startOfflineSync() {
  if (started || typeof window === 'undefined') return
  started = true
  const run = () => { if (navigator.onLine !== false) syncOfflineSales().catch(() => {}) }
  window.addEventListener('online', run)
  setTimeout(run, 3000)
  setInterval(async () => {
    if ((await getOfflineSales()).length > 0) run()
  }, 60_000)
}
