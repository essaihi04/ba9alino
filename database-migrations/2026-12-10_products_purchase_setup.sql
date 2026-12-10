-- Façon d'acheter un produit, saisie dans la fiche produit ou mémorisée au
-- dernier achat : {"unit_type":"carton","units_per_carton":12,"weight_per_unit":null,
-- "packaging_mode":"none","unit_price":228}. Pré-remplit la page Achats sur tous
-- les appareils (avant : mémoire locale du navigateur seulement).
-- À exécuter sur le serveur auto-hébergé (ba9alino.ma) via psql.

ALTER TABLE products
  ADD COLUMN IF NOT EXISTS purchase_setup jsonb;

COMMENT ON COLUMN products.purchase_setup IS
  'Façon d''acheter : unité (carton, kilo…), contenu, prix d''achat de cette unité';

NOTIFY pgrst, 'reload schema';
