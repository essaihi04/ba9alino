// Client d'une vente : règle commune (caisse, mise en attente, ventes hors ligne).
//
// Deux défauts à ne plus reproduire :
// 1. Une facture portait le NOM d'un vrai client mais était rattachée au client
//    général « عميل عام » : sa dette n'apparaissait pas dans le compte du client
//    (46 factures impayées corrigées le 23/12/2026).
// 2. La recherche du client général utilisait .maybeSingle() : dès qu'il existait
//    plusieurs fiches « عميل عام », la requête échouait et une NOUVELLE fiche était
//    créée à chaque vente sans client (plus de 2 400 fiches).
import { supabase } from './supabase'

export const GENERAL_CLIENT_NAME = 'عميل عام'
const GENERAL_CLIENT_CACHE_KEY = 'pos_general_client_id'

/** Noms qui désignent le client de passage (pas un vrai client). */
export const isGenericClientName = (name?: string | null): boolean => {
  const n = String(name ?? '').trim()
  return n === '' || n === GENERAL_CLIENT_NAME || n === 'زبون نقدي' || n === 'General Client'
}

/** Fiche « عميل عام » à réutiliser : toujours la plus ancienne, jamais une nouvelle s'il en existe une. */
export async function getGeneralClientId(): Promise<string | null> {
  const { data, error } = await supabase
    .from('clients')
    .select('id')
    .eq('company_name_ar', GENERAL_CLIENT_NAME)
    .order('created_at', { ascending: true, nullsFirst: true })
    .limit(1)
  if (error) throw error
  let id: string | null = data?.[0]?.id ? String(data[0].id) : null
  if (!id) {
    const ins = await supabase
      .from('clients')
      .insert({ company_name_ar: GENERAL_CLIENT_NAME, company_name_en: 'General Client' })
      .select('id')
      .single()
    if (ins.error) throw ins.error
    id = ins.data?.id ? String(ins.data.id) : null
  }
  if (id) {
    try { localStorage.setItem(GENERAL_CLIENT_CACHE_KEY, id) } catch {}
  }
  return id
}

/** Identifiant du client général mémorisé (utilisable hors connexion). */
export function getCachedGeneralClientId(): string | null {
  try { return localStorage.getItem(GENERAL_CLIENT_CACHE_KEY) || null } catch { return null }
}

/** Fiche client dont le nom est exactement `name` (une seule), sinon null. */
async function findUniqueClientIdByName(name: string): Promise<{ id: string | null; count: number }> {
  const { data, error } = await supabase
    .from('clients')
    .select('id')
    .eq('company_name_ar', name.trim())
    .or('is_active.is.null,is_active.eq.true')
    .limit(2)
  if (error) throw error
  const rows = data || []
  return { id: rows.length === 1 ? String(rows[0].id) : null, count: rows.length }
}

export class ClientNotResolvedError extends Error {
  constructor(name: string, count: number) {
    super(count === 0
      ? `⚠️ الزبون « ${name} » غير موجود في لائحة الزبناء. اختر الزبون من اللائحة قبل البيع، حتى يسجل الدين في حسابه.`
      : `⚠️ يوجد أكثر من زبون باسم « ${name} ». اختر الزبون الصحيح من اللائحة قبل البيع.`)
    this.name = 'ClientNotResolvedError'
  }
}

/**
 * Client à enregistrer sur la facture.
 * - Un identifiant de vrai client est gardé tel quel.
 * - Un vrai nom sans identifiant (ou avec l'identifiant du client général) est
 *   rattaché à la fiche qui porte exactement ce nom.
 * - strict (caisse en ligne) : si aucune fiche unique ne correspond, la vente est
 *   bloquée (ClientNotResolvedError) au lieu d'aller sur « عميل عام ».
 *   Non strict (file hors ligne) : repli sur le client général pour ne pas bloquer
 *   la file, le nom reste sur la facture.
 */
export async function resolveSaleClientId(
  clientId: string | null | undefined,
  clientName: string | null | undefined,
  opts: { strict?: boolean } = {},
): Promise<string | null> {
  const name = String(clientName ?? '').trim()
  const cachedGeneral = getCachedGeneralClientId()
  let looksGeneral = !clientId || (cachedGeneral != null && String(clientId) === cachedGeneral)

  // Vrai nom + identifiant : vérifier que cet identifiant n'est pas l'une des
  // anciennes fiches « عميل عام » (facture reprise, commande…).
  if (clientId && !looksGeneral && !isGenericClientName(name)) {
    const { data } = await supabase.from('clients').select('company_name_ar').eq('id', clientId).maybeSingle()
    if (data && isGenericClientName((data as any).company_name_ar)) looksGeneral = true
  }

  if (clientId && !looksGeneral) return String(clientId)

  if (!isGenericClientName(name)) {
    const { id, count } = await findUniqueClientIdByName(name)
    if (id) return id
    if (opts.strict) throw new ClientNotResolvedError(name, count)
  }
  if (clientId) return String(clientId)
  return getGeneralClientId()
}
