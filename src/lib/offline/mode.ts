// Mode hors ligne : choisi APPAREIL PAR APPAREIL (navigateur par navigateur).
// Seul l'appareil qui l'accepte garde une copie des données de la boutique ;
// les autres PC/téléphones ne gardent rien.
//   'on'  : copie locale, lectures et modifications hors ligne, ventes en attente
//   'off' : rien n'est gardé sur l'appareil
//   null  : pas encore choisi (rien n'est gardé ; la question est posée)

const KEY = 'ba9alino_offline_mode'
export const OFFLINE_MODE_EVENT = 'ba9alino-offline-mode-changed'

export type OfflineMode = 'on' | 'off' | null

export function getOfflineMode(): OfflineMode {
  try {
    const v = localStorage.getItem(KEY)
    return v === 'on' || v === 'off' ? v : null
  } catch {
    return null
  }
}

export const isOfflineModeOn = () => getOfflineMode() === 'on'

export function setOfflineModeFlag(v: 'on' | 'off') {
  try { localStorage.setItem(KEY, v) } catch {}
  try { window.dispatchEvent(new CustomEvent(OFFLINE_MODE_EVENT, { detail: v })) } catch {}
}
