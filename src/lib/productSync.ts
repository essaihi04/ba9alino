// Synchronisation des produits entre la page Produits, la caisse et le commercial.
//
// Chaque page garde le catalogue en cache 2 minutes. Après une modification
// (prix, unité de vente…), on vide ces caches et on note l'heure du changement :
// un cache plus ancien que ce changement n'est plus utilisé, et les autres
// onglets ouverts sont prévenus (événement `storage`) pour se recharger.

const CHANGED_AT_KEY = 'ba9alino:products-changed-at'
const CACHE_KEY_PARTS = ['pos_products_cache', 'products_page_cache', 'commercial_new_order_cache', 'ba9alino_products_v3']

export const markProductsChanged = () => {
  try {
    const keys: string[] = []
    for (let i = 0; i < sessionStorage.length; i++) {
      const k = sessionStorage.key(i)
      if (k && CACHE_KEY_PARTS.some(part => k.includes(part))) keys.push(k)
    }
    keys.forEach(k => sessionStorage.removeItem(k))
  } catch {
    // stockage indisponible
  }
  try {
    localStorage.setItem(CHANGED_AT_KEY, String(Date.now()))
  } catch {
    // stockage indisponible
  }
}

export const productsChangedAt = (): number => {
  try {
    return Number(localStorage.getItem(CHANGED_AT_KEY) || 0) || 0
  } catch {
    return 0
  }
}

/** Un cache créé à `ts` est-il encore utilisable ? */
export const isProductCacheFresh = (ts: number | undefined, ttlMs: number): boolean =>
  typeof ts === 'number' && Date.now() - ts < ttlMs && ts >= productsChangedAt()

/** Appelle `onChange` quand un autre onglet modifie des produits. Retourne le désabonnement. */
export const onProductsChanged = (onChange: () => void): (() => void) => {
  const handler = (e: StorageEvent) => {
    if (e.key === CHANGED_AT_KEY) onChange()
  }
  window.addEventListener('storage', handler)
  return () => window.removeEventListener('storage', handler)
}
