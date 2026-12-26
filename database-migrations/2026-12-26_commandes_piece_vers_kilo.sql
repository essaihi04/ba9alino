-- Anciennes commandes : « pièce » (ou unité vide, affichée pièce) → « kilo » quand le
-- prix est celui du kilo. Même règle que les factures. Rien d'autre ne change.
BEGIN;
CREATE TEMP TABLE regle ON COMMIT DROP AS
SELECT p.id, p.name_ar, w.lo, w.hi, p.price_e e, t.kg, t.g,
       p.name_ar ~* '(\d\s*(g|gr|غ|ع|cl|ml|l|لتر)($|[^a-z])|(^|[^0-9])1\s*(k|ك))' petit
  FROM products p,
  LATERAL (SELECT min(x) lo, max(x) hi FROM unnest(ARRAY[p.price_a,p.price_b,p.price_c,p.price_d]) x WHERE x > 0) w,
  LATERAL (SELECT replace((regexp_match(p.name_ar, '(\d+(?:[.,]\d+)?)\s*(?:[kK][gG]|كغ|كلغ|كيلو)'))[1], ',', '.')::numeric kg,
                  (regexp_match(p.name_ar, '(\d+)\s*(?:g|غ)(?![a-zA-Z])'))[1]::numeric g) t
 WHERE p.name_ar !~ 'ساشي'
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
CREATE TABLE sauvegarde.commandes_kilo_20261226 AS
SELECT oi.* FROM order_items oi
 WHERE pg_temp.au_kilo(jsonb_build_object('unit_type', oi.unit_type, 'product_id', oi.product_id, 'unit_price', oi.unit_price));
CREATE TEMP TABLE stock_avant ON COMMIT DROP AS SELECT id, stock FROM products;
CREATE TEMP TABLE commandes_avant ON COMMIT DROP AS SELECT id, to_jsonb(o) - 'updated_at' j FROM orders o;

UPDATE order_items oi SET unit_type = 'kilo' FROM sauvegarde.commandes_kilo_20261226 s WHERE s.id = oi.id;

DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM order_items oi JOIN sauvegarde.commandes_kilo_20261226 s USING (id)
     WHERE to_jsonb(oi) - 'unit_type' IS DISTINCT FROM to_jsonb(s) - 'unit_type')
  THEN RAISE EXCEPTION 'une ligne a change ailleurs que dans l''unite'; END IF;
  IF EXISTS (SELECT 1 FROM orders o JOIN commandes_avant a USING (id) WHERE to_jsonb(o) - 'updated_at' IS DISTINCT FROM a.j)
  THEN RAISE EXCEPTION 'une commande a change'; END IF;
  IF EXISTS (SELECT 1 FROM products p JOIN stock_avant a USING (id) WHERE p.stock IS DISTINCT FROM a.stock)
  THEN RAISE EXCEPTION 'le stock a bouge'; END IF;
END $$;
SELECT count(*) lignes, count(DISTINCT order_id) commandes FROM sauvegarde.commandes_kilo_20261226;
COMMIT;
