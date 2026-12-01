// Un commercial ne voit que SES clients : ceux qu'il a créés (created_by) ou
// qui lui sont attribués (commercial_id). À utiliser avec `.or(...)` sur la
// table `clients` dans toutes les pages commerciales.
export const commercialClientsFilter = (commercialId: string) =>
  `created_by.eq.${commercialId},commercial_id.eq.${commercialId}`
