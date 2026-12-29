#!/usr/bin/env bash
# Installe (ou met à jour) le mail quotidien des erreurs, à 18 h 15 heure du Maroc. À lancer en root, rejouable.
#   bash installer.sh            installe, puis affiche le mail d'aujourd'hui sans l'envoyer
#   bash installer.sh arreter    retire le mail quotidien (les réglages restent)
# Ne touche ni au site, ni à sa base, ni à nginx.
set -euo pipefail
ICI="$(cd "$(dirname "$0")" && pwd)"
[ "$(id -u)" = 0 ] || { echo "À lancer en root."; exit 1; }
lire() { sed -n "s/^$1 *= *//p" "$ICI/projet.ini" | head -1; }
CLE="$(lire cle)"; REGLAGES="$(lire reglages)"
[[ "$CLE" =~ ^[a-z0-9]+$ && "$REGLAGES" == /etc/*.json ]] || { echo "projet.ini incomplet."; exit 1; }
UNITE="rapport-erreurs-$CLE"; DEST="/usr/local/lib/$UNITE"

if [ "${1:-}" = arreter ]; then
  systemctl disable --now "$UNITE.timer" || true
  rm -f "/etc/systemd/system/$UNITE.timer" "/etc/systemd/system/$UNITE.service"
  systemctl daemon-reload
  echo "Mail quotidien retiré."; exit 0
fi

command -v python3 >/dev/null || { echo "python3 absent."; exit 1; }
install -d -m 755 "$DEST"
install -m 644 "$ICI/rapport_erreurs.py" "$ICI/projet.ini" "$DEST/"
if [ ! -e "$REGLAGES" ]; then
  mkdir -p "$(dirname "$REGLAGES")"
  install -m 600 "$ICI/alertes.json.exemple" "$REGLAGES"
fi

cat > "/etc/systemd/system/$UNITE.service" <<FIN
[Unit]
Description=Mail quotidien des erreurs ($CLE)
Wants=network-online.target
After=network-online.target

[Service]
Type=oneshot
ExecStart=/usr/bin/env python3 -I $DEST/rapport_erreurs.py --projet $DEST/projet.ini
StateDirectory=rapport-erreurs
TimeoutStartSec=600
Nice=10
MemoryMax=500M
# Lit les journaux, n'écrit que la date du dernier envoi
NoNewPrivileges=true
ProtectSystem=strict
ProtectHome=read-only
PrivateTmp=true
CapabilityBoundingSet=CAP_DAC_READ_SEARCH
FIN
cat > "/etc/systemd/system/$UNITE.timer" <<FIN
[Unit]
Description=Mail quotidien des erreurs ($CLE), avant le résumé de 18 h 41

[Timer]
OnCalendar=*-*-* 18:15:00 Africa/Casablanca
Persistent=true

[Install]
WantedBy=timers.target
FIN
systemctl daemon-reload
systemctl enable --now "$UNITE.timer"

echo; echo "── Aperçu (rien n'est envoyé) ──"
python3 -I "$DEST/rapport_erreurs.py" --apercu --projet "$DEST/projet.ini"
if grep -q '"smtp_mot_de_passe": *""' "$REGLAGES"; then
  echo "À faire : remplir l'adresse et le mot de passe d'application dans $REGLAGES"
else
  echo "Installé. Envoyer un premier mail tout de suite : systemctl start $UNITE"
fi
