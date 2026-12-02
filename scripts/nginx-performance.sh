#!/usr/bin/env bash
# Compression + mise en cache pour Ba9alino (2026-12-02)
#
# Constat : le fichier de l'application (2,7 Mo) et les réponses de l'API
# (JSON) étaient envoyés NON compressés, et sans mise en cache : tout était
# retéléchargé à chaque ouverture de l'application.
#
# Ce script :
#   1. sauvegarde la config nginx actuelle ;
#   2. active la compression gzip pour JS / CSS / JSON (y compris l'API) ;
#   3. met en cache 1 an les fichiers /assets/ (leur nom change à chaque
#      version, donc jamais de version périmée) et interdit le cache de
#      index.html (pour toujours recevoir la dernière version) ;
#   4. vérifie la config (nginx -t) ; en cas d'erreur, restaure la sauvegarde.
# Aucune donnée n'est touchée.
set -euo pipefail

SITE=/etc/nginx/conf.d/ba9alino.conf
PERF=/etc/nginx/conf.d/ba9alino-gzip.conf
SNIP=/etc/nginx/snippets/ba9alino-assets-cache.conf
BK=/root/backups/nginx_$(date +%Y%m%d_%H%M%S)
mkdir -p "$BK"
cp -a "$SITE" "$BK/"
[ -f "$PERF" ] && cp -a "$PERF" "$BK/" || true

restore() {
  echo "ERREUR : restauration de la config d'origine"
  cp -a "$BK/ba9alino.conf" "$SITE"
  rm -f "$PERF" "$SNIP"
  [ -f "$BK/ba9alino-gzip.conf" ] && cp -a "$BK/ba9alino-gzip.conf" "$PERF" || true
  nginx -t && systemctl reload nginx
  exit 1
}
trap restore ERR

# 2) Compression (contexte http ; « gzip on » est déjà dans nginx.conf)
cat > "$PERF" <<'CONF'
gzip_vary on;
gzip_proxied any;
gzip_comp_level 5;
gzip_min_length 1024;
gzip_types text/plain text/css text/javascript application/javascript application/json application/vnd.pgrst.object+json application/xml image/svg+xml;
CONF

# 3) Cache des fichiers /assets/ (inclus dans chaque bloc server du site)
cat > "$SNIP" <<'CONF'
location /assets/ {
    root /var/www/ba9alino;
    expires 1y;
    add_header Cache-Control "public, max-age=31536000, immutable";
    try_files $uri =404;
}
location = /index.html {
    root /var/www/ba9alino;
    add_header Cache-Control "no-cache";
}
CONF

if ! grep -q "ba9alino-assets-cache.conf" "$SITE"; then
  sed -i 's#^\(\s*\)include /etc/nginx/snippets/ba9alino-api.conf;#&\n\1include /etc/nginx/snippets/ba9alino-assets-cache.conf;#' "$SITE"
fi

nginx -t
systemctl reload nginx
trap - ERR
echo "OK : compression et cache actifs. Sauvegarde : $BK"
