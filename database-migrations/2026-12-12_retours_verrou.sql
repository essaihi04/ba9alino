-- Traçabilité des retours : verrouillage.
-- Les droits par défaut de la base donnaient aussi UPDATE / DELETE sur les
-- nouvelles tables. On les retire, et un trigger bloque en plus toute
-- modification ou suppression du journal, et toute suppression d'un retour
-- (un retour s'annule, il ne se supprime pas).
\set ON_ERROR_STOP on
BEGIN;

REVOKE DELETE         ON public.returns       FROM ba9alino_anon, ba9alino_admin;
REVOKE UPDATE, DELETE ON public.return_events FROM ba9alino_anon, ba9alino_admin;

CREATE OR REPLACE FUNCTION public.returns_block_change()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Traçabilité : % interdit sur %', TG_OP, TG_TABLE_NAME;
END $$;

DROP TRIGGER IF EXISTS trg_return_events_lock ON public.return_events;
CREATE TRIGGER trg_return_events_lock BEFORE UPDATE OR DELETE ON public.return_events
  FOR EACH ROW EXECUTE FUNCTION public.returns_block_change();

DROP TRIGGER IF EXISTS trg_returns_no_delete ON public.returns;
CREATE TRIGGER trg_returns_no_delete BEFORE DELETE ON public.returns
  FOR EACH ROW EXECUTE FUNCTION public.returns_block_change();

COMMIT;
NOTIFY pgrst, 'reload schema';
