// Clients dans le compte vendeur (commercial).
//
// Demande du 26/12/2026 : chaque vendeur voit TOUS les clients de l'admin et ceux
// des autres vendeurs (avant : seulement les siens).
import { GENERAL_CLIENT_NAME, isGenericClientName } from './generalClient'

/**
 * Vrais clients seulement : la base contient plus de 2 400 fiches « عميل عام » en
 * double (ancien défaut de la caisse). À utiliser avec `.not(...realClientsOnly)`.
 */
export const realClientsOnly: [string, string, string] = [
  'company_name_ar', 'in', `("${GENERAL_CLIENT_NAME}","زبون نقدي","General Client","")`,
]

/** Même règle, pour les noms avec des espaces en trop ; sans les clients supprimés (is_active = false). */
export const keepRealClients = <T extends { company_name_ar?: string | null; is_active?: boolean | null }>(rows: T[] | null | undefined): T[] =>
  (rows || []).filter(c => c.is_active !== false && !isGenericClientName(c.company_name_ar))

/**
 * Clients PROPRES à un vendeur : créés par lui (created_by) ou attribués
 * (commercial_id). Pour ses statistiques et pour la modification d'une fiche.
 */
export const commercialClientsFilter = (commercialId: string) =>
  `created_by.eq.${commercialId},commercial_id.eq.${commercialId}`

interface OwnedClient { created_by?: string | null; commercial_id?: string | null }

export const isOwnClient = (client: OwnedClient, commercialId: string | null): boolean =>
  !!commercialId && (client.created_by === commercialId || client.commercial_id === commercialId)

/** Vendeur d'un client : celui à qui il est attribué, sinon celui qui l'a créé. */
export const clientSellerId = (client: OwnedClient, sellerIds: { has(id: string): boolean }): string | null => {
  if (client.commercial_id && sellerIds.has(client.commercial_id)) return client.commercial_id
  if (client.created_by && sellerIds.has(client.created_by)) return client.created_by
  return null
}
