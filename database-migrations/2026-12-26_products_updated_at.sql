-- Heure du dernier changement d'un produit ou d'une de ses unités de vente.
-- Lue toutes les 20 s par la caisse et la page Produits pour savoir s'il faut
-- recharger (src/lib/useCatalogSync.ts). Ne modifie aucune ligne existante.
CREATE OR REPLACE FUNCTION public.touch_catalog_updated_at()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.updated_at := clock_timestamp();
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS trg_touch_updated_at_ins ON public.products;
CREATE TRIGGER trg_touch_updated_at_ins BEFORE INSERT ON public.products
  FOR EACH ROW EXECUTE FUNCTION public.touch_catalog_updated_at();
DROP TRIGGER IF EXISTS trg_touch_updated_at ON public.products;
CREATE TRIGGER trg_touch_updated_at BEFORE UPDATE ON public.products
  FOR EACH ROW WHEN (OLD.* IS DISTINCT FROM NEW.*) EXECUTE FUNCTION public.touch_catalog_updated_at();

DROP TRIGGER IF EXISTS trg_touch_updated_at_ins ON public.product_variants;
CREATE TRIGGER trg_touch_updated_at_ins BEFORE INSERT ON public.product_variants
  FOR EACH ROW EXECUTE FUNCTION public.touch_catalog_updated_at();
DROP TRIGGER IF EXISTS trg_touch_updated_at ON public.product_variants;
CREATE TRIGGER trg_touch_updated_at BEFORE UPDATE ON public.product_variants
  FOR EACH ROW WHEN (OLD.* IS DISTINCT FROM NEW.*) EXECUTE FUNCTION public.touch_catalog_updated_at();
