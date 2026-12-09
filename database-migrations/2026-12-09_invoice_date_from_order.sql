-- Ventes issues d'une commande : remettre la date de la facture sur la date
-- de la commande (jour local Maroc). Avant le correctif c3eccfe, la caisse
-- datait la facture du jour du passage en caisse.
BEGIN;
UPDATE invoices i
SET invoice_date = (o.order_date AT TIME ZONE 'Africa/Casablanca')::date
FROM orders o
WHERE o.id = i.order_id
  AND o.order_date IS NOT NULL
  AND i.invoice_date IS DISTINCT FROM (o.order_date AT TIME ZONE 'Africa/Casablanca')::date;
COMMIT;
