// Coffre : copies de la base gardées dans un dossier Windows de ce PC.
// Rien n'est téléchargé tout seul : seulement quand on clique sur le bouton.
const { app, BrowserWindow, ipcMain, net, safeStorage, shell } = require('electron')
const path = require('path')
const fs = require('fs')
const crypto = require('crypto')

const BASE_URL = (!app.isPackaged && process.env.BA9ALINO_COFFRE_URL) || 'https://ba9alino.ma/coffre'
const FILE_RE = /^ba9alino_\d{8}\.dump$/
const KEY_RE = /^([A-Z2-7]{4}-){5}[A-Z2-7]{4}$/
const MAX_SIZE = 2 * 1024 * 1024 * 1024

let win = null
let downloading = false

const folder = () => path.join(app.getPath('documents'), 'Ba9alino-Coffre')
const keyFile = () => path.join(app.getPath('userData'), 'coffre_key.bin')

function fail(code) {
  const e = new Error(code)
  e.code = code
  return e
}

// Installateur préparé pour un PC précis : la clé est déjà dedans
// (jamais dans le code ni dans les versions publiées sur GitHub)
function bundledKey() {
  try {
    const dir = (!app.isPackaged && process.env.BA9ALINO_COFFRE_RES) || process.resourcesPath
    const key = fs.readFileSync(path.join(dir, 'coffre.key'), 'utf8').trim()
    return KEY_RE.test(key) ? key : null
  } catch {
    return null
  }
}

// La clé est chiffrée par Windows pour l'utilisateur en cours
function readKey() {
  const bundled = bundledKey()
  if (bundled) {
    // gardée aussi dans le profil : une mise à jour remplace les fichiers installés
    try { if (storedKey() !== bundled) saveKey(bundled) } catch {}
    return bundled
  }
  return storedKey()
}

function storedKey() {
  try {
    return safeStorage.decryptString(fs.readFileSync(keyFile()))
  } catch {
    return null
  }
}

function saveKey(key) {
  if (!safeStorage.isEncryptionAvailable()) throw fail('NO_ENCRYPTION')
  fs.writeFileSync(keyFile(), safeStorage.encryptString(key))
}

function request(name, key, onResponse) {
  return new Promise((resolve, reject) => {
    const req = net.request({ url: `${BASE_URL}/${name}`, redirect: 'error', useSessionCookies: false })
    let timer = null
    const arm = () => {
      clearTimeout(timer)
      timer = setTimeout(() => { reject(fail('NETWORK')); req.abort() }, 30000)
    }
    const done = (fn) => (v) => { clearTimeout(timer); fn(v) }
    arm()
    req.setHeader('X-Coffre-Key', key)
    req.setHeader('Cache-Control', 'no-cache')
    req.on('error', done(() => reject(fail('NETWORK'))))
    req.on('response', (res) => {
      if (res.statusCode !== 200) {
        done(reject)(fail(res.statusCode === 403 ? 'BAD_KEY' : 'SERVER'))
        req.abort()
        return
      }
      res.on('data', arm)
      res.on('error', done(() => reject(fail('NETWORK'))))
      res.on('aborted', done(() => reject(fail('NETWORK'))))
      onResponse(res, done(resolve), done(reject), req)
    })
    req.end()
  })
}

async function fetchLatest(key) {
  const text = await request('latest.json', key, (res, resolve) => {
    const chunks = []
    res.on('data', (c) => chunks.push(c))
    res.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
  })
  let info
  try { info = JSON.parse(text) } catch { throw fail('SERVER') }
  if (!FILE_RE.test(info?.file) || !/^[0-9a-f]{64}$/.test(info?.sha256) || !(info.size > 0 && info.size < MAX_SIZE)) throw fail('SERVER')
  return info
}

function sha256File(p) {
  return new Promise((resolve, reject) => {
    const h = crypto.createHash('sha256')
    fs.createReadStream(p).on('data', (d) => h.update(d)).on('error', reject).on('end', () => resolve(h.digest('hex')))
  })
}

