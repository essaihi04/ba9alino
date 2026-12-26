-- « Cette table a-t-elle changé ? » : pour chaque table demandée, une empreinte
-- (nombre de lignes + somme des numéros de transaction) qui change à chaque
-- ajout, modification ou suppression. Lecture seule, limitée à la boutique
-- connectée ; ne renvoie aucune donnée. Lue par src/lib/useLiveSync.ts.
CREATE OR REPLACE FUNCTION public.live_stamps(p_tables text[])
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE
  v_org uuid := current_org_id();
  v_out jsonb := '{}'::jsonb;
  v_table text;
  v_stamp text;
BEGIN
  IF v_org IS NULL THEN RETURN v_out; END IF;
  FOREACH v_table IN ARRAY p_tables LOOP
    IF v_table = 'supplier_payments' THEN
      -- table sans organization_id : rattachée par le fournisseur
      SELECT count(*) || ':' || coalesce(sum(sp.xmin::text::bigint), 0) INTO v_stamp
        FROM supplier_payments sp JOIN suppliers s ON s.id = sp.supplier_id
       WHERE s.organization_id = v_org;
    ELSIF v_table IN ('orders','invoices','payments','returns','clients','purchases','purchase_payments',
                      'suppliers','expenses','promotions','product_categories','products','product_variants',
                      'warehouse_stock','stock_transfers') THEN
      EXECUTE format('SELECT count(*) || '':'' || coalesce(sum(t.xmin::text::bigint), 0) FROM %I t WHERE organization_id = $1', v_table)
        INTO v_stamp USING v_org;
    ELSE
      CONTINUE;
    END IF;
    v_out := v_out || jsonb_build_object(v_table, v_stamp);
  END LOOP;
  RETURN v_out;
END $$;
