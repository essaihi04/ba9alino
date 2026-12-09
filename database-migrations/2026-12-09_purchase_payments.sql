-- ============================================================================
-- Historique des paiements d'achat (2026-12-09)
--
-- La page المشتريات enregistre chaque paiement d'un achat dans
-- purchase_payments, mais cette table n'existait pas : l'historique était
-- perdu sans message. Le montant payé reste porté par purchases.paid_amount
-- (c'est lui qui compte dans la dette fournisseur) ; cette table n'est que
-- le journal des versements. Ne modifie aucune donnée existante.
--
-- Exécution :
--   sudo -u postgres psql -d ba9alino -v ON_ERROR_STOP=1 -f 2026-12-09_purchase_payments.sql
-- ============================================================================
BEGIN;

CREATE TABLE IF NOT EXISTS public.purchase_payments (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID REFERENCES organizations(id) ON DELETE CASCADE,
  purchase_id     UUID NOT NULL REFERENCES purchases(id) ON DELETE CASCADE,
  amount          NUMERIC NOT NULL,
  payment_method  TEXT,
  payment_date    DATE DEFAULT CURRENT_DATE,
  notes           TEXT,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS purchase_payments_purchase_idx ON public.purchase_payments(purchase_id);

ALTER TABLE public.purchase_payments ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON public.purchase_payments;
CREATE POLICY tenant_isolation ON public.purchase_payments
  USING (is_super_admin() OR organization_id = current_org_id())
  WITH CHECK (is_super_admin() OR organization_id = current_org_id());
DROP TRIGGER IF EXISTS trg_auto_org_id ON public.purchase_payments;
CREATE TRIGGER trg_auto_org_id BEFORE INSERT ON public.purchase_payments
  FOR EACH ROW EXECUTE FUNCTION auto_set_organization_id();
GRANT SELECT, INSERT, UPDATE, DELETE ON public.purchase_payments TO ba9alino_anon, ba9alino_admin;

NOTIFY pgrst, 'reload schema';
COMMIT;
