-- Unité de vente d'une ligne de commande (unit, carton, paquet, sac, kilo, litre).
-- Sans elle, une commande de 2 cartons revenait en caisse comme 2 pièces.
-- Écrite par la caisse, le commercial et la page Commandes ; lue à la reprise
-- d'une commande en caisse. NULL = ancienne ligne, traitée comme 'unit'.
-- À exécuter sur le serveur auto-hébergé (ba9alino.ma) via psql.

ALTER TABLE order_items
  ADD COLUMN IF NOT EXISTS unit_type text;

COMMENT ON COLUMN order_items.unit_type IS
  'Unité de vente de la ligne (unit, carton, paquet, sac, kilo, litre). NULL = unit';

NOTIFY pgrst, 'reload schema';
