-- Remise en cohérence des soldes clients (factures, paiements, commandes)
-- Même règle que le code (src/lib/invoiceBalance.ts, 2026-12-02) :
--   payé d'une facture = le plus grand de paid_amount, amount_paid et de la
--   somme de ses paiements (encaissés - remboursés), plafonné au total ;
--   pour les factures payées par chèque : seulement les champs de la facture.
--   payé d'une commande = payé de ses factures (hors brouillons/annulées)
--   + acomptes de la commande non rattachés à une facture.
-- À exécuter en entier (transaction). Aucune ligne n'est supprimée.

-- ─────────────────────────────────────────────
-- 0) DIAGNOSTIC (lecture seule)
-- ─────────────────────────────────────────────
WITH pay AS (
  SELECT invoice_id,
         SUM(CASE WHEN COALESCE(status,'completed') = 'completed' THEN amount
                  WHEN status = 'refunded' THEN -amount ELSE 0 END) AS net
  FROM payments WHERE invoice_id IS NOT NULL GROUP BY invoice_id
)
SELECT
  count(*) FILTER (WHERE COALESCE(i.paid_amount,0) <> COALESCE(i.amount_paid,0))          AS champs_payes_differents,
  count(*) FILTER (WHERE COALESCE(p.net,0) > GREATEST(COALESCE(i.paid_amount,0), COALESCE(i.amount_paid,0)) + 0.01
                     AND COALESCE(i.payment_method,'') NOT IN ('check','cheque'))           AS paiements_non_reportes,
  count(*) FILTER (WHERE i.remaining_amount IS DISTINCT FROM
                     GREATEST(0, i.total_amount - GREATEST(COALESCE(i.paid_amount,0), COALESCE(i.amount_paid,0)))) AS reste_faux
FROM invoices i LEFT JOIN pay p ON p.invoice_id = i.id;

SELECT count(*) AS acomptes_non_rattaches
FROM payments WHERE order_id IS NOT NULL AND invoice_id IS NULL;

-- ─────────────────────────────────────────────
-- 1) CORRECTION
-- ─────────────────────────────────────────────
BEGIN;

-- 1.a Acomptes de commande non rattachés : les rattacher à la facture de la
-- commande quand elle en a exactement une (hors brouillon/annulée).
-- Sans risque de double comptage : le payé = MAX(champs, paiements), pas la somme.
WITH one_inv AS (
  SELECT order_id, (array_agg(id))[1] AS invoice_id
  FROM invoices
  WHERE order_id IS NOT NULL AND COALESCE(status,'') NOT IN ('draft','cancelled','canceled')
  GROUP BY order_id
  HAVING count(*) = 1
)
UPDATE payments p
SET invoice_id = o.invoice_id
FROM one_inv o
WHERE p.order_id = o.order_id AND p.invoice_id IS NULL;

-- 1.b Payé réel de chaque facture, recopié dans TOUS les champs
CREATE TEMP TABLE _inv_paid ON COMMIT DROP AS
WITH pay AS (
  SELECT invoice_id,
         SUM(CASE WHEN COALESCE(status,'completed') = 'completed' THEN amount
                  WHEN status = 'refunded' THEN -amount ELSE 0 END) AS net
  FROM payments WHERE invoice_id IS NOT NULL GROUP BY invoice_id
)
SELECT i.id,
       COALESCE(i.total_amount,0) AS total,
       LEAST(
         CASE WHEN COALESCE(i.total_amount,0) > 0 THEN i.total_amount ELSE 1e12 END,
         GREATEST(
           COALESCE(i.paid_amount,0),
           COALESCE(i.amount_paid,0),
           CASE WHEN COALESCE(i.payment_method,'') IN ('check','cheque') THEN 0 ELSE COALESCE(p.net,0) END,
           0
         )
       ) AS paid
FROM invoices i LEFT JOIN pay p ON p.invoice_id = i.id;

UPDATE invoices i
SET paid_amount      = ROUND(t.paid::numeric, 2),
    remaining_amount = ROUND(GREATEST(0, t.total - t.paid)::numeric, 2),
    amount_paid      = ROUND(t.paid::numeric, 2)
FROM _inv_paid t
WHERE i.id = t.id;

-- amount_due peut être une colonne calculée sur certaines installations
DO $$
BEGIN
  UPDATE invoices i
  SET amount_due = ROUND(GREATEST(0, t.total - t.paid)::numeric, 2)
  FROM _inv_paid t
  WHERE i.id = t.id;
EXCEPTION WHEN others THEN
  RAISE NOTICE 'amount_due non modifiable (%), ignoré', SQLERRM;
END $$;

-- Statut : soldée -> 'paid' ; 'paid' alors qu'il reste un montant -> 'partial'
UPDATE invoices i
SET status = CASE WHEN t.total - t.paid <= 0.009 THEN 'paid' ELSE 'partial' END
FROM _inv_paid t
WHERE i.id = t.id
  AND COALESCE(i.status,'') NOT IN ('draft','cancelled','canceled')
  AND (
    (t.total - t.paid <= 0.009 AND COALESCE(i.status,'') <> 'paid')
    OR (t.total - t.paid > 0.009 AND i.status = 'paid')
  );

-- 1.c Statut de paiement des commandes
WITH inv AS (
  SELECT order_id, SUM(total_amount) AS total, SUM(COALESCE(paid_amount,0)) AS paid
  FROM invoices
  WHERE order_id IS NOT NULL AND COALESCE(status,'') NOT IN ('draft','cancelled','canceled')
  GROUP BY order_id
),
dep AS (
  SELECT order_id,
         SUM(CASE WHEN invoice_id IS NULL THEN
               CASE WHEN COALESCE(status,'completed') = 'completed' THEN amount
                    WHEN status = 'refunded' THEN -amount ELSE 0 END
             ELSE 0 END) AS unlinked_net,
         SUM(CASE WHEN COALESCE(status,'completed') = 'completed' THEN amount
                  WHEN status = 'refunded' THEN -amount ELSE 0 END) AS all_net
  FROM payments WHERE order_id IS NOT NULL
  GROUP BY order_id
),
-- Payé = MAX(factures + acomptes non rattachés, tous les paiements de la
-- commande) : la caisse rattachait des ventes à la facture d'une AUTRE
-- commande (numéros en double) mais le paiement garde le bon order_id.
bal AS (
  SELECT o.id,
         COALESCE(inv.total, o.total_amount, 0) AS total,
         GREATEST(COALESCE(inv.paid, 0) + COALESCE(dep.unlinked_net, 0), COALESCE(dep.all_net, 0)) AS paid
  FROM orders o
  LEFT JOIN inv ON inv.order_id = o.id
  LEFT JOIN dep ON dep.order_id = o.id
)
UPDATE orders o
SET payment_status = CASE
    WHEN b.total > 0 AND b.paid >= b.total - 0.009 THEN 'paid'
    WHEN b.paid > 0.009 THEN 'partial'
    WHEN b.total <= 0.009 THEN 'paid'
    ELSE 'unpaid' END
FROM bal b
WHERE o.id = b.id
  AND o.payment_status IS DISTINCT FROM (CASE
    WHEN b.total > 0 AND b.paid >= b.total - 0.009 THEN 'paid'
    WHEN b.paid > 0.009 THEN 'partial'
    WHEN b.total <= 0.009 THEN 'paid'
    ELSE 'unpaid' END);

COMMIT;
