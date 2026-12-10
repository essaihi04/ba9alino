import { useEffect, useLayoutEffect, useRef, useState, type DependencyList, type Dispatch, type EffectCallback, type RefObject, type SetStateAction } from 'react'
import { useLocation } from 'react-router-dom'

// Mémoire des pages (recherche, filtres, page courante, défilement).
//
// Avant : chaque page repartait de zéro dès qu'on ouvrait un bon / une fiche et
// qu'on revenait (filtres, recherche et position perdus). Les valeurs sont
// gardées dans sessionStorage : elles survivent à la navigation dans l'onglet
// et sont oubliées à sa fermeture.

const PREFIX = 'ps:'

const storageKeyFor = (pathname: string, key: string) => `${PREFIX}${pathname}:${key}`

function readStored<T>(storageKey: string): { found: boolean; value?: T } {
  try {
    const raw = sessionStorage.getItem(storageKey)
    if (raw === null) return { found: false }
    return { found: true, value: JSON.parse(raw) as T }
  } catch {
    return { found: false }
  }
}

/**
 * Comme useState, mais la valeur est mémorisée pour la page courante (chemin
 * de l'URL) et restaurée quand on y revient.
 */
export function usePageState<T>(key: string, initial: T | (() => T)): [T, Dispatch<SetStateAction<T>>] {
  const { pathname } = useLocation()
  const storageKey = storageKeyFor(pathname, key)
  const [value, setValue] = useState<T>(() => {
    const stored = readStored<T>(storageKey)
    if (stored.found) return stored.value as T
    return typeof initial === 'function' ? (initial as () => T)() : initial
  })

  useEffect(() => {
    try {
      sessionStorage.setItem(storageKey, JSON.stringify(value === undefined ? null : value))
    } catch {
      // stockage plein / indisponible : on garde simplement l'état en mémoire
    }
  }, [storageKey, value])

  return [value, setValue]
}

/** Lit une valeur mémorisée d'une page sans hook (ex. id de fiche à rouvrir). */
export function readPageValue<T>(pathname: string, key: string): T | undefined {
  const stored = readStored<T>(storageKeyFor(pathname, key))
  return stored.found ? stored.value : undefined
}

/** Oublie tout ce qui a été mémorisé (à la déconnexion). */
export function clearPageStates() {
  try {
    const keys: string[] = []
    for (let i = 0; i < sessionStorage.length; i++) {
      const k = sessionStorage.key(i)
      if (k && (k.startsWith(PREFIX) || k.startsWith('scroll:'))) keys.push(k)
    }
    keys.forEach((k) => sessionStorage.removeItem(k))
  } catch {
    // ignore
  }
}

/**
 * useEffect qui ne s'exécute PAS au premier rendu. Sert aux effets « revenir
 * à la page 1 quand un filtre change » : au retour sur la page, ils
 * écraseraient la page restaurée.
 */
export function useUpdateEffect(effect: EffectCallback, deps: DependencyList) {
  const mounted = useRef(false)
  useEffect(() => {
    if (!mounted.current) {
      mounted.current = true
      return
    }
    return effect()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps)
}

/**
 * Mémorise la position de défilement d'un conteneur (ou de la fenêtre) pour la
 * page courante et la restaure au retour. Les données arrivant après coup, la
 * restauration réessaie pendant quelques secondes jusqu'à ce que le contenu
 * soit assez haut, et s'arrête dès que l'utilisateur fait défiler lui-même.
 */
export function useScrollMemory(ref?: RefObject<HTMLElement | null>, enabled = true) {
  const { pathname } = useLocation()

  useLayoutEffect(() => {
    if (!enabled) return
    const key = `scroll:${ref ? "el" : "win"}:${pathname}`
    const el = ref ? ref.current : null
    if (ref && !el) return

    const getTop = () => (el ? el.scrollTop : window.scrollY)
    const getMax = () => (el ? el.scrollHeight - el.clientHeight : document.documentElement.scrollHeight - window.innerHeight)
    const setTop = (y: number) => { if (el) el.scrollTop = y; else window.scrollTo(0, y) }

    let target = 0
    try { target = Number(sessionStorage.getItem(key) || 0) } catch { target = 0 }

    let restoring = target > 0
    let userMoved = false
    const stopRestore = () => { userMoved = true; restoring = false }

    let timer: number | undefined
    if (restoring) {
      const started = Date.now()
      const tick = () => {
        if (!restoring || userMoved) return
        if (getMax() >= target - 2) {
          setTop(target)
          restoring = false
          return
        }
        setTop(Math.min(target, Math.max(0, getMax())))
        if (Date.now() - started < 4000) timer = window.setTimeout(tick, 100)
        else restoring = false
      }
      tick()
    } else {
      // Page sans position mémorisée : on part du haut (le conteneur peut être
      // réutilisé d'une page à l'autre et garder l'ancienne position).
      setTop(0)
    }

    // Enregistré à chaque défilement (pas au démontage : à ce moment le contenu
    // de la page suivante peut déjà avoir raccourci le conteneur).
    const onScroll = () => {
      if (restoring) return
      try { sessionStorage.setItem(key, String(Math.round(getTop()))) } catch { /* ignore */ }
    }

    const scroller: HTMLElement | Window = el || window
    scroller.addEventListener('scroll', onScroll, { passive: true })
    scroller.addEventListener('wheel', stopRestore, { passive: true })
    scroller.addEventListener('touchmove', stopRestore, { passive: true })
    window.addEventListener('keydown', stopRestore)

    return () => {
      window.clearTimeout(timer)
      restoring = false
      scroller.removeEventListener('scroll', onScroll)
      scroller.removeEventListener('wheel', stopRestore)
      scroller.removeEventListener('touchmove', stopRestore)
      window.removeEventListener('keydown', stopRestore)
    }
  }, [pathname, enabled, ref])
}
