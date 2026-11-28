-- ============================================================================
-- Transferts de stock : refuser un transfert si le dépôt source n'a pas assez
-- de marchandise.
--
-- Avant : complete_stock_transfer_simple créditait le dépôt destination même
-- quand le dépôt source n'avait pas (ou pas assez de) stock — rien n'était
-- retiré si la ligne source manquait, et la source pouvait devenir négative.
--
-- Identique à la version précédente (database-migrations/
-- fix_stock_transfer_permissions.sql) + un contrôle de disponibilité
-- (quantités cumulées par produit) AVANT tout mouvement. En cas de manque, la
-- fonction lève une erreur et RIEN n'est modifié (transaction annulée).
--
-- À exécuter sur le VPS :
--   sudo -u postgres psql -d ba9alino -f 2026-11-28_stock_transfer_check_availability.sql
-- ============================================================================

CREATE OR REPLACE FUNCTION complete_stock_transfer_simple(p_transfer_id UUID)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_transfer stock_transfers%ROWTYPE;
  v_missing  TEXT;
BEGIN
  SELECT *
  INTO v_transfer
  FROM stock_transfers st
  WHERE st.id = p_transfer_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'transfer not found';
  END IF;

  IF v_transfer.status <> 'pending' THEN
    RAISE EXCEPTION 'transfer not pending';
  END IF;

  -- Contrôle de disponibilité dans le dépôt source (verrouille les lignes)
  PERFORM 1
  FROM warehouse_stock ws
  WHERE ws.warehouse_id = v_transfer.from_warehouse_id
    AND ws.product_id IN (
      SELECT sti.product_id FROM stock_transfer_items sti WHERE sti.transfer_id = v_transfer.id
    )
  FOR UPDATE;

  SELECT string_agg(COALESCE(p.name_ar, need.product_id::text)
                    || ' (المطلوب ' || need.qty::text
                    || '، المتوفر ' || COALESCE(ws.quantity, 0)::text || ')', '، ')
  INTO v_missing
  FROM (
    SELECT sti.product_id, SUM(sti.quantity) AS qty
    FROM stock_transfer_items sti
    WHERE sti.transfer_id = v_transfer.id
    GROUP BY sti.product_id
  ) need
  LEFT JOIN warehouse_stock ws
    ON ws.warehouse_id = v_transfer.from_warehouse_id
   AND ws.product_id = need.product_id
  LEFT JOIN products p ON p.id = need.product_id
  WHERE COALESCE(ws.quantity, 0) < need.qty;

  IF v_missing IS NOT NULL THEN
    RAISE EXCEPTION 'مخزون غير كافٍ في المستودع المصدر: %', v_missing;
  END IF;

  -- Soustraire du stock source
  UPDATE warehouse_stock ws
  SET quantity = ws.quantity - need.qty,
      updated_at = NOW()
  FROM (
    SELECT sti.product_id, SUM(sti.quantity) AS qty
    FROM stock_transfer_items sti
    WHERE sti.transfer_id = v_transfer.id
    GROUP BY sti.product_id
  ) need
  WHERE ws.warehouse_id = v_transfer.from_warehouse_id
    AND ws.product_id = need.product_id;

  -- Ajouter au stock destination
  INSERT INTO warehouse_stock (warehouse_id, product_id, quantity, min_alert_level, updated_at)
  SELECT
    v_transfer.to_warehouse_id,
    need.product_id,
    need.qty,
    5,
    NOW()
  FROM (
    SELECT sti.product_id, SUM(sti.quantity) AS qty
    FROM stock_transfer_items sti
    WHERE sti.transfer_id = v_transfer.id
    GROUP BY sti.product_id
  ) need
  ON CONFLICT (warehouse_id, product_id)
  DO UPDATE SET
    quantity = warehouse_stock.quantity + EXCLUDED.quantity,
    updated_at = NOW();

  -- Mouvements de stock (historique)
  INSERT INTO stock_movements (warehouse_id, product_id, type, quantity, source_reference, created_by, created_at)
  SELECT v_transfer.from_warehouse_id, sti.product_id, 'transfer', -sti.quantity, v_transfer.id, auth.uid(), NOW()
  FROM stock_transfer_items sti
  WHERE sti.transfer_id = v_transfer.id;

  INSERT INTO stock_movements (warehouse_id, product_id, type, quantity, source_reference, created_by, created_at)
  SELECT v_transfer.to_warehouse_id, sti.product_id, 'transfer', sti.quantity, v_transfer.id, auth.uid(), NOW()
  FROM stock_transfer_items sti
  WHERE sti.transfer_id = v_transfer.id;

  UPDATE stock_transfers
  SET status = 'completed',
      completed_at = NOW()
  WHERE id = v_transfer.id;
END;
$$;

-- Pas de GRANT : CREATE OR REPLACE conserve les droits d'exécution existants
-- de la fonction (les rôles de cette base sont ba9alino_anon / ba9alino_admin).
