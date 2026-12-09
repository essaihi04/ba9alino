-- ============================================================================
-- Suivi des paiements d'achat (2026-12-09)
--
-- Ajoute à l'historique des paiements d'achat (purchase_payments) :
--   * received_by : nom de la personne qui a reçu le paiement ;
--   * created_by  : utilisateur de l'appli qui a saisi le paiement.
-- Ne modifie aucune donnée existante.
--
-- Exécution :
--   sudo -u postgres psql -d ba9alino -v ON_ERROR_STOP=1 -f 2026-12-09_purchase_payments_received_by.sql
-- ============================================================================
BEGIN;

ALTER TABLE public.purchase_payments ADD COLUMN IF NOT EXISTS received_by TEXT;
ALTER TABLE public.purchase_payments ADD COLUMN IF NOT EXISTS created_by TEXT;

NOTIFY pgrst, 'reload schema';
COMMIT;
