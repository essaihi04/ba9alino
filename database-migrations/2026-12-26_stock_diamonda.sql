-- دياموندا فلور 5 / 10 / 25 كغ : rend au stock ce que les ventes au kilo ont retiré
-- en trop (facteur 5, 10 ou 25). Une correction par facture, rattachée à la facture.
BEGIN;
CREATE TEMP TABLE d ON COMMIT DROP AS
SELECT id, name_ar, stock, CASE WHEN name_ar ~ '25' THEN 25 WHEN name_ar ~ '10' THEN 10 ELSE 5 END f
  FROM products WHERE name_ar ~ 'دياموندا فلور (5|10|25)كغ';
CREATE TABLE sauvegarde.diamonda_mouvements_20261226 AS SELECT m.* FROM stock_movements m JOIN d ON d.id = m.product_id;
CREATE TABLE sauvegarde.diamonda_stock_20261226 AS SELECT * FROM d;

CREATE TEMP TABLE vendu ON COMMIT DROP AS
SELECT i.id::text iid, i.invoice_number n, d.id pid, d.f, sum((x->>'quantity')::numeric) kg
  FROM invoices i, jsonb_array_elements(i.items) x JOIN d ON d.id::text = x->>'product_id'
 WHERE jsonb_typeof(i.items) = 'array' GROUP BY 1,2,3,4 HAVING bool_and(x->>'unit_type' = 'kilo');
CREATE TEMP TABLE mv ON COMMIT DROP AS
SELECT reference_id iid, product_id pid, warehouse_id wh, sum(quantity) q, bool_and(is_baseline) base, bool_or(is_baseline) a_base
  FROM stock_movements WHERE reference_type = 'invoice' AND product_id IN (SELECT id FROM d) GROUP BY 1,2,3;

-- Lignes « avant journal » : l'excédent n'est jamais sorti du stock, seul le journal est remis au vrai poids
UPDATE stock_movements m SET quantity = -v.kg FROM vendu v JOIN mv ON mv.iid = v.iid AND mv.pid = v.pid AND mv.base
 WHERE m.reference_type = 'invoice' AND m.reference_id = v.iid AND m.product_id = v.pid AND m.is_baseline AND mv.q = -v.kg * v.f;

CREATE TEMP TABLE rendu ON COMMIT DROP AS
SELECT v.pid, v.n, -mv.q - v.kg AS kg, apply_stock_movement(v.pid, mv.wh, -mv.q - v.kg, 'sale', 'invoice', v.iid,
       'تصحيح: ' || v.n || ' خرج ' || (-mv.q)::float8 || ' بدل ' || v.kg::float8 || ' كيلو') apres
  FROM vendu v JOIN mv ON mv.iid = v.iid AND mv.pid = v.pid WHERE NOT mv.a_base AND mv.q = -v.kg * v.f AND v.kg > 0;

SELECT d.name_ar, d.stock avant, count(*) factures, sum(r.kg) rendu, p.stock apres,
       (SELECT sum(quantity) FROM warehouse_stock w WHERE w.product_id = d.id) depot
  FROM d JOIN rendu r ON r.pid = d.id JOIN products p ON p.id = d.id GROUP BY d.id, d.name_ar, d.stock, p.stock ORDER BY 1;

DO $$ BEGIN
  IF (SELECT array_agg(s ORDER BY s) FROM (SELECT sum(kg) s FROM rendu GROUP BY pid) t) IS DISTINCT FROM ARRAY[2180,5400,30600]::numeric[]
  THEN RAISE EXCEPTION 'total rendu inattendu'; END IF;
  IF EXISTS (SELECT 1 FROM d JOIN products p USING (id) WHERE p.stock <> d.stock + (SELECT sum(kg) FROM rendu WHERE pid = d.id))
  THEN RAISE EXCEPTION 'stock final inattendu'; END IF;
  IF EXISTS (SELECT 1 FROM vendu v JOIN (SELECT reference_id, product_id, sum(quantity) q FROM stock_movements WHERE reference_type = 'invoice' GROUP BY 1,2) m
              ON m.reference_id = v.iid AND m.product_id = v.pid WHERE m.q <> -v.kg)
  THEN RAISE EXCEPTION 'une facture ne correspond pas a son poids'; END IF;
END $$;
COMMIT;
