#!/bin/bash
# Ba9alino — coffre : accès protégé à la DERNIÈRE copie pour l'application de bureau.
# À lancer en root sur le serveur ; peut être relancé (la clé existante est gardée).
#   bash coffre-acces.sh            active l'accès
#   bash coffre-acces.sh nouvelle-cle   remplace la clé (l'ancienne ne marche plus)
#   bash coffre-acces.sh arreter    coupe l'accès
# La copie contient TOUTES les boutiques : la clé est propre au coffre et n'est
# liée à aucun compte. Elle se lit dans /root/coffre-cle.txt.
set -euo pipefail

PUB=/var/lib/ba9alino-coffre
KEYFILE=/root/coffre-cle.txt
MAP=/etc/nginx/conf.d/ba9alino-coffre-map.conf
SNIP=/etc/nginx/snippets/ba9alino-coffre.conf
SITE=/etc/nginx/conf.d/ba9alino.conf
PUBLISH=/usr/local/bin/ba9alino-coffre-publish.sh
CRON=/etc/cron.d/ba9alino-coffre
INC="    include $SNIP;"

if [ "${1:-}" = "arreter" ]; then
  cp -p "$SITE" /root/ba9alino.conf.avant-coffre-arret
  sed -i "\#include $SNIP;#d" "$SITE"
  rm -f "$MAP" "$SNIP" "$CRON" "$PUBLISH"
  rm -rf "$PUB"
  nginx -t && systemctl reload nginx
  echo "Accès au coffre coupé."
  exit 0
fi

# 1) Clé secrète (120 bits, par groupes de 4)
if [ ! -s "$KEYFILE" ] || [ "${1:-}" = "nouvelle-cle" ]; then
  (umask 077; head -c 15 /dev/urandom | base32 | fold -w4 | paste -sd- > "$KEYFILE")
fi
chmod 600 "$KEYFILE"
KEY=$(tr -d '[:space:]' < "$KEYFILE")
[[ "$KEY" =~ ^([A-Z2-7]{4}-){5}[A-Z2-7]{4}$ ]] || { echo "clé invalide"; exit 1; }

# 2) Publication de la dernière copie (seul nginx peut la lire)
cat > "$PUBLISH" <<'P'
#!/bin/bash
set -euo pipefail
PUB=/var/lib/ba9alino-coffre
SRC=$(readlink -f /root/backups/nightly/latest.dump)
NAME=$(basename "$SRC")
install -d -o root -g www-data -m 750 "$PUB"
install -o root -g www-data -m 640 "$SRC" "$PUB/.$NAME.part"
mv "$PUB/.$NAME.part" "$PUB/$NAME"
SHA=$(sha256sum "$PUB/$NAME" | cut -d' ' -f1)
[ "$SHA" = "$(cat "$SRC.sha256")" ]
printf '{"file":"%s","size":%s,"sha256":"%s","created_at":"%s"}\n' \
  "$NAME" "$(stat -c %s "$PUB/$NAME")" "$SHA" "$(date -u -r "$SRC" +%Y-%m-%dT%H:%M:%SZ)" > "$PUB/.latest.part"
chown root:www-data "$PUB/.latest.part"; chmod 640 "$PUB/.latest.part"
mv "$PUB/.latest.part" "$PUB/latest.json"
find "$PUB" -maxdepth 1 -name 'ba9alino_*.dump' ! -name "$NAME" -delete
P
chmod 755 "$PUBLISH"
"$PUBLISH"
echo '45 1 * * * root /usr/local/bin/ba9alino-coffre-publish.sh >>/var/log/ba9alino-backup.log 2>&1' > "$CRON"

# 3) nginx : sans la bonne clé, réponse 403
(umask 077; printf 'map $http_x_coffre_key $ba9alino_coffre_ok {\n    default 0;\n    "%s" 1;\n}\n' "$KEY" > "$MAP")
cat > "$SNIP" <<'N'
location ^~ /coffre/ {
    if ($ba9alino_coffre_ok = 0) { return 403; }
    alias /var/lib/ba9alino-coffre/;
    autoindex off;
    add_header Cache-Control "no-store" always;
}
N
BAK=$(mktemp)
cp -p "$SITE" "$BAK"
if ! grep -qF "include $SNIP;" "$SITE"; then
  cp -p "$SITE" /root/ba9alino.conf.avant-coffre
  # seulement dans le premier bloc server (ba9alino.ma)
  API="include /etc/nginx/snippets/ba9alino-api.conf;"
  sed -i "0,\|$API|s||$API\n$INC|" "$SITE"
fi
if ! grep -qF "include $SNIP;" "$SITE" || ! nginx -t; then
  cp -p "$BAK" "$SITE"
  rm -f "$MAP" "$SNIP" "$CRON" "$PUBLISH" "$BAK"
  rm -rf "$PUB"
  echo "Configuration nginx refusée : retour à l'état précédent"; exit 1
fi
rm -f "$BAK"
systemctl reload nginx
echo "Coffre actif. La clé est dans $KEYFILE"
