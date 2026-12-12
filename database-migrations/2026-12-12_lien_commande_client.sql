-- Lien de commande par client (رابط العميل), envoyé par WhatsApp.
--
-- client_order_links : un lien secret par client (token aléatoire de 24 caractères).
--   Ligne présente = lien actif. Régénérer = nouveau token (l'ancien lien ne marche
--   plus). Révoquer = ligne supprimée. Aucun droit direct sur la table pour l'app :
--   tout passe par les fonctions ci-dessous.
--
-- Fonctions publiques (page /c/:token, sans connexion, rôle ba9alino_anon) :
--   client_link_catalog(token)              : nom + niveau du client, catégories,
--                                             produits avec les prix de SON niveau.
--   client_link_place_order(token, items, note) : crée la commande (orders +
--                                             order_items), statut pending,
--                                             source 'client_link'. Les prix sont
--                                             recalculés ici (jamais ceux du navigateur).
-- Fonctions de l'app (admin / commercial connectés, même organisation) :
--   client_link_get(client_id, regenerate)  : renvoie le token (le crée si besoin).
--   client_link_revoke(client_id)           : désactive le lien.
--
-- Les prix suivent exactement la règle de l'app (utils/units.ts pricesForSaleUnit
-- + getPriceForTier de la page commande du commercial).
\set ON_ERROR_STOP on
BEGIN;

CREATE TABLE IF NOT EXISTS public.client_order_links (
  client_id        UUID PRIMARY KEY REFERENCES public.clients(id) ON DELETE CASCADE,
  organization_id  UUID REFERENCES public.organizations(id) ON DELETE CASCADE,
  token            TEXT NOT NULL UNIQUE,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_opened_at   TIMESTAMPTZ,
  last_order_at    TIMESTAMPTZ
);

ALTER TABLE public.client_order_links ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON public.client_order_links;
CREATE POLICY tenant_isolation ON public.client_order_links
  USING (is_super_admin() OR organization_id = current_org_id())
  WITH CHECK (is_super_admin() OR organization_id = current_org_id());
REVOKE ALL ON public.client_order_links FROM PUBLIC, ba9alino_anon, ba9alino_admin;

-- Unité de vente au vocabulaire commun (normalizeUnitType)
CREATE OR REPLACE FUNCTION public._cl_norm_unit(u TEXT)
RETURNS TEXT LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE lower(coalesce(nullif(btrim(u), ''), 'unit'))
    WHEN 'unit' THEN 'unit' WHEN 'piece' THEN 'unit' WHEN 'pièce' THEN 'unit'
    WHEN 'pc' THEN 'unit' WHEN 'وحدة' THEN 'unit' WHEN 'unité' THEN 'unit'
    WHEN 'carton' THEN 'carton' WHEN 'كرتون' THEN 'carton'
    WHEN 'paquet' THEN 'paquet' WHEN 'pack' THEN 'paquet' WHEN 'باكيت' THEN 'paquet'
    WHEN 'sac' THEN 'sac' WHEN 'كيس' THEN 'sac'
    WHEN 'kilo' THEN 'kilo' WHEN 'kg' THEN 'kilo' WHEN 'كيلو' THEN 'kilo'
    WHEN 'litre' THEN 'litre' WHEN 'l' THEN 'litre' WHEN 'لتر' THEN 'litre'
    ELSE coalesce(nullif(btrim(u), ''), 'unit')
  END
$$;

-- Unités de vente d'un produit avec le prix du niveau donné :
-- [{unit, price, pieces}] ; les unités sans prix sont écartées.
CREATE OR REPLACE FUNCTION public._cl_product_units(p public.products, p_tier TEXT)
RETURNS JSONB LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_tiers   TEXT[] := ARRAY['a','b','c','d','e'];
  v_order   TEXT[];
  vs        JSONB;
  v_base    JSONB;          -- prix A..E de l'unité de base
  v_base_row JSONB;
  v_bu      TEXT;           -- unité de base
  v_found   TEXT[];
  v_list    TEXT[] := '{}';
  v_un      TEXT;
  v_match   JSONB;
  v_factor  NUMERIC;
  v_price   NUMERIC;
  v_tp      NUMERIC;
  v_own     NUMERIC;
  v_b       NUMERIC;
  t         TEXT;
  v_out     JSONB := '[]'::jsonb;
  v_fallback NUMERIC;
