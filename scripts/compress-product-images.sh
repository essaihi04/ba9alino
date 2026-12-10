#!/usr/bin/env bash
# Réduit les photos de produits existantes (max 1000 px, JPEG qualité 80).
# Les noms de fichiers ne changent pas : les liens des produits restent valides.
# 1) Copie complète des originaux dans backup_product-images_<date>
# 2) Réduction (un fichier n'est remplacé que si la version réduite est plus petite)
#
# Retour arrière :
#   rm -rf /opt/ba9alino/storage/product-images && cp -a /opt/ba9alino/storage/backup_product-images_<date> /opt/ba9alino/storage/product-images
set -euo pipefail

SRC=/opt/ba9alino/storage/product-images
BACKUP=/opt/ba9alino/storage/backup_product-images_$(date +%Y%m%d)
TOOL=/root/imgtool

echo "== Taille avant : $(du -sh "$SRC" | cut -f1)"

if [ ! -d "$BACKUP" ]; then
  cp -a "$SRC" "$BACKUP"
  echo "== Sauvegarde : $BACKUP ($(find "$BACKUP" -type f | wc -l) fichiers)"
else
  echo "== Sauvegarde déjà présente : $BACKUP"
fi

mkdir -p "$TOOL"
cd "$TOOL"
[ -f package.json ] || npm init -y >/dev/null
[ -d node_modules/sharp ] || npm i sharp@0.33 --silent >/dev/null 2>&1

cat > "$TOOL/compress.js" <<'EOF'
const fs = require('fs')
const path = require('path')
const sharp = require('sharp')
const dir = process.argv[2]
const files = []
const walk = (d) => { for (const f of fs.readdirSync(d)) { const p = path.join(d, f); fs.statSync(p).isDirectory() ? walk(p) : files.push(p) } }
walk(dir)
;(async () => {
  let done = 0, skipped = 0, failed = 0, before = 0, after = 0
  for (const file of files) {
    const ext = path.extname(file).toLowerCase()
    if (!['.jpg', '.jpeg', '.png'].includes(ext)) { skipped++; continue }
    const size = fs.statSync(file).size
    try {
      let img = sharp(file).rotate().resize({ width: 1000, height: 1000, fit: 'inside', withoutEnlargement: true })
      img = ext === '.png' ? img.png({ compressionLevel: 9, palette: true }) : img.jpeg({ quality: 80, mozjpeg: true })
      const buf = await img.toBuffer()
      before += size
      if (buf.length < size) { fs.writeFileSync(file, buf); after += buf.length; done++ } else { after += size; skipped++ }
    } catch (e) { failed++; console.log('ECHEC', file, e.message) }
  }
  console.log(`== Réduites: ${done}  inchangées: ${skipped}  échecs: ${failed}`)
  console.log(`== ${(before / 1048576).toFixed(0)} Mo -> ${(after / 1048576).toFixed(0)} Mo`)
})()
EOF

node "$TOOL/compress.js" "$SRC"
chown -R --reference="$BACKUP" "$SRC"
echo "== Taille après : $(du -sh "$SRC" | cut -f1)"
