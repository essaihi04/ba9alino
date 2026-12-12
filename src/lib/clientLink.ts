// Lien de commande par client (رابط العميل) : un lien secret par client, envoyé
// par WhatsApp. Le client ouvre https://ba9alino.ma/c/<token>, voit les produits
// avec les prix de son niveau et envoie sa commande (statut « pending »).
// Tout passe par des fonctions SQL (migration 2026-12-12_lien_commande_client.sql).
import { supabase } from './supabase'

export const CLIENT_LINK_SOURCE = 'client_link'
export const CLIENT_LINK_LABEL = 'من رابط العميل'

const PUBLIC_ORIGIN = 'https://ba9alino.ma'

export const clientLinkUrl = (token: string) => `${PUBLIC_ORIGIN}/c/${token}`

/** Token du client (créé s'il n'existe pas ; nouveau token si regenerate). */
export async function getClientLinkToken(clientId: string, regenerate = false): Promise<string> {
  const { data, error } = await supabase.rpc('client_link_get', { p_client_id: clientId, p_regenerate: regenerate })
  if (error) throw error
  const token = (data as any)?.token
  if (!token) throw new Error('رابط غير متوفر')
  return token
}

export async function revokeClientLink(clientId: string): Promise<void> {
  const { error } = await supabase.rpc('client_link_revoke', { p_client_id: clientId })
  if (error) throw error
}

/** Numéro marocain au format international pour wa.me (0612345678 -> 212612345678). */
export function whatsappPhone(raw?: string | null): string | null {
  let digits = String(raw || '').replace(/[^\d+]/g, '')
  if (!digits) return null
  if (digits.startsWith('+')) digits = digits.slice(1)
  else if (digits.startsWith('00')) digits = digits.slice(2)
  else if (digits.startsWith('0')) digits = '212' + digits.slice(1)
  else if (digits.length === 9 && /^[5-7]/.test(digits)) digits = '212' + digits
  digits = digits.replace(/\D/g, '')
  return digits.length >= 11 ? digits : null
}

export function clientLinkMessage(clientName: string, url: string): string {
  const name = String(clientName || '').trim()
  return [
    `السلام عليكم${name ? ' ' + name : ''} 👋`,
    'هاد الرابط ديال السلعة بالأثمنة ديالك.',
    'ختار اللي بغيتي وصيفط الطلب، وحنا نوجدوه ليك إن شاء الله.',
    url,
    'شكرا 🙏',
  ].join('\n')
}

export function clientLinkWhatsAppUrl(phone: string | null | undefined, clientName: string, token: string): string {
  const text = encodeURIComponent(clientLinkMessage(clientName, clientLinkUrl(token)))
  const number = whatsappPhone(phone)
  return number ? `https://wa.me/${number}?text=${text}` : `https://wa.me/?text=${text}`
}

/**
 * Récupère (ou crée) le lien du client puis ouvre WhatsApp (celui de l'admin /
 * du commercial) vers le numéro du client, avec le message en darija et le lien.
 * L'onglet est ouvert AVANT l'attente réseau : sinon le navigateur du téléphone
 * le bloque (fenêtre non ouverte directement par le clic).
 */
export async function sendClientLinkWhatsApp(
  client: { id: string; company_name_ar?: string | null; contact_person_name?: string | null; contact_person_phone?: string | null },
  regenerate = false
): Promise<void> {
  const tab = window.open('', '_blank')
  try {
    const token = await getClientLinkToken(client.id, regenerate)
    const url = clientLinkWhatsAppUrl(client.contact_person_phone, client.company_name_ar || client.contact_person_name || '', token)
    if (tab) tab.location.href = url
    else window.location.href = url
  } catch (e) {
    try { tab?.close() } catch {}
    throw e
  }
}
