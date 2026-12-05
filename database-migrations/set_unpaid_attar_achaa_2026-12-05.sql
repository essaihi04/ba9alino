-- Mettre en NON PAYÉ (dette) deux bons du 01/12/2026, à la demande de l'admin.
--
-- 1) عطار الرݣراݣي أحلام : commande 6e208d64 (5 910,55 MAD).
--    Vendue en caisse le 03/12 comme payée en espèces (paiement
--    PAY-1796330128635-239 de 5 935,75) alors qu'elle devait être à crédit.
--    -> le paiement est ANNULÉ (status 'cancelled', la ligne est gardée pour
--       l'historique ; il ne compte plus dans la caisse ni dans le payé) ;
--    -> la facture INV-1796506173899 passe à 0 payé, rattachée au vrai client
--       et à la commande.
--
-- 2) محند عشا : commande ea3ba6cb (6 055,20 MAD).
--    Sa facture (FAC-ORD-1769727242249782, id 49d530bc) portait 9 paiements
--    d'AUTRES commandes (ancien bug des numéros en double) : elle paraissait
--    payée. Aucun paiement n'a été fait pour cette commande.
--    -> les 9 paiements sont détachés de cette facture (invoice_id = NULL) ;
--       ils restent rattachés à LEUR commande (order_id), qui reste payée ;
--    -> la facture passe à 0 payé, rattachée au vrai client.
--
-- Les deux commandes passent en « unpaid ». Rien n'est supprimé.

BEGIN;

-- ── 1) عطار الرݣراݣي ─────────────────────────────────────────────
UPDATE payments SET status = 'cancelled'
 WHERE id = '66825798-128c-40b0-ac4d-e81cc3e448f1';

UPDATE invoices SET
  paid_amount = 0, amount_paid = 0,
  remaining_amount = total_amount, amount_due = total_amount,
  status = 'sent',
  client_id = 'f8457a1f-adf1-4d49-bbe5-9296a1e7c226',
  client_name = (SELECT company_name_ar FROM clients WHERE id = 'f8457a1f-adf1-4d49-bbe5-9296a1e7c226'),
  order_id = '6e208d64-a6f6-4d00-8a11-91d0834a3793'
 WHERE id = '33a15e8d-acb8-40eb-844d-1b7a1b30090a';

UPDATE orders SET payment_status = 'unpaid'
 WHERE id = '6e208d64-a6f6-4d00-8a11-91d0834a3793';

-- ── 2) محند عشا ──────────────────────────────────────────────────
UPDATE payments SET invoice_id = NULL
 WHERE invoice_id = '49d530bc-b0a5-411e-a196-2e05b66a096c'
   AND order_id IS DISTINCT FROM 'ea3ba6cb-eb52-4994-9da2-bab2b33a9b55';

UPDATE invoices SET
  paid_amount = 0, amount_paid = 0,
  remaining_amount = total_amount, amount_due = total_amount,
  status = 'sent',
  client_id = '647a3850-2f4a-4e7f-9bde-5d5f74fc7080',
  client_name = (SELECT company_name_ar FROM clients WHERE id = '647a3850-2f4a-4e7f-9bde-5d5f74fc7080')
 WHERE id = '49d530bc-b0a5-411e-a196-2e05b66a096c';

UPDATE orders SET payment_status = 'unpaid'
 WHERE id = 'ea3ba6cb-eb52-4994-9da2-bab2b33a9b55';

-- Vérification
SELECT i.invoice_number, c.company_name_ar AS client, i.total_amount, i.paid_amount, i.status
  FROM invoices i LEFT JOIN clients c ON c.id = i.client_id
 WHERE i.id IN ('33a15e8d-acb8-40eb-844d-1b7a1b30090a', '49d530bc-b0a5-411e-a196-2e05b66a096c');

COMMIT;
