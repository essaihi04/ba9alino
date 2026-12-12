// Activer / désactiver le mode hors ligne sur cet appareil.
import { setOfflineModeFlag } from './mode'
import { getPendingWrites } from './writeQueue'
import { getOfflineSales } from './salesQueue'
import { idbClose } from './idb'

export async function enableOfflineMode() {
  setOfflineModeFlag('on')
  const { refreshMirror } = await import('./mirror')
  refreshMirror(true).catch(() => {})
}

// Désactive et EFFACE les données gardées sur l'appareil. Refusé tant que des
// modifications ou des ventes attendent d'être envoyées (elles seraient perdues).
export async function disableOfflineMode(): Promise<{ ok: boolean; pending: number }> {
  const pending = (await getPendingWrites()).length + (await getOfflineSales()).length
  if (pending > 0) return { ok: false, pending }
  setOfflineModeFlag('off')
  await wipeLocalData()
  return { ok: true, pending: 0 }
}

export async function wipeLocalData() {
  try {
    if (typeof caches !== 'undefined') {
      for (const k of await caches.keys()) {
        if (k.startsWith('ba9alino-data') || k.startsWith('ba9alino-images')) await caches.delete(k)
      }
    }
  } catch {}
  await idbClose()
  try {
    await new Promise<void>(resolve => {
      const req = indexedDB.deleteDatabase('ba9alino_offline')
      req.onsuccess = req.onerror = req.onblocked = () => resolve()
    })
  } catch {}
  try {
    for (const k of Object.keys(localStorage)) {
      if (k === 'write_queue_backup' || k === 'pos_offline_sales_backup' || k === 'pos_offline_cash_session') localStorage.removeItem(k)
    }
  } catch {}
}
