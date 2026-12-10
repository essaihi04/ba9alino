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
    return () => {
      const i = backStack.indexOf(entry)
      if (i >= 0) backStack.splice(i, 1)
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

export function goBack(navigate: NavigateFunction, fallback: string) {
  // D'abord revenir à l'état précédent de la page (fermer ce qui est ouvert)
  if (closeTopLayer()) return
  if (canGoBackInApp()) {
    navigate(-1)
  } else {
    navigate(fallback, { replace: true })
  }
}

// Bouton « précédent » de la souris (PC) : même règle que « العودة ».
if (typeof window !== 'undefined') {
  window.addEventListener('mouseup', (e) => {
    if (e.button === 3 && closeTopLayer()) {
      e.preventDefault()
      e.stopPropagation()
    }
  }, true)
}
