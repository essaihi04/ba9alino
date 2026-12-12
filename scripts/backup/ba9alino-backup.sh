#!/bin/bash
# Ba9alino — coffre : sauvegarde de nuit de la base sur le serveur.
# Installé dans /usr/local/bin/ba9alino-backup.sh, lancé chaque nuit par
# /etc/cron.d/ba9alino-backup. Garde 30 nuits + le 1er de chaque mois (12 mois).
# Le PC du magasin télécharge ensuite la dernière copie (coffre local).
set -euo pipefail

DIR=/root/backups/nightly
MONTHLY=/root/backups/monthly
LOG=/var/log/ba9alino-backup.log
DAY=$(TZ=Africa/Casablanca date +%Y%m%d)
mkdir -p "$DIR" "$MONTHLY"
chmod 700 /root/backups "$DIR" "$MONTHLY"

exec >>"$LOG" 2>&1
echo "=== $(date -Is) début sauvegarde $DAY"

TMP="$DIR/.ba9alino_$DAY.dump.part"
OUT="$DIR/ba9alino_$DAY.dump"

# Base complète (données, comptes de connexion, structure), format compressé
sudo -u postgres pg_dump -Fc -Z 9 ba9alino > "$TMP"
# Rôles et droits (nécessaires pour une restauration complète)
sudo -u postgres pg_dumpall --globals-only --no-role-passwords > "$DIR/globals_$DAY.sql"

# Vérification : la copie doit être lisible et contenir les tables principales
LIST=$(pg_restore --list "$TMP")
for t in invoices payments products clients stock_movements; do
  echo "$LIST" | grep -q "TABLE DATA public $t " || { echo "ERREUR: table $t absente de la copie"; rm -f "$TMP"; exit 1; }
done
mv "$TMP" "$OUT"
sha256sum "$OUT" | awk '{print $1}' > "$OUT.sha256"
ln -sfn "$OUT" "$DIR/latest.dump"
ln -sfn "$OUT.sha256" "$DIR/latest.dump.sha256"

# Copie mensuelle (1er du mois)
if [ "$(TZ=Africa/Casablanca date +%d)" = "01" ]; then
  cp "$OUT" "$MONTHLY/"
fi

# Rotation : 30 nuits, 12 mois
find "$DIR" -maxdepth 1 -name 'ba9alino_*.dump*' -mtime +30 -delete
find "$DIR" -maxdepth 1 -name 'globals_*.sql' -mtime +30 -delete
find "$MONTHLY" -maxdepth 1 -name 'ba9alino_*.dump' -mtime +370 -delete

echo "=== $(date -Is) OK $(du -h "$OUT" | cut -f1) $OUT"
