-- Nettoyage produits / familles (2026-12-09)
-- Tout ce qui est modifié est d'abord copié dans le schéma "backup"
-- (non exposé à l'API). Une seule transaction : en cas d'erreur, rien n'est appliqué.
\set ON_ERROR_STOP on
BEGIN;

CREATE SCHEMA IF NOT EXISTS backup;

-- =====================================================================
-- 1. Code-barres en double : la fiche ARCHIVÉE « ازابيل زيت » garde le même
--    code-barres que la fiche active. On le retire de la fiche archivée, pour
--    qu'un scan ne puisse tomber que sur la fiche active.
--    (Les autres « doublons » ont des codes-barres EAN différents : ce sont des
--    formats différents portant le même nom, ils ne sont PAS fusionnés.)
-- =====================================================================
CREATE TABLE backup.cleanup_20261209_variants AS
SELECT * FROM product_variants WHERE id = '7630bb1a-769a-4f0e-8dc8-08a7050877c2';

UPDATE product_variants v
SET barcode = NULL, updated_at = now()
FROM products p
WHERE p.id = v.product_id
  AND v.id = '7630bb1a-769a-4f0e-8dc8-08a7050877c2'
  AND COALESCE(p.is_active, true) = false;

-- =====================================================================
-- 2. Familles
--   a) « الشوكولاتة » (24 produits) fusionnée dans « شوكولاتة » (414 produits)
--   b) suppression des familles dont tout le sous-arbre est vide
-- =====================================================================
CREATE TABLE backup.cleanup_20261209_categories AS SELECT * FROM product_categories;
CREATE TABLE backup.cleanup_20261209_products_category AS
SELECT id, category_id, subcategory_id FROM products
WHERE category_id = '12c70605-a38d-4310-a1b6-b79373cd9f3f'
   OR subcategory_id = '12c70605-a38d-4310-a1b6-b79373cd9f3f';

UPDATE products SET category_id = 'bf1d6fd7-bbd2-414a-a10e-f5f4b3b8c9d5', updated_at = now()
WHERE category_id = '12c70605-a38d-4310-a1b6-b79373cd9f3f';
UPDATE products SET subcategory_id = 'bf1d6fd7-bbd2-414a-a10e-f5f4b3b8c9d5', updated_at = now()
WHERE subcategory_id = '12c70605-a38d-4310-a1b6-b79373cd9f3f';
UPDATE product_categories SET parent_category_id = 'bf1d6fd7-bbd2-414a-a10e-f5f4b3b8c9d5'
WHERE parent_category_id = '12c70605-a38d-4310-a1b6-b79373cd9f3f';
DELETE FROM product_categories WHERE id = '12c70605-a38d-4310-a1b6-b79373cd9f3f';

-- Familles sans aucun produit, ni directement ni dans leurs sous-familles
WITH RECURSIVE t AS (
  SELECT id, id AS root FROM product_categories
  UNION ALL
  SELECT k.id, t.root FROM product_categories k JOIN t ON k.parent_category_id = t.id
)
DELETE FROM product_categories c
WHERE NOT EXISTS (
  SELECT 1 FROM t JOIN products p ON (p.category_id = t.id OR p.subcategory_id = t.id::text)
  WHERE t.root = c.id
);

-- =====================================================================
-- 3. Archivage des produits vides (import du 12/02/2026 surtout) :
--    actifs, aucun prix (produit ni variante), jamais vendus / achetés / en
--    promo, aucun stock, et absents des factures et achats enregistrés.
--    Archivés (is_active = false), PAS supprimés : récupérables.
-- =====================================================================
CREATE TABLE backup.cleanup_20261209_archived AS
SELECT p.id FROM products p
WHERE COALESCE(p.is_active, true)
  AND COALESCE(p.price_a,0) = 0 AND COALESCE(p.price_b,0) = 0 AND COALESCE(p.price_c,0) = 0
  AND COALESCE(p.price_d,0) = 0 AND COALESCE(p.price_e,0) = 0
  AND COALESCE(NULLIF(p.price::text,''),'0')::numeric = 0
  AND COALESCE(p.stock,0) <= 0
  AND NOT EXISTS (SELECT 1 FROM product_variants v WHERE v.product_id = p.id
                  AND (COALESCE(v.price_a,0)+COALESCE(v.price_b,0)+COALESCE(v.price_c,0)+COALESCE(v.price_d,0)+COALESCE(v.price_e,0)) > 0)
  AND NOT EXISTS (SELECT 1 FROM warehouse_stock w WHERE w.product_id = p.id AND w.quantity > 0)
  AND NOT EXISTS (SELECT 1 FROM stock s WHERE s.product_id = p.id AND s.quantity_in_stock > 0)
  AND NOT EXISTS (SELECT 1 FROM order_items x WHERE x.product_id = p.id)
  AND NOT EXISTS (SELECT 1 FROM purchase_items x WHERE x.product_id = p.id)
  AND NOT EXISTS (SELECT 1 FROM invoice_items x WHERE x.product_id = p.id)
  AND NOT EXISTS (SELECT 1 FROM promotions x WHERE x.product_id = p.id OR x.gift_product_id = p.id)
  AND NOT EXISTS (SELECT 1 FROM invoices i WHERE i.items::text LIKE '%' || p.id || '%')
  AND NOT EXISTS (SELECT 1 FROM purchases i WHERE i.items::text LIKE '%' || p.id || '%');

UPDATE products p
SET is_active = false, archive_date = now()::text, updated_at = now()
FROM backup.cleanup_20261209_archived a
WHERE a.id = p.id;

-- Résumé
SELECT 'familles restantes' AS quoi, count(*) FROM product_categories
UNION ALL SELECT 'familles supprimees', (SELECT count(*) FROM backup.cleanup_20261209_categories) - (SELECT count(*) FROM product_categories)
UNION ALL SELECT 'produits archives', count(*) FROM backup.cleanup_20261209_archived
UNION ALL SELECT 'produits actifs restants', count(*) FROM products WHERE COALESCE(is_active, true);

COMMIT;

-- Retour arrière (si besoin) :
--   UPDATE products p SET is_active = true, archive_date = NULL FROM backup.cleanup_20261209_archived a WHERE a.id = p.id;
--   INSERT INTO product_categories SELECT * FROM backup.cleanup_20261209_categories b WHERE NOT EXISTS (SELECT 1 FROM product_categories c WHERE c.id = b.id);
--   UPDATE products p SET category_id = b.category_id, subcategory_id = b.subcategory_id FROM backup.cleanup_20261209_products_category b WHERE b.id = p.id;
--   UPDATE product_variants v SET barcode = b.barcode FROM backup.cleanup_20261209_variants b WHERE b.id = v.id;
