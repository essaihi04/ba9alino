-- Correction des SKU partagés par deux produits (vérifiés sur Open Food Facts, 2026-12-09)
\set ON_ERROR_STOP on
BEGIN;
CREATE SCHEMA IF NOT EXISTS backup;
CREATE TABLE backup.cleanup_20261209_sku AS
SELECT id, sku, is_active, archive_date FROM products WHERE id IN (
  '6d115b22-a953-4f85-9b94-1201b6b50b0c',
  '956a6ed4-a869-4062-9e6b-bc80c1ca8fee',
  'eaf71abe-d29c-4e12-bd94-69e041605b2a');

-- 6111251754247 = « Olla Crème de Cuisson 100 ml » : c'est la قشدة للطبخ100ml.
-- Le plateau d'œufs « اولا بيضة(30) » portait ce code par erreur : code retiré.
UPDATE products SET sku = NULL, updated_at = now()
WHERE id = '6d115b22-a953-4f85-9b94-1201b6b50b0c' AND sku = '6111251754247';

-- 6111266070998 = « Barraani 700 g » : c'est برعني كبير 700غ (5 ventes).
-- La fiche « Confiture D'abricots » est une copie importée du même article
-- (sans prix, sans stock, jamais vendue) : archivée.
UPDATE products SET is_active = false, archive_date = now()::text, updated_at = now()
WHERE id = '956a6ed4-a869-4062-9e6b-bc80c1ca8fee'
  AND NOT EXISTS (SELECT 1 FROM order_items o WHERE o.product_id = '956a6ed4-a869-4062-9e6b-bc80c1ca8fee');

-- 769503575193 = code de « گارسيا مطيشة 3×1 » (sa variante porte ce code).
-- « ݣارسيا مطيشة 80غ » a le code-barres 769503575247 sur sa variante :
-- son SKU est aligné dessus.
UPDATE products SET sku = '769503575247', updated_at = now()
WHERE id = 'eaf71abe-d29c-4e12-bd94-69e041605b2a' AND sku = '769503575193';

SELECT name_ar, sku, is_active FROM products WHERE id IN (
  '6d115b22-a953-4f85-9b94-1201b6b50b0c','956a6ed4-a869-4062-9e6b-bc80c1ca8fee','eaf71abe-d29c-4e12-bd94-69e041605b2a');
COMMIT;

-- Retour arrière :
--   UPDATE products p SET sku = b.sku, is_active = b.is_active, archive_date = b.archive_date
--   FROM backup.cleanup_20261209_sku b WHERE b.id = p.id;
