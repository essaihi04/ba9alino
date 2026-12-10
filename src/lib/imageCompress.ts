// Réduit une photo avant l'envoi : les photos de téléphone font 3 à 5 Mo et
// ralentissaient fortement les listes de produits. On redimensionne au plus
// `maxDim` px (côté le plus long) et on ré-encode en JPEG. En cas d'échec
// (format non lu par le navigateur…), le fichier d'origine est renvoyé.
export async function compressImage(file: File, maxDim = 1000, quality = 0.8): Promise<File> {
  try {
    if (!file.type.startsWith('image/') || file.type === 'image/svg+xml' || file.type === 'image/gif') return file
    const url = URL.createObjectURL(file)
    let img: HTMLImageElement
    try {
      img = await new Promise<HTMLImageElement>((resolve, reject) => {
        const el = new Image()
        el.onload = () => resolve(el)
        el.onerror = reject
        el.src = url
      })
    } finally {
      URL.revokeObjectURL(url)
    }
    const scale = Math.min(1, maxDim / Math.max(img.naturalWidth, img.naturalHeight))
    const w = Math.max(1, Math.round(img.naturalWidth * scale))
    const h = Math.max(1, Math.round(img.naturalHeight * scale))
    const canvas = document.createElement('canvas')
    canvas.width = w
    canvas.height = h
    const ctx = canvas.getContext('2d')
    if (!ctx) return file
    ctx.fillStyle = '#fff' // fond blanc pour les PNG transparents
    ctx.fillRect(0, 0, w, h)
    ctx.drawImage(img, 0, 0, w, h)
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', quality))
    if (!blob || blob.size >= file.size) return file
    const name = file.name.replace(/\.[^.]+$/, '') + '.jpg'
    return new File([blob], name, { type: 'image/jpeg' })
  } catch {
    return file
  }
}
