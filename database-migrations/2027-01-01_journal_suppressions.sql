-- Journal des suppressions : copie de chaque fiche effacée depuis l'application
-- (dépense, paiement fournisseur, promotion, coupon, client sans historique...), avec qui, quand et pourquoi.
-- Lecture et ajout seulement : une trace ne peut être ni modifiée ni effacée.
-- Rejouable sans risque. Aucune donnée existante n'est touchée.
BEGIN;

CREATE TABLE IF NOT EXISTS public.deleted_records (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id  UUID REFERENCES public.organizations(id) ON DELETE CASCADE,
  entity           TEXT NOT NULL,
  entity_id        TEXT NOT NULL,
  label            TEXT,
  reason           TEXT,
  row_data         JSONB,
  actor_id         TEXT,
  actor_name       TEXT,
  actor_role       TEXT,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS deleted_records_org_idx ON public.deleted_records (organization_id, created_at DESC);

DROP TRIGGER IF EXISTS trg_auto_org_id ON public.deleted_records;
CREATE TRIGGER trg_auto_org_id BEFORE INSERT ON public.deleted_records
  FOR EACH ROW EXECUTE FUNCTION auto_set_organization_id();

ALTER TABLE public.deleted_records ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON public.deleted_records;
CREATE POLICY tenant_isolation ON public.deleted_records
  USING (is_super_admin() OR organization_id = current_org_id())
  WITH CHECK (is_super_admin() OR organization_id = current_org_id());

GRANT SELECT, INSERT ON public.deleted_records TO ba9alino_anon, ba9alino_admin;

COMMIT;
NOTIFY pgrst, 'reload schema';
