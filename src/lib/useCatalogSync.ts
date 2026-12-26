// Produits toujours à jour sur l'écran ouvert, quel que soit l'endroit du changement :
//  - autre onglet du même appareil : événement `storage` (productSync), immédiat ;
//  - autre PC / téléphone : on demande régulièrement à la base l'heure du dernier
//    changement de produit (2 toutes petites lectures) et on recharge le catalogue
//    seulement si elle a avancé.
// La base tient cette heure elle-même (trigger de
// database-migrations/2026-12-26_products_updated_at.sql) ; sans lui, seule la
// synchronisation entre onglets fonctionne.
import { useEffect, useRef } from 'react'
import { supabase } from './supabase'
import { markProductsChanged, onProductsChanged } from './productSync'

const stampKey = () => {
  let org = 'none'
  try { org = localStorage.getItem('organization_id') || 'none' } catch {}
  return `ba9alino:catalog-stamp:${org}`
}

const lastUpdateOf = async (table: 'products' | 'product_variants'): Promise<string> => {
  const { data, error } = await supabase
    .from(table)
    .select('updated_at')
    .order('updated_at', { ascending: false, nullsFirst: false })
    .limit(1)
  if (error) throw error
  return String((data as any)?.[0]?.updated_at || '')
}

/** Le dernier changement n'a pas pu être affiché : il sera redemandé. */
export const forgetCatalogStamp = () => {
  try { localStorage.removeItem(stampKey()) } catch {}
}

/** Le catalogue a-t-il changé sur le serveur depuis la dernière vérification ? */
export async function checkServerCatalog(): Promise<boolean> {
  const [p, v] = await Promise.all([lastUpdateOf('products'), lastUpdateOf('product_variants')])
  const key = stampKey()
  const next = `${p}|${v}`
  const seen = localStorage.getItem(key)
  if (seen === next) return false
  localStorage.setItem(key, next)
  markProductsChanged()
  return true
}

/**
 * Appelle `onChange` quand un produit change (cet appareil ou un autre).
 * `isBusy` : saisie en cours, le rechargement attend qu'elle soit finie.
 */
export function useCatalogSync(onChange: () => void, options: { intervalMs?: number; isBusy?: () => boolean } = {}) {
  const { intervalMs = 20000 } = options
  const onChangeRef = useRef(onChange)
  onChangeRef.current = onChange
  const isBusyRef = useRef(options.isBusy)
  isBusyRef.current = options.isBusy

  useEffect(() => {
    let stopped = false
    let checking = false
    let pending = false
    let timer: ReturnType<typeof setTimeout> | null = null

    const flush = () => {
      if (stopped || !pending) return
      if (isBusyRef.current?.()) { timer = setTimeout(flush, 2000); return }
      pending = false
      onChangeRef.current()
    }
    // Plusieurs écritures de suite (vente de 15 produits) = un seul rechargement
    const request = () => {
      pending = true
      if (timer) clearTimeout(timer)
      timer = setTimeout(flush, 600)
    }
    const check = async () => {
      if (checking || stopped || document.hidden || navigator.onLine === false) return
      checking = true
      try {
        if (await checkServerCatalog()) request()
      } catch {
        // réseau coupé : nouvelle tentative au prochain passage
      } finally {
        checking = false
      }
    }

    const offStorage = onProductsChanged(request)
    const onVisible = () => { if (!document.hidden) check() }
    document.addEventListener('visibilitychange', onVisible)
    window.addEventListener('focus', onVisible)
    window.addEventListener('online', onVisible)
    const interval = setInterval(check, intervalMs)
    check()
    return () => {
      stopped = true
      if (timer) clearTimeout(timer)
      clearInterval(interval)
      offStorage()
      document.removeEventListener('visibilitychange', onVisible)
      window.removeEventListener('focus', onVisible)
      window.removeEventListener('online', onVisible)
    }
  }, [intervalMs])
}
