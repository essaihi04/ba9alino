/**
 * API de stockage des photos, compatible @supabase/storage-js.
 * Service : ba9alino-storage (/opt/ba9alino/storage-api/server.js).
 *
 * - Lecture publique des images (les listes affichent leur adresse directe).
 * - Envoi : compte connecté uniquement. La clé publique du site (sans « sub »)
 *   est dans le code de la page : elle ne suffit pas.
 * - Une photo existante n'est jamais remplacée, et rien n'est supprimé par
 *   l'API : l'application n'en a pas besoin (noms toujours nouveaux).
 *
 * JWT_SECRET : le même que ba9alino-auth. Sans lui, les images restent
 * visibles mais tout envoi est refusé.
 */
const express = require('express')
const fs = require('fs')
const path = require('path')
const crypto = require('crypto')
const Busboy = require('busboy')

const app = express()
const PORT = Number(process.env.PORT) || 3003
const STORAGE_ROOT = path.resolve(process.env.STORAGE_ROOT || '/opt/ba9alino/storage')
const JWT_SECRET = process.env.JWT_SECRET || ''
const MAX_BYTES = 20 * 1024 * 1024
const UPLOAD_BUCKETS = new Set(['product-images', 'magasin', 'logos'])
// Ni SVG ni HTML : servis depuis le domaine du site, ils pourraient exécuter du code
const IMAGE_EXT = new Set(['.jpg', '.jpeg', '.jfif', '.png', '.webp', '.gif', '.avif', '.heic', '.heif', '.bmp'])

app.disable('x-powered-by')
app.use((req, res, next) => {
  res.setHeader('Access-Control-Allow-Origin', '*')
  res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type, x-upsert, x-client-info, apikey')
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, OPTIONS')
  res.setHeader('X-Content-Type-Options', 'nosniff')
  if (req.method === 'OPTIONS') return res.sendStatus(204)
  next()
})

const fail = (res, status, error, message) => {
  if (!res.headersSent) res.status(status).json({ statusCode: String(status), error, message })
}

/** Jeton d'un compte connecté (HS256, signé par ba9alino-auth), sinon null. */
function readUser(req) {
  if (!JWT_SECRET) return null
  const parts = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '').split('.')
  if (parts.length !== 3) return null
  try {
    const header = JSON.parse(Buffer.from(parts[0], 'base64url').toString())
    if (header.alg !== 'HS256') return null
    const expected = crypto.createHmac('sha256', JWT_SECRET).update(`${parts[0]}.${parts[1]}`).digest()
    const given = Buffer.from(parts[2], 'base64url')
    if (given.length !== expected.length || !crypto.timingSafeEqual(given, expected)) return null
    const claims = JSON.parse(Buffer.from(parts[1], 'base64url').toString())
    if (!(Number(claims.exp) > Date.now() / 1000)) return null
    // Clé publique : pas de « sub ». Jeton de renouvellement : type « refresh ».
    if (!claims.sub || claims.type === 'refresh' || claims.aud !== 'authenticated') return null
    return claims
  } catch {
    return null
  }
}

/** Chemin réel du fichier, ou null s'il sort du dossier du bucket. */
function safePath(bucket, objectPath) {
  if (!/^[A-Za-z0-9_-]+$/.test(bucket || '')) return null
  if (!objectPath || /[\0\\]/.test(objectPath)) return null
  if (objectPath.split('/').some(s => s === '' || s === '.' || s === '..')) return null
  const base = path.join(STORAGE_ROOT, bucket)
  const file = path.resolve(base, objectPath)
  return file.startsWith(base + path.sep) ? file : null
}

// ── Lecture d'une image
const serve = (req, res) => {
  const file = safePath(req.params.bucket, req.params.objectPath)
  if (!file) return fail(res, 404, 'not_found', 'Not found')
  res.sendFile(path.relative(STORAGE_ROOT, file), { root: STORAGE_ROOT, dotfiles: 'deny' }, err => { if (err) fail(res, 404, 'not_found', 'Not found') })
}
app.get('/object/public/:bucket/:objectPath(.*)', serve)
app.get('/object/authenticated/:bucket/:objectPath(.*)', serve)

