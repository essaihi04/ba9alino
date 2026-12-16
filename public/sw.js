/* Ba9alino — service worker : l'application s'ouvre même sans connexion.
 *
 * - Pages de l'application (navigation) : réseau d'abord ; sans réseau (ou
 *   trop lent), la dernière version gardée sur le PC.
 * - Fichiers /assets/* (noms uniques par version) : gardés sur le PC, servis
 *   depuis le PC ; TOUS les fichiers de la version sont copiés en avance pour
 *   que chaque page (caisse comprise) s'ouvre hors ligne.
 * - Les données (/rest, /auth, /storage) ne passent PAS par ici : la caisse
 *   gère elle-même ses données hors ligne.
 */
const SHELL_CACHE = 'ba9alino-shell-v2'
const ASSET_CACHE = 'ba9alino-assets-v2'
// Photos des produits (partagé avec l'application, qui les télécharge d'avance)
const IMAGE_CACHE = 'ba9alino-images-v1'
const NAV_TIMEOUT_MS = 8000

self.addEventListener('install', (event) => {
  self.skipWaiting()
  event.waitUntil(refreshShell().catch(() => {}))
})

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const keep = new Set([SHELL_CACHE, ASSET_CACHE, IMAGE_CACHE])
    // Les données gardées par l'application (ba9alino-data-*) ne sont jamais effacées ici
    for (const k of await caches.keys()) if (!keep.has(k) && !k.startsWith('ba9alino-data')) await caches.delete(k)
    await self.clients.claim()
  })())
})

// Télécharge index.html et copie en avance tous les fichiers de la version
async function refreshShell() {
  const res = await fetch('/index.html', { cache: 'no-store' })
  if (!res.ok) return
  const html = await res.clone().text()
  const shell = await caches.open(SHELL_CACHE)
  await shell.put('/index.html', res)
  await precacheAssets(html)
}

async function precacheAssets(html) {
  const assets = await caches.open(ASSET_CACHE)
  const found = new Set((html.match(/\/assets\/[\w.\-]+\.(?:js|css)/g) || []))
  // Le fichier principal liste toutes les pages (chargées à la demande)
  for (const entry of Array.from(found)) {
    if (!entry.endsWith('.js')) continue
    try {
      let r = await assets.match(entry, { ignoreVary: true })
      if (!r) {
        r = await fetch(entry)
        if (r.ok) await assets.put(entry, r.clone())
      }
      const text = await r.text()
      for (const m of text.match(/assets\/[\w.\-]+\.(?:js|css)/g) || []) found.add('/' + m)
    } catch (e) {}
  }
  for (const url of found) {
    try {
      if (await assets.match(url, { ignoreVary: true })) continue
      const r = await fetch(url)
      if (r.ok) await assets.put(url, r)
    } catch (e) {}
  }
}

function timeout(ms) {
  return new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), ms))
}

self.addEventListener('fetch', (event) => {
  const req = event.request
  if (req.method !== 'GET') return
  const url = new URL(req.url)
  if (url.origin !== self.location.origin) return
  const p = url.pathname
  // Photos (produits, magasin) : depuis l'appareil, sinon serveur puis gardées
  if (p.startsWith('/storage/v1/object/public/')) {
    event.respondWith((async () => {
      const cached = await caches.match(req, { ignoreVary: true, ignoreSearch: false })
      if (cached) return cached
      try {
        const res = await fetch(req)
        // Gardées seulement si le mode hors ligne est activé sur cet appareil
        // (l'application crée alors ce cache ; il est effacé à la désactivation)
        if (res.ok && await caches.has(IMAGE_CACHE)) {
          const images = await caches.open(IMAGE_CACHE)
          images.put(req, res.clone()).catch(() => {})
        }
        return res
      } catch (e) {
        return new Response('', { status: 504 })
      }
    })())
    return
  }
  if (p.startsWith('/rest/') || p.startsWith('/auth/') || p.startsWith('/storage/') || p.startsWith('/telecharger/') || p.startsWith('/coffre/') || p === '/sw.js') return

  // Pages de l'application (la page d'accueil « / » est la vitrine : pas gérée)
  if (req.mode === 'navigate') {
    if (p === '/') return
    event.respondWith((async () => {
      try {
        const res = await Promise.race([fetch(req), timeout(NAV_TIMEOUT_MS)])
        if (res && res.ok && (res.headers.get('content-type') || '').includes('text/html')) {
          const copy = res.clone()
          event.waitUntil((async () => {
            const html = await copy.clone().text()
            const shell = await caches.open(SHELL_CACHE)
            await shell.put('/index.html', copy)
            await precacheAssets(html)
          })().catch(() => {}))
        }
        return res
      } catch (e) {
        const cached = await caches.match('/index.html', { ignoreVary: true })
        if (cached) return cached
        throw e
      }
    })())
    return
  }

  // Fichiers versionnés : depuis le PC, sinon réseau (puis gardés)
  if (p.startsWith('/assets/')) {
    event.respondWith((async () => {
      const cached = await caches.match(req, { ignoreVary: true })
      if (cached) return cached
      const res = await fetch(req)
      if (res.ok) {
        const assets = await caches.open(ASSET_CACHE)
        assets.put(req, res.clone()).catch(() => {})
      }
      return res
    })())
    return
  }

  // Autres fichiers (logo, icônes) : réseau, sinon copie locale
  event.respondWith((async () => {
    try {
      const res = await fetch(req)
      if (res.ok) {
        const shell = await caches.open(SHELL_CACHE)
        shell.put(req, res.clone()).catch(() => {})
      }
      return res
    } catch (e) {
      const cached = await caches.match(req, { ignoreVary: true })
      if (cached) return cached
      throw e
    }
  })())
})
