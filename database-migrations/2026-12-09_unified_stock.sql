-- ============================================================================
-- Stock unifié (2026-12-09)
--
-- AVANT : le stock d'un produit était écrit à 4 endroits (products.stock,
-- table stock, warehouse_stock, product_variants.stock), chaque page lisant un
-- endroit différent, avec des écritures "lire → calculer → réécrire" qui
-- pouvaient s'écraser.
--
-- APRÈS :
--   * SOURCE UNIQUE  = warehouse_stock (quantité par dépôt, en unité de base).
--   * products.stock = TOTAL de tous les dépôts, recalculé automatiquement par
--     un trigger (jamais écrit à la main).
--   * stock_movements = journal de chaque mouvement (achat, vente, ajustement,
--     transfert) avec sa référence (achat, facture, transfert...).
--   * Toute modification passe par apply_stock_movement / sync_reference_stock :
--     addition atomique en base (pas d'écrasement entre deux caisses).
--   * Le stock peut devenir négatif (vente sans stock saisi) : plus d'arrondi à
--     0 qui "créait" du stock lors d'une annulation.
--
-- CE SCRIPT NE MODIFIE AUCUNE QUANTITÉ EXISTANTE. Il crée des tables, des
-- fonctions et un trigger. Attention : dès qu'un produit bouge (achat, vente,
-- ajustement), son products.stock devient égal à la somme de ses dépôts.
-- => Corriger d'abord les écarts (rapport reports/ecarts_stock_*.csv), puis
--    exécuter ce script.
--
-- Exécution :
--   sudo -u postgres psql -d ba9alino -v ON_ERROR_STOP=1 -f 2026-12-09_unified_stock.sql
-- ============================================================================

BEGIN;

-- ---------------------------------------------------------------------------
-- 1) Journal des mouvements
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.stock_movements (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID REFERENCES organizations(id) ON DELETE CASCADE,
  warehouse_id    UUID NOT NULL REFERENCES warehouses(id) ON DELETE CASCADE,
  product_id      UUID NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  type            TEXT NOT NULL,          -- purchase | sale | adjustment | transfer | return | baseline
  quantity        NUMERIC NOT NULL,       -- delta en unité de base (+ entrée, - sortie)
  quantity_after  NUMERIC,                -- stock du dépôt après le mouvement
  reference_type  TEXT,                   -- purchase | invoice | transfer | manual ...
  reference_id    TEXT,
  note            TEXT,
  is_baseline     BOOLEAN NOT NULL DEFAULT FALSE, -- état d'avant le journal (n'a PAS modifié le stock)
  created_by      TEXT,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS stock_movements_ref_idx  ON public.stock_movements (reference_type, reference_id);
CREATE INDEX IF NOT EXISTS stock_movements_prod_idx ON public.stock_movements (product_id, created_at DESC);

ALTER TABLE public.stock_movements ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON public.stock_movements;
CREATE POLICY tenant_isolation ON public.stock_movements
  USING (is_super_admin() OR organization_id = current_org_id())
  WITH CHECK (is_super_admin() OR organization_id = current_org_id());
DROP TRIGGER IF EXISTS trg_auto_org_id ON public.stock_movements;
CREATE TRIGGER trg_auto_org_id BEFORE INSERT ON public.stock_movements
  FOR EACH ROW EXECUTE FUNCTION auto_set_organization_id();
-- Journal en lecture + ajout seulement (pas de modification de l'historique)
GRANT SELECT, INSERT ON public.stock_movements TO ba9alino_anon, ba9alino_admin;

-- ---------------------------------------------------------------------------
-- 2) products.stock = somme des dépôts (automatique)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.sync_product_total_stock()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_pid UUID;
BEGIN
  FOR v_pid IN
    SELECT DISTINCT x FROM unnest(ARRAY[
      CASE WHEN TG_OP <> 'INSERT' THEN OLD.product_id END,
      CASE WHEN TG_OP <> 'DELETE' THEN NEW.product_id END]) AS x WHERE x IS NOT NULL
  LOOP
    UPDATE products
       SET stock = (SELECT COALESCE(SUM(quantity), 0) FROM warehouse_stock WHERE product_id = v_pid)
     WHERE id = v_pid;
  END LOOP;
  RETURN NULL;
END $$;