// ── Tout le reste demande un compte connecté
app.use((req, res, next) => {
  const user = readUser(req)
  if (!user) {
    console.warn(`[REFUS] ${req.method} sans compte connecté`)
    return fail(res, 401, 'unauthorized', 'Connexion requise')
  }
  req.user = user
  next()
})

// ── Envoi d'une photo
const upload = (req, res) => {
  const { bucket, objectPath } = req.params
  const dest = safePath(bucket, objectPath)
  if (!dest || !UPLOAD_BUCKETS.has(bucket)) return fail(res, 400, 'invalid_path', 'Chemin refusé')
  if (!IMAGE_EXT.has(path.extname(dest).toLowerCase())) return fail(res, 415, 'invalid_type', 'Images uniquement')
  if (fs.existsSync(dest)) return fail(res, 409, 'Duplicate', 'The resource already exists')

  const dir = path.dirname(dest)
  fs.mkdirSync(dir, { recursive: true })
  // Écrit à part puis mis en place : jamais de photo à moitié reçue
  const tmp = path.join(dir, `.envoi-${crypto.randomUUID()}`)
  let done = false
  const abort = (status, error, message) => {
    if (done) return
    done = true
    fs.rm(tmp, { force: true }, () => {})
    fail(res, status, error, message)
  }
  const finish = () => {
    if (done) return
    try {
      fs.linkSync(tmp, dest) // échoue si le fichier existe déjà
    } catch (e) {
      return e.code === 'EEXIST'
        ? abort(409, 'Duplicate', 'The resource already exists')
        : (console.error('[ENVOI]', e.message), abort(500, 'write_error', 'Écriture impossible'))
    }
    done = true
    fs.rm(tmp, { force: true }, () => {})
    console.log(`[UPLOAD OK] ${bucket}/${objectPath} compte=${req.user.sub} org=${req.user.organization_id || '-'}`)
    const now = new Date().toISOString()
    res.status(200).json({
      Key: `${bucket}/${objectPath}`, Id: crypto.randomUUID(), name: objectPath, bucket_id: bucket,
      owner: '', created_at: now, updated_at: now, last_accessed_at: now,
    })
  }
  const save = (stream, tooBig) => {
    const out = fs.createWriteStream(tmp, { flags: 'wx' })
    out.on('error', e => { console.error('[ENVOI]', e.message); stream.resume(); abort(500, 'write_error', 'Écriture impossible') })
    out.on('close', () => {
      if (done) return void fs.rm(tmp, { force: true }, () => {})
      if (tooBig()) return abort(413, 'too_large', 'Image trop lourde')
      if (!out.bytesWritten) return abort(400, 'empty', 'Image vide')
      finish()
    })
    stream.on('error', () => { out.destroy(); abort(400, 'interrupted', 'Envoi interrompu') })
    stream.pipe(out)
  }
  req.on('aborted', () => abort(400, 'interrupted', 'Envoi interrompu'))

  if (String(req.headers['content-type'] || '').includes('multipart/form-data')) {
    let bb
    try {
      bb = Busboy({ headers: req.headers, limits: { files: 1, fileSize: MAX_BYTES } })
    } catch {
      return abort(400, 'invalid_body', 'Envoi illisible')
    }
    let seen = false
    bb.on('file', (_field, file) => { seen = true; save(file, () => file.truncated) })
    bb.on('error', () => abort(400, 'invalid_body', 'Envoi illisible'))
    bb.on('close', () => { if (!seen) abort(400, 'empty', 'Aucune image') })
    req.pipe(bb)
  } else {
    let size = 0
    req.on('data', c => {
      size += c.length
      if (size > MAX_BYTES) { abort(413, 'too_large', 'Image trop lourde'); req.destroy() }
    })
    save(req, () => size > MAX_BYTES)
  }
}
app.post('/object/:bucket/:objectPath(.*)', upload)
app.put('/object/:bucket/:objectPath(.*)', upload)

// Suppression, liste des fichiers, gestion des buckets : non utilisées, refusées
app.use((req, res) => fail(res, 403, 'forbidden', 'Opération non autorisée'))
app.use((err, _req, res, _next) => fail(res, err.status || 500, 'error', 'Requête refusée'))

if (!JWT_SECRET) console.error('JWT_SECRET absent : tous les envois seront refusés')
app.listen(PORT, '127.0.0.1', () => console.log(`Stockage des photos : port ${PORT}, dossier ${STORAGE_ROOT}`))
