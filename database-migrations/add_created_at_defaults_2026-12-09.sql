-- Date de création automatique (2026-12-09)
--
-- Constat : depuis mai 2026, la colonne created_at n'a plus de valeur par
-- défaut sur plusieurs tables (achats, commandes, paiements, clients,
-- produits, stock...). Les nouvelles lignes sont enregistrées SANS date de
-- création : 108 achats depuis le 11/05 en sont dépourvus, ce qui les rangeait
-- en bas de la liste des achats.
--
-- Ce script ajoute seulement la valeur par défaut now() pour les FUTURES
-- lignes. Aucune ligne existante n'est modifiée. Annulable avec
--   ALTER TABLE <table> ALTER COLUMN created_at DROP DEFAULT;

BEGIN;
DO $$
DECLARE r record;
BEGIN
  FOR r IN
    SELECT c.table_name
      FROM information_schema.columns c
      JOIN information_schema.tables t
        ON t.table_schema = c.table_schema AND t.table_name = c.table_name AND t.table_type = 'BASE TABLE'
     WHERE c.table_schema = 'public'
       AND c.column_name = 'created_at'
       AND c.column_default IS NULL
       AND c.data_type LIKE 'timestamp%'
  LOOP
    EXECUTE format('ALTER TABLE public.%I ALTER COLUMN created_at SET DEFAULT now()', r.table_name);
    RAISE NOTICE 'created_at DEFAULT now() : %', r.table_name;
  END LOOP;
END $$;
COMMIT;
