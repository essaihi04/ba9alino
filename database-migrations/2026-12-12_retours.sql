-- Système de retours clients (المرتجعات), avec traçabilité complète.
--
-- returns        : un retour = des produits rendus d'une vente (facture).
--                  Statuts : pending (demande du commercial) → validated / refused ;
--                  validated → cancelled (annulation, tout est remis en place).
-- return_events  : JOURNAL des retours. Chaque action (demande, création,
--                  validation, refus, annulation, remboursement, avoir) y est
--                  inscrite avec qui / quand / détails. On ne peut que l'enrichir :
--                  pas de modification ni de suppression possibles depuis l'app.
--
-- Effets d'un retour validé (faits par l'application, chacun tracé) :
--  - stock    : stock_movements type 'return', reference_type 'return' (sync_reference_stock)
--  - dette    : paiement payment_method 'return' (payment_source 'return') sur la vente
--  - espèces  : paiement payment_method 'cash' status 'refunded' (sortie de caisse)
--  - avoir    : returns.credit_amount ; utilisé en caisse par des paiements payment_method 'avoir'
\set ON_ERROR_STOP on
BEGIN;

CREATE TABLE IF NOT EXISTS public.returns (
  id                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id    UUID REFERENCES public.organizations(id) ON DELETE CASCADE,
  return_number      TEXT NOT NULL,
  client_id          UUID REFERENCES public.clients(id) ON DELETE SET NULL,
  client_name        TEXT,
  invoice_id         UUID REFERENCES public.invoices(id) ON DELETE SET NULL,
  invoice_number     TEXT,
  order_id           UUID REFERENCES public.orders(id) ON DELETE SET NULL,
  warehouse_id       UUID REFERENCES public.warehouses(id) ON DELETE SET NULL,
  cash_session_id    UUID,
  status             TEXT NOT NULL DEFAULT 'pending'
                     CHECK (status IN ('pending', 'validated', 'refused', 'cancelled')),
  source             TEXT NOT NULL DEFAULT 'admin' CHECK (source IN ('admin', 'pos', 'commercial')),
  items              JSONB NOT NULL DEFAULT '[]'::jsonb,
  total_amount       NUMERIC(12,2) NOT NULL DEFAULT 0,
  debt_amount        NUMERIC(12,2) NOT NULL DEFAULT 0,  -- déduit de la dette de la vente
  cash_amount        NUMERIC(12,2) NOT NULL DEFAULT 0,  -- rendu en espèces
  credit_amount      NUMERIC(12,2) NOT NULL DEFAULT 0,  -- avoir (y compris échange)
  settlement         TEXT,                              -- debt / cash / credit / exchange / mixed
  reason             TEXT,
  notes              TEXT,
  requested_by       TEXT,
  requested_by_name  TEXT,
  validated_by       TEXT,
  validated_by_name  TEXT,
  validated_at       TIMESTAMPTZ,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at         TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS returns_org_number_uniq ON public.returns (organization_id, return_number);
CREATE INDEX IF NOT EXISTS returns_client_idx  ON public.returns (client_id, created_at DESC);
CREATE INDEX IF NOT EXISTS returns_invoice_idx ON public.returns (invoice_id);
CREATE INDEX IF NOT EXISTS returns_status_idx  ON public.returns (status, created_at DESC);

CREATE TABLE IF NOT EXISTS public.return_events (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id  UUID REFERENCES public.organizations(id) ON DELETE CASCADE,
  return_id        UUID NOT NULL REFERENCES public.returns(id) ON DELETE CASCADE,
  action           TEXT NOT NULL,
  actor_id         TEXT,
  actor_name       TEXT,
  actor_role       TEXT,
  details          JSONB,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS return_events_return_idx ON public.return_events (return_id, created_at);

-- Organisation remplie automatiquement (comme les autres tables)
DROP TRIGGER IF EXISTS trg_auto_org_id ON public.returns;
CREATE TRIGGER trg_auto_org_id BEFORE INSERT ON public.returns
  FOR EACH ROW EXECUTE FUNCTION auto_set_organization_id();
DROP TRIGGER IF EXISTS trg_auto_org_id ON public.return_events;
CREATE TRIGGER trg_auto_org_id BEFORE INSERT ON public.return_events
  FOR EACH ROW EXECUTE FUNCTION auto_set_organization_id();

-- updated_at
CREATE OR REPLACE FUNCTION public.returns_touch_updated_at()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN NEW.updated_at := now(); RETURN NEW; END $$;
DROP TRIGGER IF EXISTS trg_returns_updated_at ON public.returns;
CREATE TRIGGER trg_returns_updated_at BEFORE UPDATE ON public.returns
  FOR EACH ROW EXECUTE FUNCTION public.returns_touch_updated_at();

-- Isolation par organisation
ALTER TABLE public.returns ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.return_events ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON public.returns;
CREATE POLICY tenant_isolation ON public.returns
  USING (is_super_admin() OR organization_id = current_org_id())
  WITH CHECK (is_super_admin() OR organization_id = current_org_id());
DROP POLICY IF EXISTS tenant_isolation ON public.return_events;
CREATE POLICY tenant_isolation ON public.return_events
  USING (is_super_admin() OR organization_id = current_org_id())
  WITH CHECK (is_super_admin() OR organization_id = current_org_id());

-- Retours : pas de suppression (on annule). Journal : lecture + ajout seulement.
GRANT SELECT, INSERT, UPDATE ON public.returns       TO ba9alino_anon, ba9alino_admin;
GRANT SELECT, INSERT         ON public.return_events TO ba9alino_anon, ba9alino_admin;

COMMIT;
NOTIFY pgrst, 'reload schema';
