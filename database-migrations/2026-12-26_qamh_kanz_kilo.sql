-- قمح عادي كنز 25kg : 1 kilo = 1 kg de stock. L'achat de 1000 kg du 23/12 était
-- entré comme 25 000 ; coût enregistré au 1/25 ; anciennes factures « pièce » → « kilo ».
BEGIN;
CREATE TABLE sauvegarde.qamh_produit_20261226 AS SELECT * FROM products WHERE id = 'a53e7cd2-307c-455b-95a2-cfaa2886410e';
CREATE TABLE sauvegarde.qamh_variantes_20261226 AS SELECT * FROM product_variants WHERE product_id = 'a53e7cd2-307c-455b-95a2-cfaa2886410e';
CREATE TABLE sauvegarde.qamh_factures_20261226 AS
SELECT i.id, i.invoice_number, i.items, i.total_amount FROM invoices i
 WHERE jsonb_typeof(i.items) = 'array' AND EXISTS (SELECT 1 FROM jsonb_array_elements(i.items) x
   WHERE x->>'product_id' = 'a53e7cd2-307c-455b-95a2-cfaa2886410e' AND coalesce(x->>'unit_type','unit') = 'unit'
     AND (x->>'unit_price')::numeric BETWEEN 0.7 AND 6);

DO $$ BEGIN
  IF (SELECT stock FROM products WHERE id = 'a53e7cd2-307c-455b-95a2-cfaa2886410e') IS DISTINCT FROM 24400
  THEN RAISE EXCEPTION 'le stock a change depuis la verification'; END IF;
END $$;

UPDATE product_variants SET base_factor = 1 WHERE id = 'ed30017c-f335-40a7-9485-9702f69d10b4' AND base_factor = 25;
UPDATE products SET cost_price = 2.7 WHERE id = 'a53e7cd2-307c-455b-95a2-cfaa2886410e' AND cost_price = 0.108;
SELECT apply_stock_movement('a53e7cd2-307c-455b-95a2-cfaa2886410e', '9e32fd9d-c784-4d1b-978b-b97e8554fdaf', -24000,
  'adjustment', 'correction', NULL, 'تصحيح: شراء 1000 كيلو سجل 25000') AS stock_apres;

UPDATE invoices i SET items = (
  SELECT jsonb_agg(CASE WHEN x->>'product_id' = 'a53e7cd2-307c-455b-95a2-cfaa2886410e' AND coalesce(x->>'unit_type','unit') = 'unit'
                         AND (x->>'unit_price')::numeric BETWEEN 0.7 AND 6
                        THEN jsonb_set(x, '{unit_type}', '"kilo"') ELSE x END ORDER BY o)
    FROM jsonb_array_elements(i.items) WITH ORDINALITY n(x, o))
  FROM sauvegarde.qamh_factures_20261226 s WHERE s.id = i.id;

DO $$ BEGIN
  IF (SELECT stock FROM products WHERE id = 'a53e7cd2-307c-455b-95a2-cfaa2886410e') IS DISTINCT FROM 400
  THEN RAISE EXCEPTION 'stock final inattendu'; END IF;
  IF EXISTS (SELECT 1 FROM invoices i JOIN sauvegarde.qamh_factures_20261226 s USING (id)
     WHERE i.total_amount IS DISTINCT FROM s.total_amount
        OR (SELECT jsonb_agg(x - 'unit_type' ORDER BY o) FROM jsonb_array_elements(i.items) WITH ORDINALITY n(x,o))
           IS DISTINCT FROM (SELECT jsonb_agg(x - 'unit_type' ORDER BY o) FROM jsonb_array_elements(s.items) WITH ORDINALITY n(x,o)))
  THEN RAISE EXCEPTION 'une facture a change ailleurs que dans l''unite'; END IF;
END $$;
COMMIT;
NOTIFY pgrst, 'reload schema';
