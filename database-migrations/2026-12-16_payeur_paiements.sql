-- Paiements : qui a payé (facultatif) et quel compte a enregistré le paiement.
-- Ajoute seulement des colonnes VIDES : aucun paiement existant n'est modifié.
BEGIN;

ALTER TABLE public.payments          ADD COLUMN IF NOT EXISTS paid_by_name text;
ALTER TABLE public.payments          ADD COLUMN IF NOT EXISTS recorded_by_name text;
ALTER TABLE public.supplier_payments ADD COLUMN IF NOT EXISTS paid_by_name text;
ALTER TABLE public.supplier_payments ADD COLUMN IF NOT EXISTS recorded_by_name text;
-- purchase_payments a déjà created_by (compte) et received_by (qui a reçu)
ALTER TABLE public.purchase_payments ADD COLUMN IF NOT EXISTS paid_by_name text;
-- Référence commune (GLB-…) d'un versement global réparti sur plusieurs achats
ALTER TABLE public.purchase_payments ADD COLUMN IF NOT EXISTS reference_number text;
-- Personne qui a reçu l'argent chez le fournisseur
ALTER TABLE public.supplier_payments ADD COLUMN IF NOT EXISTS received_by text;
-- Compte qui a enregistré l'achat (détail des dettes fournisseurs)
ALTER TABLE public.purchases         ADD COLUMN IF NOT EXISTS recorded_by_name text;

COMMENT ON COLUMN public.payments.paid_by_name IS 'Personne qui a payé (facultatif)';
COMMENT ON COLUMN public.payments.recorded_by_name IS 'Compte qui a enregistré le paiement';

NOTIFY pgrst, 'reload schema';
COMMIT;