function listCopies() {
  try {
    return fs.readdirSync(folder())
      .filter((f) => FILE_RE.test(f))
      .sort()
      .reverse()
      .map((f) => ({ file: f, size: fs.statSync(path.join(folder(), f)).size }))
  } catch {
    return []
  }
}

async function downloadLatest(key, onProgress) {
  const info = await fetchLatest(key)
  fs.mkdirSync(folder(), { recursive: true })
  const target = path.join(folder(), info.file)
  if (fs.existsSync(target) && (await sha256File(target)) === info.sha256) return { file: info.file, already: true }

  const part = `${target}.part`
  const fd = fs.openSync(part, 'w')
  let open = true
  const close = () => { if (open) { open = false; fs.closeSync(fd) } }
  try {
    const hash = crypto.createHash('sha256')
    let got = 0
    await request(info.file, key, (res, resolve, reject, req) => {
      res.on('data', (chunk) => {
        if (!open) return
        try {
          fs.writeSync(fd, chunk)
        } catch (e) {
          reject(fail(e.code === 'ENOSPC' ? 'DISK_FULL' : 'WRITE'))
          req.abort()
          return
        }
        hash.update(chunk)
        got += chunk.length
        onProgress(Math.min(100, (got / info.size) * 100))
      })
      res.on('end', () => resolve())
    })
    close()
    // Une copie incomplète ou abîmée n'entre jamais dans le dossier
    if (got !== info.size || hash.digest('hex') !== info.sha256) throw fail('CORRUPT')
    fs.renameSync(part, target)
    return { file: info.file, already: false }
  } finally {
    close()
    fs.rmSync(part, { force: true })
  }
}

const state = () => ({ folder: folder(), copies: listCopies(), hasKey: !!readKey(), bundled: !!bundledKey() })

async function guarded(fn) {
  try {
    return { ok: true, ...(await fn()) }
  } catch (e) {
    const code = { ENOSPC: 'DISK_FULL', EACCES: 'WRITE', EPERM: 'WRITE', EBUSY: 'WRITE' }[e?.code] || e?.code || 'UNKNOWN'
    return { ok: false, error: code }
  }
}

function openWindow(parent) {
  if (win) { win.focus(); return }
  win = new BrowserWindow({
    parent: parent || undefined,
    width: 560,
    height: 600,
    autoHideMenuBar: true,
    backgroundColor: '#0b1220',
    webPreferences: {
      preload: path.join(__dirname, 'coffre-preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  })
  win.setMenuBarVisibility(false)
  win.on('closed', () => { win = null })
  win.loadFile(path.join(__dirname, 'renderer', 'coffre.html'))
  return win
}

function setupCoffre(getParent) {
  ipcMain.handle('coffre:open', () => { openWindow(getParent()) })
  // Installateur des clients (sans clé) : le bouton n'est pas affiché
  ipcMain.handle('coffre:available', () => !!readKey())
  ipcMain.handle('coffre:state', () => state())
  ipcMain.handle('coffre:openFolder', () => guarded(async () => {
    fs.mkdirSync(folder(), { recursive: true })
    const err = await shell.openPath(folder())
    if (err) throw fail('OPEN')
    return {}
  }))
  ipcMain.handle('coffre:setKey', (_e, raw) => guarded(async () => {
    const key = String(raw || '').trim().toUpperCase()
    if (!KEY_RE.test(key)) throw fail('BAD_KEY')
    await fetchLatest(key) // clé vérifiée auprès du serveur avant d'être gardée
    saveKey(key)
    return {}
  }))
  ipcMain.handle('coffre:forgetKey', () => guarded(async () => {
    fs.rmSync(keyFile(), { force: true })
    return {}
  }))
  ipcMain.handle('coffre:download', (e) => guarded(async () => {
    if (downloading) throw fail('BUSY')
    const key = readKey()
    if (!key) throw fail('NO_KEY')
    downloading = true
    try {
      return await downloadLatest(key, (pct) => { if (!e.sender.isDestroyed()) e.sender.send('coffre:progress', pct) })
    } finally {
      downloading = false
    }
  }))
}

module.exports = { setupCoffre, openWindow }
