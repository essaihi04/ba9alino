// Petit stockage clé → valeur dans IndexedDB (persistant sur le PC, plusieurs
// Mo possibles, contrairement à sessionStorage perdu à la fermeture).
// Sert à garder les données de la caisse et la file des ventes hors ligne.

import { isOfflineModeOn } from './mode'

const DB_NAME = 'ba9alino_offline'
const QUEUE_KEYS = new Set(['write_queue', 'write_queue_failed', 'pos_offline_sales', 'pos_offline_sales_done'])
const STORE = 'kv'

let dbPromise: Promise<IDBDatabase> | null = null

function openDb(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise
  dbPromise = new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB indisponible'))
      return
    }
    const req = indexedDB.open(DB_NAME, 1)
    req.onupgradeneeded = () => {
      const db = req.result
      if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE)
    }
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })
  dbPromise.catch(() => { dbPromise = null })
  return dbPromise
}

export async function idbGet<T = any>(key: string): Promise<T | undefined> {
  try {
    const db = await openDb()
    return await new Promise<T | undefined>((resolve, reject) => {
      const tx = db.transaction(STORE, 'readonly')
      const req = tx.objectStore(STORE).get(key)
      req.onsuccess = () => resolve(req.result as T | undefined)
      req.onerror = () => reject(req.error)
    })
  } catch (e) {
    console.warn('[offline] lecture locale impossible', key, e)
    return undefined
  }
}

export async function idbSet(key: string, value: any): Promise<boolean> {
  // Mode hors ligne non activé sur cet appareil : rien n'y est gardé. Les files
  // d'attente restent modifiables (retirer ce qui est déjà envoyé au serveur).
  if (!isOfflineModeOn() && !QUEUE_KEYS.has(key)) return false
  try {
    const db = await openDb()
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE, 'readwrite')
      tx.objectStore(STORE).put(value, key)
      tx.oncomplete = () => resolve()
      tx.onerror = () => reject(tx.error)
      tx.onabort = () => reject(tx.error)
    })
    return true
  } catch (e) {
    console.warn('[offline] écriture locale impossible', key, e)
    return false
  }
}

// Ferme la base (avant de l'effacer)
export async function idbClose() {
  try { if (dbPromise) (await dbPromise).close() } catch {}
  dbPromise = null
}

export async function idbDelete(key: string): Promise<void> {
  try {
    const db = await openDb()
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE, 'readwrite')
      tx.objectStore(STORE).delete(key)
      tx.oncomplete = () => resolve()
      tx.onerror = () => reject(tx.error)
    })
  } catch {}
}
