import { supabase } from './supabase'
import { isRealSale } from './invoiceBalance'
import { loadReturnableInvoice } from './returns'
import { orderCollected } from './orderPayment'

// ─── Statut d'une commande : règle commune ────────────────────────────────
// Dès qu'une commande est VENDUE en caisse, c'est la vente qui commande : son
// statut ne peut plus être que « vendue, à livrer » ou « livrée ». Avant, on
// pouvait la remettre à « confirmée » à la main alors que le stock était sorti
// et la dette enregistrée : Commandes et Ventes ne disaient plus la même chose.

// Vendue en caisse (stock sorti), marchandise pas encore remise au client
export const ORDER_SOLD = 'sold'
export const ORDER_SOLD_LABEL = 'مباع - في انتظار التسليم'

// Statuts d'une commande dont la marchandise est sortie du stock par une vente
export const isSoldStatus = (status?: string | null) =>
  status === 'delivered' || status === ORDER_SOLD

export interface OrderSale { id: string; invoice_number: string }

export async function fetchOrderSale(orderId: string): Promise<OrderSale | null> {
  const { data, error } = await supabase
    .from('invoices')
    .select('id, invoice_number, status, cash_session_id')
    .eq('order_id', orderId)
    .not('cash_session_id', 'is', null)
    .order('created_at', { ascending: false })
  // Vérification impossible : ne jamais laisser passer un changement à l'aveugle
  if (error) throw error
  const sale = (data || []).find(isRealSale)
  return sale ? { id: String(sale.id), invoice_number: String(sale.invoice_number || '') } : null
}

// Tout rendu, et par des retours VALIDÉS (un retour en attente n'a pas encore
// remis la marchandise en stock).
const isFullyReturned = async (saleId: string) => {
  const { data: pending, error } = await supabase
    .from('returns').select('id').eq('invoice_id', saleId).eq('status', 'pending').limit(1)
  if (error) throw error
  if (pending && pending.length > 0) return false
  const { lines } = await loadReturnableInvoice(saleId)
  return lines.length > 0 && lines.every(l => l.max <= 0)
}

// Message (arabe) si le changement est interdit, null s'il est permis.
export async function orderStatusBlock(orderId: string, nextStatus: string): Promise<string | null> {
  const sale = await fetchOrderSale(orderId)
  if (!sale) {
    if (nextStatus === 'cancelled' || nextStatus === 'rejected') {
      // Annulée avec un encaissement : l'argent resterait compté sans commande
      const collected = await orderCollected(orderId)
      if (collected > 0.009) {
        return `تم تحصيل ${collected.toFixed(2)} MAD على هذا الطلب.\nأرجع المبلغ للعميل، ثم غير حالة الدفع إلى «غير مدفوع» من صفحة الطلبات (تغيير الحالة)، وبعدها ألغ الطلب.`
      }
    }
    return isSoldStatus(nextStatus)
      ? 'هذا الطلب لم يتم بيعه بعد. يجب إتمام البيع من الكايس أولا.'
      : null
  }
  if (isSoldStatus(nextStatus)) return null
  if (nextStatus === 'cancelled') {
    if (await isFullyReturned(sale.id)) return null
    return `هذا الطلب تم بيعه (${sale.invoice_number}).\nلإلغائه، احذف الفاتورة من صفحة المبيعات (حدد الفاتورة ثم « حذف ») مع اختيار « إلغاء الطلب أيضا »: يرجع المخزون ويصحح الدين.`
  }
  return `هذا الطلب تم بيعه (${sale.invoice_number}).\nالحالات الممكنة: «${ORDER_SOLD_LABEL}» أو «تم التسليم».`
}