DROP TRIGGER IF EXISTS trg_sync_product_total_stock ON public.warehouse_stock;
CREATE TRIGGER trg_sync_product_total_stock
  AFTER INSERT OR UPDATE OF quantity, product_id OR DELETE ON public.warehouse_stock
  FOR EACH ROW EXECUTE FUNCTION public.sync_product_total_stock();

-- ---------------------------------------------------------------------------
-- 3) Dépôt par défaut (dépôt marqué par défaut, sinon le plus ancien actif)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.default_warehouse_id()
RETURNS UUID LANGUAGE sql STABLE SET search_path = public AS $$
  SELECT id FROM warehouses
   WHERE COALESCE(is_active, TRUE)
   ORDER BY COALESCE(is_default, FALSE) DESC, created_at NULLS LAST, name
   LIMIT 1
$$;

-- ---------------------------------------------------------------------------
-- 4) Un mouvement : addition ATOMIQUE dans warehouse_stock + journal
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.apply_stock_movement(
  p_product_id     UUID,
  p_warehouse_id   UUID,
  p_delta          NUMERIC,
  p_type           TEXT,
  p_reference_type TEXT DEFAULT NULL,
  p_reference_id   TEXT DEFAULT NULL,
  p_note           TEXT DEFAULT NULL
) RETURNS NUMERIC
LANGUAGE plpgsql SET search_path = public AS $$
DECLARE
  v_wh  UUID := COALESCE(p_warehouse_id, default_warehouse_id());
  v_qty NUMERIC;
BEGIN
  IF p_product_id IS NULL THEN RAISE EXCEPTION 'product_id manquant'; END IF;
  IF v_wh IS NULL THEN RAISE EXCEPTION 'aucun dépôt disponible'; END IF;
  IF COALESCE(p_delta, 0) = 0 THEN
    SELECT quantity INTO v_qty FROM warehouse_stock WHERE warehouse_id = v_wh AND product_id = p_product_id;
    RETURN COALESCE(v_qty, 0);
  END IF;

  INSERT INTO warehouse_stock (warehouse_id, product_id, quantity, updated_at)
  VALUES (v_wh, p_product_id, p_delta, NOW())
  ON CONFLICT (warehouse_id, product_id)
  DO UPDATE SET quantity = COALESCE(warehouse_stock.quantity, 0) + EXCLUDED.quantity,
                updated_at = NOW()
  RETURNING quantity INTO v_qty;

  INSERT INTO stock_movements (warehouse_id, product_id, type, quantity, quantity_after,
                               reference_type, reference_id, note, created_by)
  VALUES (v_wh, p_product_id, COALESCE(p_type, 'adjustment'), p_delta, v_qty,
          p_reference_type, p_reference_id, p_note,
          NULLIF(current_setting('request.jwt.claims', TRUE), '')::jsonb->>'sub');
  RETURN v_qty;
END $$;

-- ---------------------------------------------------------------------------
-- 5) Aligner le stock sur un document (achat, facture...) : idempotent.
--    p_targets  = ce que le document DOIT avoir apporté au stock maintenant
--                 [{product_id, warehouse_id, quantity}] (entrée +, sortie -)
--    p_baseline = ce qu'il avait apporté AVANT le journal (documents anciens) ;
--                 ignoré dès que le journal connaît ce document.
--    Créer / modifier / supprimer / changer de statut = même appel :
--    la fonction applique seulement la DIFFÉRENCE. Rejouer l'appel ne fait rien.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.sync_reference_stock(
  p_reference_type TEXT,
  p_reference_id   TEXT,
  p_type           TEXT,
  p_targets        JSONB,
  p_baseline       JSONB DEFAULT '[]'::jsonb,
  p_note           TEXT DEFAULT NULL
) RETURNS JSONB
LANGUAGE plpgsql SET search_path = public AS $$
DECLARE
  v_def     UUID := default_warehouse_id();
  v_known   BOOLEAN;
  r         RECORD;
  v_applied JSONB := '[]'::jsonb;
  v_after   NUMERIC;
