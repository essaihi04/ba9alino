-- Renumérotation des commandes en double (ex. ORD-1769727242249782 partagé
-- par des centaines de commandes commerciales, bug corrigé dans le code le
-- 2026-12-01 : CommercialNewOrderPage générait « dernière commande + 1 »).
--
-- La première commande (la plus ancienne) de chaque numéro garde son numéro ;
-- les suivantes reçoivent ORD-<AAAAMMJJ de la commande>-<8 premiers caractères de l'id>.
-- Les liens commande <-> facture passent par order_id et ne changent pas.
-- On recopie seulement le nouveau numéro dans invoices.order_number.

-- ─────────────────────────────────────────────
-- 1) DIAGNOSTIC (lecture seule) — à lancer d'abord
-- ─────────────────────────────────────────────
SELECT order_number, count(*) AS nb
FROM orders
GROUP BY order_number
HAVING count(*) > 1
ORDER BY nb DESC;

-- Commandes dont la date d'enregistrement est dans le futur (cause probable
-- du numéro bloqué) :
SELECT id, order_number, order_date, created_at
FROM orders
WHERE created_at > now()
ORDER BY created_at DESC;

-- ─────────────────────────────────────────────
-- 2) CORRECTION — dans une transaction
-- ─────────────────────────────────────────────
BEGIN;

WITH ranked AS (
  SELECT id,
         row_number() OVER (
           PARTITION BY order_number
           ORDER BY order_date NULLS LAST, created_at NULLS LAST, id
         ) AS rn
  FROM orders
  WHERE order_number IN (
    SELECT order_number FROM orders GROUP BY order_number HAVING count(*) > 1
  )
)
UPDATE orders o
SET order_number = 'ORD-'
  || to_char(COALESCE(o.order_date, o.created_at, now()) AT TIME ZONE 'Africa/Casablanca', 'YYYYMMDD')
  || '-' || upper(substr(replace(o.id::text, '-', ''), 1, 8))
FROM ranked r
WHERE o.id = r.id
  AND r.rn > 1;

-- Factures rattachées : recopier le numéro de leur commande
UPDATE invoices i
SET order_number = o.order_number
FROM orders o
WHERE i.order_id = o.id
  AND i.order_number IS DISTINCT FROM o.order_number;

-- Vérification : doit renvoyer 0 ligne
SELECT order_number, count(*) FROM orders GROUP BY order_number HAVING count(*) > 1;

COMMIT;