BEGIN
  v_order := ARRAY[lower(p_tier), 'e', 'a', 'b', 'c', 'd'];

  SELECT coalesce(jsonb_agg(jsonb_build_object(
           'u', _cl_norm_unit(v.unit_type),
           'qc', coalesce(v.quantity_contained, 0),
           'a', coalesce(v.price_a, 0), 'b', coalesce(v.price_b, 0), 'c', coalesce(v.price_c, 0),
           'd', coalesce(v.price_d, 0), 'e', coalesce(v.price_e, 0)) ORDER BY v.id), '[]'::jsonb)
    INTO vs
    FROM product_variants v
   WHERE v.product_id = p.id AND v.is_active = TRUE;

  -- Prix de base : ceux du produit ; à défaut ceux de la ligne « unité de base »
  v_base := jsonb_build_object('a', coalesce(p.price_a, 0), 'b', coalesce(p.price_b, 0),
            'c', coalesce(p.price_c, 0), 'd', coalesce(p.price_d, 0), 'e', coalesce(p.price_e, 0));
  IF NOT (coalesce(p.price_a,0) > 0 OR coalesce(p.price_b,0) > 0 OR coalesce(p.price_c,0) > 0
          OR coalesce(p.price_d,0) > 0 OR coalesce(p.price_e,0) > 0) THEN
    SELECT x INTO v_base_row FROM jsonb_array_elements(vs) WITH ORDINALITY AS e(x, i)
     WHERE x->>'u' = 'unit' ORDER BY i LIMIT 1;
    IF v_base_row IS NULL THEN
      SELECT x INTO v_base_row FROM jsonb_array_elements(vs) WITH ORDINALITY AS e(x, i)
       WHERE x->>'u' IN ('kilo', 'litre') ORDER BY i LIMIT 1;
    END IF;
    IF v_base_row IS NULL THEN v_base_row := vs->0; END IF;
    IF v_base_row IS NOT NULL THEN
      v_base := jsonb_build_object('a', v_base_row->'a', 'b', v_base_row->'b', 'c', v_base_row->'c',
                                   'd', v_base_row->'d', 'e', v_base_row->'e');
    ELSE
      v_base := '{"a":0,"b":0,"c":0,"d":0,"e":0}'::jsonb;
    END IF;
  END IF;

  -- Unités présentes (ordre d'apparition)
  SELECT coalesce(array_agg(u ORDER BY first_i), '{}') INTO v_found FROM (
    SELECT x->>'u' AS u, min(i) AS first_i
      FROM jsonb_array_elements(vs) WITH ORDINALITY AS e(x, i) GROUP BY x->>'u') s;

  -- Unité de base : la pièce si elle existe, sinon la 1re unité de vrac
  IF 'unit' = ANY(v_found) THEN v_bu := 'unit';
  ELSE
    SELECT u INTO v_bu FROM unnest(v_found) WITH ORDINALITY AS f(u, i)
     WHERE u IN ('kilo', 'litre') ORDER BY i LIMIT 1;
    v_bu := coalesce(v_bu, 'unit');
  END IF;

  -- Liste des unités (availableSaleUnits)
  FOREACH v_un IN ARRAY ARRAY['unit','carton','paquet','sac','kilo','litre'] LOOP
    IF v_un = ANY(v_found) THEN v_list := v_list || v_un; END IF;
  END LOOP;
  FOREACH v_un IN ARRAY v_found LOOP
    IF NOT v_un = ANY(ARRAY['unit','carton','paquet','sac','kilo','litre']) THEN v_list := v_list || v_un; END IF;
  END LOOP;
  IF NOT ('unit' = ANY(v_list)) AND NOT ('kilo' = ANY(v_list)) AND NOT ('litre' = ANY(v_list)) THEN
    v_list := ARRAY['unit'] || v_list;
  ELSE
    v_list := ARRAY[v_bu] || array_remove(v_list, v_bu);
  END IF;

  v_fallback := CASE WHEN btrim(coalesce(p.price, '')) ~ '^[0-9]+(\.[0-9]+)?$' THEN btrim(p.price)::numeric ELSE 0 END;

  FOREACH v_un IN ARRAY v_list LOOP
    v_match := NULL;
    SELECT x INTO v_match FROM jsonb_array_elements(vs) WITH ORDINALITY AS e(x, i)
     WHERE x->>'u' = v_un ORDER BY i LIMIT 1;
    v_factor := 1;
    IF v_un IN ('carton', 'paquet', 'sac') AND v_match IS NOT NULL AND (v_match->>'qc')::numeric > 0 THEN
      v_factor := (v_match->>'qc')::numeric;
    END IF;

    v_price := 0;
    FOREACH t IN ARRAY v_order LOOP
      v_b := coalesce((v_base->>t)::numeric, 0);
      IF v_un = v_bu THEN
        v_tp := v_b;
      ELSIF v_match IS NOT NULL AND ((v_match->>'a')::numeric > 0 OR (v_match->>'b')::numeric > 0
            OR (v_match->>'c')::numeric > 0 OR (v_match->>'d')::numeric > 0 OR (v_match->>'e')::numeric > 0) THEN
        v_own := (v_match->>t)::numeric;
        -- Un carton de 2 pièces ou plus ne coûte jamais le prix d'une pièce
        IF v_factor > 1 AND v_own > 0 AND v_b > 0 AND v_own <= v_b THEN
          v_own := round(v_b * v_factor, 2);
        END IF;
        v_tp := v_own;
      ELSE
        v_tp := round(v_b * v_factor, 2);
      END IF;
      IF v_tp > 0 THEN v_price := v_tp; EXIT; END IF;
    END LOOP;
    IF NOT v_price > 0 THEN v_price := v_fallback; END IF;

    IF v_price > 0 THEN
      v_out := v_out || jsonb_build_object('unit', v_un, 'price', v_price,
                                           'pieces', CASE WHEN v_un IN ('carton','paquet','sac') THEN v_factor ELSE 1 END);
    END IF;
  END LOOP;
  RETURN v_out;
END $$;

-- Niveau de prix du client : A..E, 'E' par défaut (comme la page commande)
CREATE OR REPLACE FUNCTION public._cl_tier(t TEXT)
RETURNS TEXT LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE WHEN upper(btrim(coalesce(t, ''))) IN ('A','B','C','D','E') THEN upper(btrim(t)) ELSE 'E' END
$$;

-- ---------------------------------------------------------------------------
-- Page publique : catalogue
CREATE OR REPLACE FUNCTION public.client_link_catalog(p_token TEXT)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_link  client_order_links;
  v_client clients;
  v_tier  TEXT;
  v_org_name TEXT;
  v_products JSONB;
  v_categories JSONB;
BEGIN
  IF p_token IS NULL OR length(p_token) < 16 THEN RETURN NULL; END IF;
  SELECT * INTO v_link FROM client_order_links WHERE token = p_token;
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT * INTO v_client FROM clients WHERE id = v_link.client_id;
  IF NOT FOUND OR v_client.is_active IS FALSE THEN RETURN NULL; END IF;
  v_tier := _cl_tier(v_client.subscription_tier);

  UPDATE client_order_links SET last_opened_at = now() WHERE client_id = v_link.client_id;
  SELECT name INTO v_org_name FROM organizations WHERE id = v_client.organization_id;

  SELECT coalesce(jsonb_agg(x ORDER BY (x->>'in_stock')::boolean DESC, x->>'name_ar'), '[]'::jsonb)
    INTO v_products
    FROM (
      SELECT jsonb_build_object(
               'id', p.id,
               'name_ar', p.name_ar,
               'image_url', p.image_url,
               'category_id', p.category_id,
               'in_stock', coalesce(p.stock, 0) > 0 OR EXISTS (
                  SELECT 1 FROM product_variants v WHERE v.product_id = p.id AND v.is_active = TRUE AND coalesce(v.stock, 0) > 0),
               'units', _cl_product_units(p, v_tier)) AS x
        FROM products p
       WHERE p.organization_id = v_client.organization_id
         AND p.is_active = TRUE
         AND p.is_active_for_commercial IS DISTINCT FROM FALSE
    ) s
   WHERE jsonb_array_length(x->'units') > 0;

  SELECT coalesce(jsonb_agg(jsonb_build_object('id', c.id, 'name_ar', c.name_ar) ORDER BY c.name_ar), '[]'::jsonb)
    INTO v_categories
    FROM product_categories c
   WHERE c.organization_id = v_client.organization_id AND c.is_active = TRUE;

  RETURN jsonb_build_object(
    'client', jsonb_build_object('name', coalesce(nullif(v_client.company_name_ar, ''), v_client.contact_person_name), 'tier', v_tier),
    'shop_name', v_org_name,
    'categories', v_categories,
    'products', v_products);
END $$;

-- ---------------------------------------------------------------------------
-- Page publique : envoi de la commande
-- p_items : [{"product_id": uuid, "unit": "carton", "quantity": 2}, ...]
CREATE OR REPLACE FUNCTION public.client_link_place_order(p_token TEXT, p_items JSONB, p_note TEXT DEFAULT NULL)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_link   client_order_links;
  v_client clients;
  v_tier   TEXT;
  v_item   JSONB;
  v_pid    UUID;
  v_unit   TEXT;
  v_qty    NUMERIC;
  v_p      products;
  v_units  JSONB;
  v_u      JSONB;
  v_lines  JSONB := '[]'::jsonb;
  v_line   JSONB;
  v_total  NUMERIC := 0;
  v_order_id UUID;
  v_number TEXT;
  v_note   TEXT;
BEGIN
  IF p_token IS NULL OR length(p_token) < 16 THEN RAISE EXCEPTION 'lien invalide' USING ERRCODE = 'P0001'; END IF;
  SELECT * INTO v_link FROM client_order_links WHERE token = p_token FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'lien invalide' USING ERRCODE = 'P0001'; END IF;
  SELECT * INTO v_client FROM clients WHERE id = v_link.client_id;
  IF NOT FOUND OR v_client.is_active IS FALSE THEN RAISE EXCEPTION 'lien invalide' USING ERRCODE = 'P0001'; END IF;
  v_tier := _cl_tier(v_client.subscription_tier);

  -- Garde-fou : 5 commandes par 10 minutes au plus
  IF (SELECT count(*) FROM orders WHERE client_id = v_client.id AND source = 'client_link'
        AND created_at > now() - interval '10 minutes') >= 5 THEN
    RAISE EXCEPTION 'trop de commandes, réessayez plus tard' USING ERRCODE = 'P0001';
  END IF;

  IF p_items IS NULL OR jsonb_typeof(p_items) <> 'array' OR jsonb_array_length(p_items) = 0 THEN
    RAISE EXCEPTION 'panier vide' USING ERRCODE = 'P0001';
  END IF;
  IF jsonb_array_length(p_items) > 300 THEN
    RAISE EXCEPTION 'trop de lignes' USING ERRCODE = 'P0001';
  END IF;

  FOR v_item IN SELECT * FROM jsonb_array_elements(p_items) LOOP
    BEGIN
      v_pid := (v_item->>'product_id')::uuid;
      v_qty := (v_item->>'quantity')::numeric;
    EXCEPTION WHEN OTHERS THEN
      RAISE EXCEPTION 'ligne invalide' USING ERRCODE = 'P0001';
    END;
    v_unit := _cl_norm_unit(v_item->>'unit');
    IF v_qty IS NULL OR v_qty <= 0 OR v_qty > 100000 THEN CONTINUE; END IF;
    v_qty := CASE WHEN v_unit IN ('kilo', 'litre') THEN round(v_qty, 3) ELSE round(v_qty) END;
    IF v_qty <= 0 THEN CONTINUE; END IF;

    SELECT * INTO v_p FROM products
     WHERE id = v_pid AND organization_id = v_client.organization_id
       AND is_active = TRUE AND is_active_for_commercial IS DISTINCT FROM FALSE;
    IF NOT FOUND THEN RAISE EXCEPTION 'produit indisponible' USING ERRCODE = 'P0001'; END IF;

    v_units := _cl_product_units(v_p, v_tier);
    SELECT x INTO v_u FROM jsonb_array_elements(v_units) x WHERE x->>'unit' = v_unit LIMIT 1;
    IF v_u IS NULL THEN RAISE EXCEPTION 'prix indisponible' USING ERRCODE = 'P0001'; END IF;

    v_line := jsonb_build_object('product_id', v_p.id, 'name', v_p.name_ar, 'sku', v_p.sku,
                                 'unit', v_unit, 'quantity', v_qty,
                                 'price', (v_u->>'price')::numeric,
                                 'total', round(v_qty * (v_u->>'price')::numeric, 2));
    v_lines := v_lines || v_line;
    v_total := v_total + (v_line->>'total')::numeric;
  END LOOP;

  IF jsonb_array_length(v_lines) = 0 THEN RAISE EXCEPTION 'panier vide' USING ERRCODE = 'P0001'; END IF;

  v_note := nullif(btrim(left(coalesce(p_note, ''), 500)), '');
  v_number := 'ORD-' || (floor(extract(epoch FROM clock_timestamp()) * 1000))::bigint::text
              || lpad((floor(random() * 1000))::int::text, 3, '0');

  INSERT INTO orders (order_number, client_id, order_date, status, subtotal, tax_amount, discount_amount,
                      total_amount, source, notes, organization_id)
  VALUES (v_number, v_client.id, now(), 'pending', v_total, 0, 0, v_total, 'client_link',
          'رابط العميل' || coalesce(' — ' || v_note, ''), v_client.organization_id)
  RETURNING id INTO v_order_id;

  INSERT INTO order_items (order_id, product_id, quantity, unit_price, total_price, line_total,
                           unit_type, product_name_ar, product_sku, organization_id)
  SELECT v_order_id, (l->>'product_id')::uuid, (l->>'quantity')::numeric, (l->>'price')::numeric,
         (l->>'total')::numeric, (l->>'total')::numeric, l->>'unit', l->>'name', l->>'sku',
         v_client.organization_id
    FROM jsonb_array_elements(v_lines) l;

  UPDATE client_order_links SET last_order_at = now() WHERE client_id = v_client.id;

  RETURN jsonb_build_object('order_number', v_number, 'total', v_total, 'lines', jsonb_array_length(v_lines));
END $$;

-- ---------------------------------------------------------------------------
-- App : obtenir / régénérer / révoquer le lien d'un client de son organisation
CREATE OR REPLACE FUNCTION public.client_link_get(p_client_id UUID, p_regenerate BOOLEAN DEFAULT FALSE)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_org   UUID;
  v_token TEXT;
  v_link  client_order_links;
BEGIN
  SELECT organization_id INTO v_org FROM clients WHERE id = p_client_id;
  -- coalesce : sans organisation (lien public), current_org_id() est NULL -> refus
  IF NOT FOUND OR NOT coalesce(is_super_admin() OR v_org = current_org_id(), FALSE) THEN
    RAISE EXCEPTION 'client introuvable' USING ERRCODE = 'P0001';
  END IF;

  SELECT * INTO v_link FROM client_order_links WHERE client_id = p_client_id;
  IF FOUND AND NOT coalesce(p_regenerate, FALSE) THEN
    RETURN jsonb_build_object('token', v_link.token, 'created_at', v_link.created_at);
  END IF;

  -- 18 octets aléatoires -> 24 caractères base64 « url » (sans + / =)
  v_token := translate(encode(gen_random_bytes(18), 'base64'), '+/=', '-_');
  INSERT INTO client_order_links (client_id, organization_id, token, created_at)
  VALUES (p_client_id, v_org, v_token, now())
  ON CONFLICT (client_id) DO UPDATE
    SET token = EXCLUDED.token, created_at = EXCLUDED.created_at,
        organization_id = EXCLUDED.organization_id, last_opened_at = NULL
  RETURNING * INTO v_link;
  RETURN jsonb_build_object('token', v_link.token, 'created_at', v_link.created_at);
END $$;

CREATE OR REPLACE FUNCTION public.client_link_revoke(p_client_id UUID)
RETURNS BOOLEAN LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_org UUID;
BEGIN
  SELECT organization_id INTO v_org FROM clients WHERE id = p_client_id;
  -- coalesce : sans organisation (lien public), current_org_id() est NULL -> refus
  IF NOT FOUND OR NOT coalesce(is_super_admin() OR v_org = current_org_id(), FALSE) THEN
    RAISE EXCEPTION 'client introuvable' USING ERRCODE = 'P0001';
  END IF;
  DELETE FROM client_order_links WHERE client_id = p_client_id;
  RETURN FOUND;
END $$;

-- Droits : les fonctions internes ne sont pas appelables depuis l'API
REVOKE ALL ON FUNCTION public._cl_norm_unit(TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION public._cl_tier(TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION public._cl_product_units(public.products, TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.client_link_catalog(TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.client_link_place_order(TEXT, JSONB, TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.client_link_get(UUID, BOOLEAN) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.client_link_revoke(UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.client_link_catalog(TEXT) TO ba9alino_anon, ba9alino_admin;
GRANT EXECUTE ON FUNCTION public.client_link_place_order(TEXT, JSONB, TEXT) TO ba9alino_anon, ba9alino_admin;
GRANT EXECUTE ON FUNCTION public.client_link_get(UUID, BOOLEAN) TO ba9alino_anon, ba9alino_admin;
GRANT EXECUTE ON FUNCTION public.client_link_revoke(UUID) TO ba9alino_anon, ba9alino_admin;

COMMIT;
NOTIFY pgrst, 'reload schema';
