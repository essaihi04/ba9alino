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

export function goBack(navigate: NavigateFunction, fallback: string) {
  if (canGoBackInApp()) {
    navigate(-1)
  } else {
    navigate(fallback, { replace: true })
  }
}
