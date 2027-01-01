// Listes toujours à jour sur l'écran ouvert : quand une vente, une commande, un
// paiement, un client… change sur un autre PC ou téléphone, la page se recharge
// seule, sans masquer la liste et jamais pendant une saisie.
//
// La base répond « telle table a changé » (fonction live_stamps de
// database-migrations/2026-12-26_live_stamps.sql) ; sans cette fonction, la page
// se comporte comme avant.
import { useEffect, useRef } from 'react'
import { supabase } from './supabase'
import { PAYMENT_DELETED_EVENT } from './paymentMeta'

export type LiveTable =
  | 'orders' | 'invoices' | 'payments' | 'returns' | 'clients' | 'purchases' | 'purchase_payments'
  | 'suppliers' | 'supplier_payments' | 'expenses' | 'promotions' | 'product_categories'
  | 'products' | 'product_variants' | 'warehouse_stock' | 'stock_transfers'

const fetchStamp = async (tables: LiveTable[]): Promise<string> => {
  const { data, error } = await supabase.rpc('live_stamps', { p_tables: `{${tables.join(',')}}` }, { get: true })
  if (error) throw error
  return tables.map(t => `${t}=${(data as any)?.[t] ?? ''}`).join('|')
}

/** Fenêtre ouverte ou champ en cours de saisie (hors recherche) : ne rien recharger. */
export const isScreenBusy = (): boolean => {
  const el = document.activeElement as HTMLInputElement | null
  if (el && ['INPUT', 'TEXTAREA'].includes(el.tagName) && !['checkbox', 'radio', 'button'].includes(el.type)
    && !/بحث/.test(el.placeholder || '') && el.type !== 'search') return true
  return Array.from(document.querySelectorAll<HTMLElement>('.fixed.inset-0'))
    .some(o => o.offsetWidth > 0 && getComputedStyle(o).pointerEvents !== 'none')
}

export function useLiveSync(
  tables: LiveTable[],
  onChange: () => void,
  options: {
    intervalMs?: number
    /** Page qui affiche d'abord une copie gardée : comparée dès l'ouverture. */
    cacheName?: string
  } = {},
) {
  const { intervalMs = 20000, cacheName } = options
  const onChangeRef = useRef(onChange)
  onChangeRef.current = onChange
  const tablesKey = tables.join(',')

  useEffect(() => {
    const list = tablesKey.split(',') as LiveTable[]
    const storeKey = cacheName ? `ba9alino:live:${cacheName}` : null
    let seen: string | null = null
    try { if (storeKey) seen = sessionStorage.getItem(storeKey) } catch {}
    let stopped = false
    let checking = false
    let timer: ReturnType<typeof setTimeout> | null = null

    const flush = () => {
      timer = null
      if (stopped) return
      if (isScreenBusy()) { timer = setTimeout(flush, 2000); return }
      onChangeRef.current()
    }
    const check = async () => {
      if (checking || stopped || document.hidden || navigator.onLine === false) return
      checking = true
      try {
        const next = await fetchStamp(list)
        if (stopped) return
        const changed = seen !== null && seen !== next
        seen = next
        try { if (storeKey) sessionStorage.setItem(storeKey, next) } catch {}
        // Une vente écrit plusieurs tables à la suite : un seul rechargement
        if (changed && !timer) timer = setTimeout(flush, 1500)
      } catch {
        // réseau coupé ou fonction absente : nouvelle tentative au prochain passage
      } finally {
        checking = false
      }
    }
    const onVisible = () => { if (!document.hidden) check() }
    document.addEventListener('visibilitychange', onVisible)
    window.addEventListener('focus', onVisible)
    window.addEventListener('online', onVisible)
    window.addEventListener(PAYMENT_DELETED_EVENT, onVisible)
    const interval = setInterval(check, intervalMs)
    check()
    return () => {
      stopped = true
      // Changement vu mais pas encore affiché : redemandé à la prochaine ouverture
      if (timer) {
        clearTimeout(timer)
        try { if (storeKey) sessionStorage.setItem(storeKey, '') } catch {}
      }
      clearInterval(interval)
      document.removeEventListener('visibilitychange', onVisible)
      window.removeEventListener('focus', onVisible)
      window.removeEventListener('online', onVisible)
      window.removeEventListener(PAYMENT_DELETED_EVENT, onVisible)
    }
  }, [tablesKey, intervalMs, cacheName])
}
