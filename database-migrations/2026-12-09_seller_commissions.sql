-- ============================================================================
-- Primes des vendeurs (2026-12-09)
--
-- Pourcentage de prime par VENDEUR et par PRODUIT, saisi par l'admin dans la
-- page « إحصائيات البائعين » (/seller-stats). Prime = % × montant vendu du
-- produit sur la période. Ne modifie aucune donnée existante.
--
-- Exécution :
--   sudo -u postgres psql -d ba9alino -v ON_ERROR_STOP=1 -f 2026-12-09_seller_commissions.sql
-- ============================================================================
BEGIN;

CREATE TABLE IF NOT EXISTS public.seller_commission_rates (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID REFERENCES organizations(id) ON DELETE CASCADE,
  employee_id     UUID NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  product_id      UUID NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  percent         NUMERIC NOT NULL DEFAULT 0 CHECK (percent >= 0 AND percent <= 100),
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT seller_commission_rates_unique UNIQUE (employee_id, product_id)
);

ALTER TABLE public.seller_commission_rates ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON public.seller_commission_rates;
CREATE POLICY tenant_isolation ON public.seller_commission_rates
  USING (is_super_admin() OR organization_id = current_org_id())
  WITH CHECK (is_super_admin() OR organization_id = current_org_id());
DROP TRIGGER IF EXISTS trg_auto_org_id ON public.seller_commission_rates;
CREATE TRIGGER trg_auto_org_id BEFORE INSERT ON public.seller_commission_rates
  FOR EACH ROW EXECUTE FUNCTION auto_set_organization_id();
GRANT SELECT, INSERT, UPDATE, DELETE ON public.seller_commission_rates TO ba9alino_anon, ba9alino_admin;

NOTIFY pgrst, 'reload schema';
COMMIT;
