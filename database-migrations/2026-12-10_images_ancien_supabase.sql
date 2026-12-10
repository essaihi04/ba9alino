-- Photos de produits restées sur l'ancien Supabase (pvztozmqrbjxsyqwxmex.supabase.co,
-- domaine supprimé) : les fichiers n'existent ni sur ce domaine ni sur le VPS
-- (vérifié le 2026-12-10, 109 sur 109 introuvables). On retire ces liens morts :
-- les produits affichent l'icône par défaut au lieu d'une erreur, et une
-- nouvelle photo peut être ajoutée depuis la fiche produit.
\set ON_ERROR_STOP on
BEGIN;
CREATE SCHEMA IF NOT EXISTS backup;
CREATE TABLE backup.cleanup_20261210_images AS
SELECT id, image_url FROM products WHERE image_url LIKE '%pvztozmqrbjxsyqwxmex.supabase.co%';

UPDATE products SET image_url = NULL, updated_at = now()
WHERE image_url LIKE '%pvztozmqrbjxsyqwxmex.supabase.co%';

SELECT count(*) AS liens_retires FROM backup.cleanup_20261210_images;
COMMIT;

-- Retour arrière :
--   UPDATE products p SET image_url = b.image_url FROM backup.cleanup_20261210_images b WHERE b.id = p.id;
