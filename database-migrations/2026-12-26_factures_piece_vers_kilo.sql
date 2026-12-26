-- 1. Sacs enregistrés au kilo : 1 كيلو vendu retire 1 kg du stock (et non 5, 10 ou 25).
-- 2. Anciennes factures : « pièce » → « kilo » quand le prix facturé est celui du kilo.
-- Quantités, prix et montants ne changent pas. Valeurs d'avant : schéma sauvegarde.
BEGIN;
CREATE SCHEMA IF NOT EXISTS sauvegarde;
REVOKE ALL ON SCHEMA sauvegarde FROM PUBLIC;

CREATE TABLE sauvegarde.variantes_kilo_20261226 AS
SELECT v.* FROM product_variants v JOIN products p ON p.id = v.product_id
 WHERE v.is_active AND v.unit_type = 'kilo'
   AND ((p.name_ar ~ '(انفا فلور25كغ|دياموندا فلور 25كغ|مفتاحة لوكس25كغ)' AND v.base_factor = 25)
     OR (p.name_ar ~ '(انفا10كغ فلور|دياموندا فلور 10كغ|فينو انفا10كغ)' AND v.base_factor = 10)
     OR (p.name_ar ~ 'دياموندا فلور 5كغ' AND v.base_factor = 5));

-- Prix d'achat du sac resté sur la ligne (فينو انفا10كغ : 61,5) ramené au kilo
UPDATE product_variants v
   SET purchase_price = CASE WHEN v.purchase_price > 3 * p.cost_price AND p.cost_price > 0
                             THEN round((v.purchase_price / v.base_factor)::numeric, 4) ELSE v.purchase_price END,
       base_factor = 1
  FROM sauvegarde.variantes_kilo_20261226 s, products p
 WHERE v.id = s.id AND p.id = v.product_id;

CREATE TEMP TABLE regle ON COMMIT DROP AS
SELECT p.id, p.name_ar, w.lo, w.hi, p.price_e e, t.kg, t.g,
       p.name_ar ~* '(\d\s*(g|gr|غ|ع|cl|ml|l|لتر)($|[^a-z])|(^|[^0-9])1\s*(k|ك))' petit
  FROM products p,
  LATERAL (SELECT min(x) lo, max(x) hi FROM unnest(ARRAY[p.price_a,p.price_b,p.price_c,p.price_d]) x WHERE x > 0) w,
  LATERAL (SELECT replace((regexp_match(p.name_ar, '(\d+(?:[.,]\d+)?)\s*(?:[kK][gG]|كغ|كلغ|كيلو)'))[1], ',', '.')::numeric kg,
                  (regexp_match(p.name_ar, '(\d+)\s*(?:g|غ)(?![a-zA-Z])'))[1]::numeric g) t
 WHERE p.name_ar !~ 'قمح عادي كنز 25'
   AND EXISTS (SELECT 1 FROM product_variants v WHERE v.product_id = p.id AND v.is_active AND v.unit_type IN ('kilo','kg'))
   AND NOT EXISTS (SELECT 1 FROM product_variants v WHERE v.product_id = p.id AND v.is_active AND coalesce(v.unit_type,'unit') IN ('unit','piece','pièce'));

CREATE FUNCTION pg_temp.au_kilo(it jsonb) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT coalesce(it->>'unit_type','unit') IN ('unit','piece','pièce') AND EXISTS (
    SELECT 1 FROM regle r, LATERAL (SELECT coalesce((it->>'unit_price')::numeric, 0) pu) x
     WHERE r.id::text = it->>'product_id' AND x.pu > 0 AND (
       (coalesce(r.kg,0) >= 5 AND x.pu BETWEEN r.lo * 0.25 AND r.hi * 1.6)
       OR (r.kg = 25 AND r.lo IS NULL AND x.pu BETWEEN 3 AND 15)
       OR (r.kg IS NULL AND NOT r.petit AND x.pu BETWEEN r.lo * 0.7 AND r.hi * 1.35)
       OR (r.kg IS NULL AND r.g <= 200 AND r.e > 0 AND x.pu > 2 * r.e AND x.pu BETWEEN r.lo * 0.7 AND r.hi * 1.35)))
$$;
CREATE FUNCTION pg_temp.corrige(items jsonb) RETURNS jsonb LANGUAGE sql STABLE AS $$
  SELECT jsonb_agg(CASE WHEN pg_temp.au_kilo(x) THEN jsonb_set(x, '{unit_type}', '"kilo"') ELSE x END ORDER BY o)
    FROM jsonb_array_elements(items) WITH ORDINALITY n(x, o)
$$;

CREATE TABLE sauvegarde.factures_kilo_20261226 AS
SELECT i.id, i.invoice_number, i.items, i.total_amount FROM invoices i
 WHERE jsonb_typeof(i.items) = 'array' AND EXISTS (SELECT 1 FROM jsonb_array_elements(i.items) x WHERE pg_temp.au_kilo(x));
CREATE TABLE sauvegarde.retours_kilo_20261226 AS
SELECT r.id, r.return_number, r.items FROM returns r
 WHERE jsonb_typeof(r.items) = 'array' AND r.invoice_id IN (SELECT id FROM sauvegarde.factures_kilo_20261226)
   AND EXISTS (SELECT 1 FROM jsonb_array_elements(r.items) x WHERE pg_temp.au_kilo(x));

CREATE TEMP TABLE stock_avant ON COMMIT DROP AS SELECT id, stock FROM products;
UPDATE invoices i SET items = pg_temp.corrige(i.items) FROM sauvegarde.factures_kilo_20261226 s WHERE s.id = i.id;
UPDATE returns r SET items = pg_temp.corrige(r.items) FROM sauvegarde.retours_kilo_20261226 s WHERE s.id = r.id;

DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM invoices i JOIN sauvegarde.factures_kilo_20261226 s USING (id)
     WHERE i.total_amount IS DISTINCT FROM s.total_amount OR jsonb_array_length(i.items) <> jsonb_array_length(s.items)
        OR (SELECT jsonb_agg(x - 'unit_type' ORDER BY o) FROM jsonb_array_elements(i.items) WITH ORDINALITY n(x,o))
           IS DISTINCT FROM (SELECT jsonb_agg(x - 'unit_type' ORDER BY o) FROM jsonb_array_elements(s.items) WITH ORDINALITY n(x,o)))
  THEN RAISE EXCEPTION 'une facture a change ailleurs que dans l''unite'; END IF;
  IF EXISTS (SELECT 1 FROM products p JOIN stock_avant a USING (id) WHERE p.stock IS DISTINCT FROM a.stock)
  THEN RAISE EXCEPTION 'le stock a bouge'; END IF;
END $$;

\echo RESULTAT
SELECT (SELECT count(*) FROM sauvegarde.factures_kilo_20261226) factures, (SELECT count(*) FROM sauvegarde.retours_kilo_20261226) retours, (SELECT count(*) FROM sauvegarde.variantes_kilo_20261226) variantes;
COMMIT;
NOTIFY pgrst, 'reload schema';
