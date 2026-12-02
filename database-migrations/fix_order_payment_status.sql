-- Rétablit orders.payment_status avec la règle corrigée (2026-12-02) :
-- payé = MAX(factures + acomptes non rattachés, tous les paiements de la commande).
-- Ne modifie QUE la colonne orders.payment_status.

BEGIN;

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