BEGIN
  IF p_reference_type IS NULL OR p_reference_id IS NULL THEN
    RAISE EXCEPTION 'référence manquante';
  END IF;
  -- Un seul alignement à la fois pour un même document
  PERFORM pg_advisory_xact_lock(hashtext(p_reference_type || ':' || p_reference_id));

  SELECT EXISTS (SELECT 1 FROM stock_movements
                  WHERE reference_type = p_reference_type AND reference_id = p_reference_id)
    INTO v_known;

  -- Document ancien : enregistrer son apport d'origine dans le journal, SANS
  -- toucher au stock (il y est déjà), pour que les calculs suivants partent de là.
  IF NOT v_known THEN
    INSERT INTO stock_movements (warehouse_id, product_id, type, quantity, reference_type,
                                 reference_id, note, is_baseline)
    SELECT COALESCE(b.warehouse_id, v_def), b.product_id, 'baseline', SUM(b.quantity),
           p_reference_type, p_reference_id, 'état avant journal', TRUE
      FROM jsonb_to_recordset(COALESCE(p_baseline, '[]'::jsonb))
           AS b(product_id UUID, warehouse_id UUID, quantity NUMERIC)
     WHERE b.product_id IS NOT NULL AND COALESCE(b.quantity, 0) <> 0
     GROUP BY 1, 2
    HAVING SUM(b.quantity) <> 0;
  END IF;

  FOR r IN
    WITH cur AS (
      SELECT product_id, warehouse_id, SUM(quantity) q
        FROM stock_movements
       WHERE reference_type = p_reference_type AND reference_id = p_reference_id
       GROUP BY 1, 2),
    tgt AS (
      SELECT t.product_id, COALESCE(t.warehouse_id, v_def) warehouse_id, SUM(t.quantity) q
        FROM jsonb_to_recordset(COALESCE(p_targets, '[]'::jsonb))
             AS t(product_id UUID, warehouse_id UUID, quantity NUMERIC)
       WHERE t.product_id IS NOT NULL
       GROUP BY 1, 2)
    SELECT COALESCE(tgt.product_id, cur.product_id) product_id,
           COALESCE(tgt.warehouse_id, cur.warehouse_id) warehouse_id,
           COALESCE(tgt.q, 0) - COALESCE(cur.q, 0) delta
      FROM tgt FULL JOIN cur
        ON cur.product_id = tgt.product_id AND cur.warehouse_id = tgt.warehouse_id
  LOOP
    IF abs(r.delta) > 0.000001 THEN
      v_after := apply_stock_movement(r.product_id, r.warehouse_id, r.delta, p_type,
                                      p_reference_type, p_reference_id, p_note);
      v_applied := v_applied || jsonb_build_object('product_id', r.product_id,
                     'warehouse_id', r.warehouse_id, 'delta', r.delta, 'after', v_after);
    END IF;
  END LOOP;
  RETURN v_applied;
END $$;

-- ---------------------------------------------------------------------------
-- 6) Ajustement manuel (page Stock) : "mettre à X" calculé EN BASE, sur la
--    valeur réelle du moment (pas sur la valeur affichée à l'écran).
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.set_stock_level(
  p_product_id UUID, p_warehouse_id UUID, p_quantity NUMERIC, p_note TEXT DEFAULT NULL
) RETURNS NUMERIC
LANGUAGE plpgsql SET search_path = public AS $$
DECLARE
  v_wh  UUID := COALESCE(p_warehouse_id, default_warehouse_id());
  v_cur NUMERIC;
BEGIN
  SELECT quantity INTO v_cur FROM warehouse_stock
   WHERE warehouse_id = v_wh AND product_id = p_product_id FOR UPDATE;
  RETURN apply_stock_movement(p_product_id, v_wh, p_quantity - COALESCE(v_cur, 0),
                              'adjustment', 'manual', NULL, COALESCE(p_note, 'inventaire'));
END $$;

-- ---------------------------------------------------------------------------
-- 7) Transferts entre dépôts (les tables n'existaient pas en base)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.stock_transfers (
  id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id   UUID REFERENCES organizations(id) ON DELETE CASCADE,
  from_warehouse_id UUID NOT NULL REFERENCES warehouses(id) ON DELETE RESTRICT,
  to_warehouse_id   UUID NOT NULL REFERENCES warehouses(id) ON DELETE RESTRICT,
  status            TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','completed','cancelled')),
  notes             TEXT,
  created_by        TEXT,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  completed_at      TIMESTAMPTZ,
  CONSTRAINT stock_transfers_not_same CHECK (from_warehouse_id <> to_warehouse_id)
);
CREATE TABLE IF NOT EXISTS public.stock_transfer_items (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID REFERENCES organizations(id) ON DELETE CASCADE,
  transfer_id     UUID NOT NULL REFERENCES stock_transfers(id) ON DELETE CASCADE,
  product_id      UUID NOT NULL REFERENCES products(id) ON DELETE RESTRICT,
  quantity        NUMERIC NOT NULL CHECK (quantity > 0),
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT transfer_items_unique UNIQUE (transfer_id, product_id)
);
DO $$
DECLARE t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY['stock_transfers','stock_transfer_items'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS tenant_isolation ON public.%I', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON public.%I USING (is_super_admin() OR organization_id = current_org_id()) WITH CHECK (is_super_admin() OR organization_id = current_org_id())', t);
    EXECUTE format('DROP TRIGGER IF EXISTS trg_auto_org_id ON public.%I', t);
    EXECUTE format('CREATE TRIGGER trg_auto_org_id BEFORE INSERT ON public.%I FOR EACH ROW EXECUTE FUNCTION auto_set_organization_id()', t);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON public.%I TO ba9alino_anon, ba9alino_admin', t);
  END LOOP;
