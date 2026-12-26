-- Paiement partiel ou total d'une avance / d'un crédit d'employé.
-- Un remboursement ('repayment') ou une retenue sur salaire ('salary_deduction')
-- peut désigner l'avance qu'il règle. Les lignes existantes ne changent pas :
-- sans lien, elles règlent les avances les plus anciennes (calcul de l'application).
BEGIN;

ALTER TABLE public.employee_transactions
  ADD COLUMN IF NOT EXISTS settles_transaction_id UUID
  REFERENCES public.employee_transactions(id);

CREATE INDEX IF NOT EXISTS idx_employee_transactions_settles
  ON public.employee_transactions(settles_transaction_id)
  WHERE settles_transaction_id IS NOT NULL;

-- Jamais plus que le montant de l'avance, même si deux postes paient en même temps
CREATE OR REPLACE FUNCTION public.check_employee_settlement()
RETURNS trigger LANGUAGE plpgsql SET search_path = public AS $$
DECLARE
  v_adv  employee_transactions;
  v_paid NUMERIC;
BEGIN
  IF NEW.settles_transaction_id IS NULL THEN RETURN NEW; END IF;
  SELECT * INTO v_adv FROM employee_transactions WHERE id = NEW.settles_transaction_id FOR UPDATE;
  IF NOT FOUND OR v_adv.transaction_type <> 'advance' OR v_adv.employee_id <> NEW.employee_id
     OR NEW.transaction_type NOT IN ('repayment', 'salary_deduction') OR NOT NEW.amount > 0 THEN
    RAISE EXCEPTION 'تسديد غير صالح';
  END IF;
  SELECT coalesce(sum(amount), 0) INTO v_paid FROM employee_transactions
   WHERE settles_transaction_id = v_adv.id AND id <> NEW.id;
  IF v_paid + NEW.amount > v_adv.amount + 0.005 THEN
    RAISE EXCEPTION 'المبلغ أكبر من الباقي (%)', round(v_adv.amount - v_paid, 2);
  END IF;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS trg_check_employee_settlement ON public.employee_transactions;
CREATE TRIGGER trg_check_employee_settlement
  BEFORE INSERT OR UPDATE OF amount, settles_transaction_id, employee_id, transaction_type
  ON public.employee_transactions
  FOR EACH ROW EXECUTE FUNCTION public.check_employee_settlement();

COMMIT;

NOTIFY pgrst, 'reload schema';
