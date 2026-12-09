-- Facteur de conversion d'une variante vers l'unité de stock du produit.
-- Ex. carton de 12 bouteilles de 0,5 kg : carton = 6, unité = 0,5.
-- Rempli automatiquement à chaque achat (PurchasesPage) et lu par la caisse
-- (POSPage) pour retirer du stock exactement ce que l'achat a ajouté.
-- NULL = ancienne règle : carton/paquet/sac -> quantity_contained, sinon 1.
-- À exécuter sur le serveur auto-hébergé (ba9alino.ma) via psql.

ALTER TABLE product_variants
  ADD COLUMN IF NOT EXISTS base_factor numeric;

COMMENT ON COLUMN product_variants.base_factor IS
  'Unités de stock du produit représentées par une unité de cette variante (NULL = règle par défaut)';

NOTIFY pgrst, 'reload schema';