END $$;

CREATE OR REPLACE FUNCTION public.complete_stock_transfer_simple(p_transfer_id UUID)
RETURNS VOID LANGUAGE plpgsql SET search_path = public AS $$
DECLARE
  v_tr      stock_transfers%ROWTYPE;
  v_missing TEXT;
  r         RECORD;
BEGIN
  SELECT * INTO v_tr FROM stock_transfers WHERE id = p_transfer_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'transfer not found'; END IF;
  IF v_tr.status <> 'pending' THEN RAISE EXCEPTION 'transfer not pending'; END IF;

  PERFORM 1 FROM warehouse_stock
   WHERE warehouse_id = v_tr.from_warehouse_id
     AND product_id IN (SELECT product_id FROM stock_transfer_items WHERE transfer_id = v_tr.id)
   FOR UPDATE;

  SELECT string_agg(COALESCE(p.name_ar, n.product_id::text) || ' (المطلوب ' || n.qty
                    || '، المتوفر ' || COALESCE(ws.quantity, 0) || ')', '، ')
    INTO v_missing
    FROM (SELECT product_id, SUM(quantity) qty FROM stock_transfer_items
           WHERE transfer_id = v_tr.id GROUP BY 1) n
    LEFT JOIN warehouse_stock ws ON ws.warehouse_id = v_tr.from_warehouse_id AND ws.product_id = n.product_id
    LEFT JOIN products p ON p.id = n.product_id
   WHERE COALESCE(ws.quantity, 0) < n.qty;
  IF v_missing IS NOT NULL THEN
    RAISE EXCEPTION 'مخزون غير كافٍ في المستودع المصدر: %', v_missing;
  END IF;

  FOR r IN SELECT product_id, SUM(quantity) qty FROM stock_transfer_items
            WHERE transfer_id = v_tr.id GROUP BY 1 LOOP
    PERFORM apply_stock_movement(r.product_id, v_tr.from_warehouse_id, -r.qty, 'transfer', 'transfer', v_tr.id::text, 'sortie');
    PERFORM apply_stock_movement(r.product_id, v_tr.to_warehouse_id,    r.qty, 'transfer', 'transfer', v_tr.id::text, 'entrée');
  END LOOP;

  UPDATE stock_transfers SET status = 'completed', completed_at = NOW() WHERE id = v_tr.id;
END $$;

GRANT EXECUTE ON FUNCTION public.default_warehouse_id()                                    TO ba9alino_anon, ba9alino_admin;
GRANT EXECUTE ON FUNCTION public.apply_stock_movement(UUID, UUID, NUMERIC, TEXT, TEXT, TEXT, TEXT) TO ba9alino_anon, ba9alino_admin;
GRANT EXECUTE ON FUNCTION public.sync_reference_stock(TEXT, TEXT, TEXT, JSONB, JSONB, TEXT)  TO ba9alino_anon, ba9alino_admin;
GRANT EXECUTE ON FUNCTION public.set_stock_level(UUID, UUID, NUMERIC, TEXT)                TO ba9alino_anon, ba9alino_admin;
GRANT EXECUTE ON FUNCTION public.complete_stock_transfer_simple(UUID)                      TO ba9alino_anon, ba9alino_admin;

-- PostgREST : recharger le schéma pour voir les nouvelles fonctions
NOTIFY pgrst, 'reload schema';

COMMIT;
