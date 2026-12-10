import { useEffect, useRef } from 'react'
import type { NavigateFunction } from 'react-router-dom'

// Navigation « retour » cohérente dans toute l'app.
//
// React Router v6 (BrowserRouter) enregistre la position de chaque entrée
// d'historique dans `window.history.state.idx` (0 = première page de la
// session). S'il existe une page précédente DANS l'app, on y revient ; sinon
// (app ouverte directement sur cette page, ou après un rechargement à froid)
// on va vers une destination de repli logique au lieu de quitter l'app.
export function canGoBackInApp(): boolean {
  try {
    const idx = (window.history.state as any)?.idx
    return typeof idx === 'number' && idx > 0
  } catch {
    return false
  }
}

// ---- Retour = état précédent ---------------------------------------------
// Une fiche, un bon ou un filtre ouvert DANS une page n'est pas une page de
// l'historique : avant, « العودة » quittait directement la page (souvent vers
// l'accueil). Chaque élément ouvert s'enregistre ici ; « retour » ferme d'abord
// le plus récent (ou le plus prioritaire), et ne change de page que s'il n'y a
// plus rien d'ouvert.

interface BackEntry {
  id: number
  priority: number
  fn: { current: () => void }
}

let nextId = 1
const backStack: BackEntry[] = []

/** Ferme l'élément ouvert le plus haut. Renvoie true si quelque chose a été fermé. */
export function runBackHandler(): boolean {
  if (backStack.length === 0) return false
  let top = backStack[0]
  for (const entry of backStack) {
    if (entry.priority > top.priority || (entry.priority === top.priority && entry.id > top.id)) top = entry
  }
  top.fn.current()
  return true
}

/**
 * Tant que `active` est vrai, « retour » appelle `onBack` (fermer la fiche,
 * le panneau, le filtre…) au lieu de quitter la page. `priority` : les
 * éléments affichés au-dessus des autres (panneau sur une fiche) passent avant.
 */
export function useBackHandler(active: boolean, onBack: () => void, priority = 0) {
  const fnRef = useRef(onBack)
  fnRef.current = onBack
  useEffect(() => {
    if (!active) return
    const entry: BackEntry = { id: nextId++, priority, fn: fnRef }
    backStack.push(entry)
    scheduleGuardSync()
    return () => {
      const i = backStack.indexOf(entry)
      if (i >= 0) backStack.splice(i, 1)
      scheduleGuardSync()
    }
  }, [active, priority])
}

/**
 * Filet de sécurité pour les fenêtres non enregistrées : si une fenêtre (fond
 * sombre plein écran) est ouverte, on simule un clic sur son fond — la plupart
 * se ferment ainsi — et on NE quitte PAS la page (sinon une saisie en cours
 * serait perdue). Renvoie true si une fenêtre était ouverte.
 */
function closeTopOverlay(): boolean {
  try {
    const overlays = Array.from(document.querySelectorAll<HTMLElement>('.fixed.inset-0[class*="bg-black"]'))
      .filter((el) => el.getClientRects().length > 0)
    if (overlays.length === 0) return false
    overlays[overlays.length - 1].dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
    return true
  } catch {
    return false
  }
}

/** Ferme ce qui est ouvert dans la page (enregistré, sinon fenêtre). */
export function closeTopLayer(): boolean {
  return runBackHandler() || closeTopOverlay()
}

// ---- Bouton retour du téléphone / du navigateur ----------------------------
// Le retour Android (bouton ou geste) et la flèche du navigateur reculent dans
// l'historique : ils quittaient la page même avec une fiche ou une fenêtre
// ouverte. Tant que quelque chose est ouvert, on ajoute une entrée « garde »
// (même adresse) à l'historique : le retour la consomme, et on ferme alors la
// fenêtre au lieu de changer de page. Quand tout est fermé autrement (croix),
// la garde est retirée pour ne pas laisser un « retour » sans effet.

const GUARD = '__layerGuard'
let guardActive = false
let ignorePops = 0
let syncQueued = false

const onGuardEntry = () => {
  try { return !!(window.history.state && (window.history.state as any)[GUARD]) } catch { return false }
}

const overlayOpen = () => {
  try {
    return Array.from(document.querySelectorAll<HTMLElement>('.fixed.inset-0[class*="bg-black"]'))
      .some((el) => el.getClientRects().length > 0)
  } catch {
    return false
  }
}

const hasOpenLayer = () => backStack.length > 0 || overlayOpen()

function syncGuard() {
  syncQueued = false
  // Une navigation a eu lieu par-dessus la garde : elle n'est plus en haut
  if (guardActive && !onGuardEntry()) guardActive = false
  const layer = hasOpenLayer()
  if (layer && !guardActive) {
    try {
      window.history.pushState({ ...((window.history.state as any) || {}), [GUARD]: true }, '', window.location.href)
      guardActive = true
    } catch { /* ignore */ }
  } else if (!layer && guardActive) {
    guardActive = false
    if (onGuardEntry()) {
      ignorePops++
      window.history.back()
    }
  }
}

function scheduleGuardSync() {
  if (syncQueued) return
  syncQueued = true
  window.setTimeout(syncGuard, 60)
}

export function goBack(navigate: NavigateFunction, fallback: string) {
  // D'abord revenir à l'état précédent de la page (fermer ce qui est ouvert)
  if (closeTopLayer()) return
  if (canGoBackInApp()) {
    // Une garde encore en haut (tout vient d'être fermé) : la sauter aussi
    if (onGuardEntry()) {
      guardActive = false
      navigate(-2)
    } else {
      navigate(-1)
    }
  } else {
    navigate(fallback, { replace: true })
  }
}

if (typeof window !== 'undefined') {
  // Bouton « précédent » de la souris (PC) : même règle que « العودة ».
  window.addEventListener('mouseup', (e) => {
    if (e.button === 3 && closeTopLayer()) {
      e.preventDefault()
      e.stopPropagation()
    }
  }, true)

  window.addEventListener('popstate', () => {
    if (ignorePops > 0) { ignorePops--; return }
    if (guardActive) {
      // Le retour vient de consommer la garde : on ferme au lieu de partir
      guardActive = false
      closeTopLayer()
      scheduleGuardSync()
      return
    }
    // Arrivée sur une ancienne garde (ex. retour de la caisse avec le bon
    // rouvert) : elle redevient active, ou est retirée s'il n'y a rien d'ouvert
    if (onGuardEntry()) {
      guardActive = true
      scheduleGuardSync()
    }
  })

  // Fenêtres qui s'ouvrent / se ferment : garde ajoutée ou retirée
  const startObserver = () => {
    try {
      new MutationObserver(scheduleGuardSync).observe(document.body, { childList: true, subtree: true })
    } catch { /* ignore */ }
  }
  if (document.body) startObserver()
  else window.addEventListener('DOMContentLoaded', startObserver)
}
