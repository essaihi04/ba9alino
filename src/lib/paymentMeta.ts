// Paiements : date, personne qui a payé (facultatif) et compte qui enregistre.
// Une seule façon d'écrire ces informations pour toutes les pages.
import { supabase } from './supabase'
import { useAuthStore } from '../store/auth'
import { getActiveProfile } from './activeProfile'

export type PaymentMeta = { date: string; payer: string }
export type PaymentTable = 'payments' | 'supplier_payments' | 'purchase_payments'

// Un historique déjà ouvert se recharge quand un paiement est enregistré
export const PAYMENT_SAVED_EVENT = 'ba9alino-payment-saved'
// Paiement supprimé depuis un historique : la page qui le contient se recharge aussi
export const PAYMENT_DELETED_EVENT = 'ba9alino-payment-deleted'

// Date locale (toISOString() donne la veille entre minuit et 1 h au Maroc)
export const todayLocal = () => {
  const d = new Date()
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

export const emptyPaymentMeta = (): PaymentMeta => ({ date: todayLocal(), payer: '' })

// Nom du compte utilisé sur cet appareil
export function currentActorName(): string | null {
  try {
    const profile = getActiveProfile()
    if (profile === 'commercial') return localStorage.getItem('commercial_name') || null
    if (profile === 'employee') return localStorage.getItem('employee_name') || null
    const user: any = useAuthStore.getState().user
      || JSON.parse(localStorage.getItem('ba9alino_last_user') || 'null')
    return user?.user_metadata?.name || user?.user_metadata?.full_name || user?.email || null
  } catch {
    return null
  }
}

// Colonnes à ajouter à la ligne d'un paiement
export const paymentMetaColumns = (payer?: string | null) => ({
  paid_by_name: String(payer || '').trim() || null,
  recorded_by_name: currentActorName(),
})

const META_COLUMNS = ['paid_by_name', 'recorded_by_name', 'received_by']

// Enregistre un paiement. Si la base n'a pas encore les nouvelles colonnes, le
// paiement est enregistré sans elles plutôt que refusé.
export async function insertPaymentRow(table: PaymentTable, row: Record<string, any>): Promise<{ error: any | null }> {
  // Facture annulée entre-temps (page restée ouverte) : le paiement la remettait
  // « payée » et comptait deux fois l'argent d'une facture en double.
  if (table === 'payments' && row.invoice_id && String(row.status || 'completed') === 'completed') {
    const { data: inv } = await supabase.from('invoices').select('status, invoice_number').eq('id', row.invoice_id).maybeSingle()
    if (['cancelled', 'canceled'].includes(String((inv as any)?.status || ''))) {
      const message = `الفاتورة ${(inv as any).invoice_number || ''} ملغاة، لا يمكن تسجيل دفعة عليها. حدث الصفحة.`
      alert(`❌ ${message}`)
      return { error: { message, code: 'INVOICE_CANCELLED' } }
    }
  }
  let payload = { ...row }
  for (;;) {
    const { error } = await supabase.from(table).insert(payload)
    if (!error) {
      try { window.dispatchEvent(new CustomEvent(PAYMENT_SAVED_EVENT)) } catch {}
      return { error: null }
    }
    const msg = String(error.message || '')
    const missing = META_COLUMNS.find(c => c in payload && msg.includes(c))
    if (!missing) return { error }
    const { [missing]: _drop, ...rest } = payload
    payload = rest
  }
}
