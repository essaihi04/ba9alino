#!/usr/bin/env bash
# Remet orders.payment_status des commandes EXISTANTES à la valeur d'avant la
# correction du 2026-12-02 (fix_invoice_balances.sql, section 1.c), depuis la
# sauvegarde prise juste avant. Ne touche QUE la colonne payment_status, et
# seulement les commandes dont la valeur a changé depuis la sauvegarde.
#
# Usage sur le serveur :
#   bash restore_order_payment_status.sh            -> simulation (ROLLBACK)
#   bash restore_order_payment_status.sh --apply    -> applique (COMMIT)
set -euo pipefail

BACKUP="${BACKUP:-/root/backups/ba9alino_invoices_payments_orders_20261202_104634.sql.gz}"
DB="${DB:-ba9alino}"
END="ROLLBACK"
[ "${1:-}" = "--apply" ] && END="COMMIT"

TMP="$(mktemp /tmp/restore_orders_XXXX.sql)"
trap 'rm -f "$TMP"' EXIT

{
  echo "BEGIN;"
  echo "CREATE TEMP TABLE orders_bak (LIKE public.orders) ON COMMIT DROP;"
  # Bloc COPY des commandes de la sauvegarde, redirigé vers la table temporaire
  zcat "$BACKUP" | sed -n '/^COPY public\.orders (/,/^\\\.$/p' | sed '1s/^COPY public\.orders /COPY orders_bak /'
  cat <<'SQL'
SELECT count(*) AS commandes_dans_sauvegarde FROM orders_bak;
SELECT count(*) AS statuts_a_remettre
FROM orders o JOIN orders_bak b ON b.id = o.id
WHERE o.payment_status IS DISTINCT FROM b.payment_status;
SELECT b.payment_status AS avant, o.payment_status AS maintenant, count(*)
FROM orders o JOIN orders_bak b ON b.id = o.id
WHERE o.payment_status IS DISTINCT FROM b.payment_status
GROUP BY 1, 2 ORDER BY 3 DESC;
UPDATE orders o
SET payment_status = b.payment_status
FROM orders_bak b
WHERE b.id = o.id AND o.payment_status IS DISTINCT FROM b.payment_status;
SELECT payment_status, count(*) FROM orders GROUP BY 1 ORDER BY 2 DESC;
SQL
  echo "$END;"
} > "$TMP"

sudo -u postgres psql -d "$DB" -v ON_ERROR_STOP=1 -P pager=off < "$TMP"
echo "Terminé ($END)."
