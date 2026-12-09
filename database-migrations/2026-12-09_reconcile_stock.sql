-- ============================================================================
-- Réconciliation du stock (2026-12-09) — choix validés par l'utilisateur
--
-- Produits actifs dont « stock produit » (products.stock) ≠ total des dépôts
-- (warehouse_stock) :
--   * aucune ligne de dépôt (≈198 produits) : la quantité actuelle du produit
--     est placée dans le dépôt « stock 1 » (rien ne change à l'affichage) ;
--   * deux chiffres différents (≈126) : on garde celui des deux le plus proche
--     de (achats reçus − ventes) ; sans aucun achat : le stock produit.
-- Chaque correction passe par apply_stock_movement (journal, type
-- 'adjustment', note 'réconciliation 2026-12-09'), puis products.stock est
-- recalculé = total des dépôts.
--
-- SAUVEGARDE avant modification : backup.stock_reconcile_20261209
-- (products.stock + lignes warehouse_stock d'origine).
--
-- Exécution :
--   sudo -u postgres psql -d ba9alino -v ON_ERROR_STOP=1 -f 2026-12-09_reconcile_stock.sql
-- ============================================================================
BEGIN;

-- Organisation (pour le journal et la sécurité par organisation)
SELECT set_config('app.organization_id', '6db5963e-4412-4b07-bab5-80eb33bd1d7f', true);

CREATE SCHEMA IF NOT EXISTS backup;

CREATE TEMP TABLE reconcile ON COMMIT DROP AS
WITH uid AS (SELECT '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'::text re),
w AS (SELECT product_id, SUM(quantity) q FROM warehouse_stock GROUP BY 1),
pur AS (SELECT (it->>'product_id')::uuid pid,
               SUM(COALESCE((it->>'base_quantity')::numeric, (it->>'quantity')::numeric)) q
          FROM purchases, jsonb_array_elements(items) it, uid
         WHERE status = 'received' AND (it->>'product_id') ~ uid.re GROUP BY 1),
sal AS (SELECT (it->>'product_id')::uuid pid, SUM((it->>'quantity')::numeric) q
          FROM invoices i, jsonb_array_elements(i.items) it, uid
         WHERE i.status NOT IN ('cancelled','canceled','draft') AND (it->>'product_id') ~ uid.re GROUP BY 1)
SELECT p.id product_id, p.name_ar,
       COALESCE(p.stock, 0) stock_produit,
       w.q stock_depots,
       COALESCE(pur.q, 0) achats,
       COALESCE(sal.q, 0) ventes,
       COALESCE(pur.q, 0) - COALESCE(sal.q, 0) theorique,
       CASE
         WHEN w.q IS NULL THEN COALESCE(p.stock, 0)
         WHEN COALESCE(pur.q, 0) = 0 THEN COALESCE(p.stock, 0)
         WHEN abs(w.q - (COALESCE(pur.q,0) - COALESCE(sal.q,0)))
              <= abs(COALESCE(p.stock,0) - (COALESCE(pur.q,0) - COALESCE(sal.q,0))) THEN w.q
         ELSE COALESCE(p.stock, 0)
       END valeur_retenue,
       CASE
         WHEN w.q IS NULL THEN 'pas de dépôt → stock produit placé dans stock 1'
         WHEN COALESCE(pur.q, 0) = 0 THEN 'sans achat → stock produit'
         WHEN abs(w.q - (COALESCE(pur.q,0) - COALESCE(sal.q,0)))
              <= abs(COALESCE(p.stock,0) - (COALESCE(pur.q,0) - COALESCE(sal.q,0))) THEN 'dépôt plus proche de achats−ventes'
         ELSE 'stock produit plus proche de achats−ventes'
       END raison
  FROM products p
  LEFT JOIN w   ON w.product_id = p.id
  LEFT JOIN pur ON pur.pid = p.id
  LEFT JOIN sal ON sal.pid = p.id
 WHERE COALESCE(p.is_active, true)
   AND abs(COALESCE(p.stock, 0) - COALESCE(w.q, 0)) > 0.01;

-- Sauvegarde
DROP TABLE IF EXISTS backup.stock_reconcile_20261209;
CREATE TABLE backup.stock_reconcile_20261209 AS
SELECT r.*, now() saved_at,
       (SELECT jsonb_agg(jsonb_build_object('warehouse_id', ws.warehouse_id, 'quantity', ws.quantity))
          FROM warehouse_stock ws WHERE ws.product_id = r.product_id) lignes_depots_origine
  FROM reconcile r;

-- Corrections via le journal (dépôt « stock 1 »)
SELECT count(*) AS mouvements_appliques FROM (
  SELECT apply_stock_movement(r.product_id, '9e32fd9d-c784-4d1b-978b-b97e8554fdaf'::uuid,
                              r.valeur_retenue - COALESCE(r.stock_depots, 0),
                              'adjustment', 'reconcile', '2026-12-09', 'réconciliation 2026-12-09 : ' || r.raison)
    FROM reconcile r
   WHERE abs(r.valeur_retenue - COALESCE(r.stock_depots, 0)) > 0.000001
) x;

-- products.stock = total des dépôts (cas où le dépôt était déjà la bonne valeur)
UPDATE products p
   SET stock = (SELECT COALESCE(SUM(quantity), 0) FROM warehouse_stock WHERE product_id = p.id)
 WHERE p.id IN (SELECT product_id FROM reconcile);

-- Contrôle : plus aucun écart
SELECT count(*) AS ecarts_restants
  FROM products p
  LEFT JOIN (SELECT product_id, SUM(quantity) q FROM warehouse_stock GROUP BY 1) w ON w.product_id = p.id
 WHERE COALESCE(p.is_active, true) AND abs(COALESCE(p.stock, 0) - COALESCE(w.q, 0)) > 0.01;

SELECT raison, count(*) FROM reconcile GROUP BY 1 ORDER BY 1;

COMMIT;
