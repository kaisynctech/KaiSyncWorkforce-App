-- Sunday and public holiday work pay (BCEA s16, s18) – 23 Dec 2026.
--
-- 1. Per-employee rule: company setting (default), senior manager (BCEA s6(1)), or a bargaining
--    council / sectoral agreement with its own rates.
-- 2. payroll_pay_records: a record on each payslip of what KaiSync worked out as the legal minimum,
--    what HR changed, the reason, and the approval. Rows are only ever added: nobody can change or
--    remove them (only when the whole company is deleted).
-- 3. A payslip that pays less than the legal minimum for a Sunday / public holiday without a recorded
--    reason can't be approved.
--
-- 4. payment_approvals.sunday_holiday holds the days, written by the payroll function (when payslips are
--    made or updated) and by the payslip screen (through the same function):
--   {total, hours, by, days: [{date, kind, name, hours, rule, legal, suggested, paid, overridden, reason, detail}]}
-- Undo: maintenance/undo_20261223130000_sunday_holiday_pay.sql

BEGIN;

-- 1. Employee rule ---------------------------------------------------------------------------
ALTER TABLE public.employees
  ADD COLUMN IF NOT EXISTS sunday_holiday_rule text NOT NULL DEFAULT 'company',
  ADD COLUMN IF NOT EXISTS sunday_holiday_agreement text,
  ADD COLUMN IF NOT EXISTS sunday_holiday_agreement_sunday numeric(6,2),
  ADD COLUMN IF NOT EXISTS sunday_holiday_agreement_holiday numeric(6,2);

ALTER TABLE public.employees DROP CONSTRAINT IF EXISTS employees_sunday_holiday_rule_check;
ALTER TABLE public.employees ADD CONSTRAINT employees_sunday_holiday_rule_check
  CHECK (sunday_holiday_rule IN ('company', 'senior_manager', 'agreement'));
ALTER TABLE public.employees DROP CONSTRAINT IF EXISTS employees_sunday_holiday_agreement_rates_check;
ALTER TABLE public.employees ADD CONSTRAINT employees_sunday_holiday_agreement_rates_check
  CHECK (
    (sunday_holiday_agreement_sunday IS NULL OR sunday_holiday_agreement_sunday BETWEEN 0 AND 5)
    AND (sunday_holiday_agreement_holiday IS NULL OR sunday_holiday_agreement_holiday BETWEEN 0 AND 5)
  );

COMMENT ON COLUMN public.employees.sunday_holiday_rule IS
  'Sunday / public holiday pay: company (company setting, law by default), senior_manager (BCEA s6(1)), agreement (bargaining council / sectoral agreement rates).';

-- HR sets the rule on the employee's profile. The change is written to the company audit log, because it
-- changes what the law requires for that person.
CREATE OR REPLACE FUNCTION public.hr_set_employee_sunday_holiday(
  p_employee_id uuid, p_rule text, p_agreement text, p_sunday numeric, p_holiday numeric)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_company uuid;
  v_before jsonb;
  v_rule text := coalesce(nullif(trim(p_rule), ''), 'company');
BEGIN
  SELECT company_id, jsonb_build_object('rule', sunday_holiday_rule, 'agreement', sunday_holiday_agreement,
         'sunday', sunday_holiday_agreement_sunday, 'holiday', sunday_holiday_agreement_holiday)
    INTO v_company, v_before FROM public.employees WHERE id = p_employee_id;
  IF v_company IS NULL THEN RAISE EXCEPTION 'NOT_FOUND'; END IF;
  IF auth.uid() IS NULL OR NOT public.role_is_hr_or_above(public.get_my_role(v_company)) THEN RAISE EXCEPTION 'NOT_ALLOWED'; END IF;
  IF v_rule NOT IN ('company', 'senior_manager', 'agreement') THEN RAISE EXCEPTION 'BAD_RULE'; END IF;
  IF v_rule = 'agreement' AND (coalesce(trim(p_agreement), '') = '' OR p_sunday IS NULL OR p_holiday IS NULL) THEN
    RAISE EXCEPTION 'AGREEMENT_DETAILS: give the agreement name and its Sunday and public holiday rates';
  END IF;
  UPDATE public.employees SET
    sunday_holiday_rule = v_rule,
    sunday_holiday_agreement = CASE WHEN v_rule = 'agreement' THEN trim(p_agreement) END,
    sunday_holiday_agreement_sunday = CASE WHEN v_rule = 'agreement' THEN p_sunday END,
    sunday_holiday_agreement_holiday = CASE WHEN v_rule = 'agreement' THEN p_holiday END
  WHERE id = p_employee_id;
  BEGIN
    PERFORM public.write_audit_event(v_company, 'employee.sunday_holiday_rule', 'employee', p_employee_id::text, v_before,
      jsonb_build_object('rule', v_rule, 'agreement', p_agreement, 'sunday', p_sunday, 'holiday', p_holiday), '{}'::jsonb);
  EXCEPTION WHEN OTHERS THEN RAISE NOTICE 'audit_write_failed: % %', SQLSTATE, SQLERRM;
  END;
END $$;

REVOKE ALL ON FUNCTION public.hr_set_employee_sunday_holiday(uuid, text, text, numeric, numeric) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.hr_set_employee_sunday_holiday(uuid, text, text, numeric, numeric) TO authenticated;

-- Days on each payslip ----------------------------------------------------------------------
ALTER TABLE public.payment_approvals ADD COLUMN IF NOT EXISTS sunday_holiday jsonb;
COMMENT ON COLUMN public.payment_approvals.sunday_holiday IS
  'Sunday / public holiday work on this payslip (BCEA s16, s18): legal minimum, amount paid, HR changes and reasons per day. Pay is inside overtime_pay.';

-- 2. Pay record ------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.payroll_pay_records (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  payment_approval_id uuid REFERENCES public.payment_approvals(id) ON DELETE SET NULL,
  employee_id uuid,
  period_start date,
  topic text NOT NULL DEFAULT 'sunday_holiday',
  day date,
  event text NOT NULL,
  actor_user_id uuid,
  actor text NOT NULL,
  message text NOT NULL,
  legal numeric(12,2),
  paid numeric(12,2),
  reason text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS payroll_pay_records_payslip_idx ON public.payroll_pay_records (payment_approval_id, created_at);
CREATE INDEX IF NOT EXISTS payroll_pay_records_company_idx ON public.payroll_pay_records (company_id, created_at);

ALTER TABLE public.payroll_pay_records ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS payroll_pay_records_select ON public.payroll_pay_records;
CREATE POLICY payroll_pay_records_select ON public.payroll_pay_records
  FOR SELECT USING (company_id = ANY (public.user_company_ids()) AND public.role_is_hr_or_above(public.get_my_role(company_id)));
-- No insert / update / delete policies: only the database itself writes records.
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.payroll_pay_records FROM anon, authenticated;
GRANT SELECT ON public.payroll_pay_records TO authenticated;

-- Records can't be changed or removed by anyone. Removal is allowed only when the company itself is gone.
CREATE OR REPLACE FUNCTION public._payroll_pay_records_locked()
RETURNS trigger LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    -- The only change allowed: unlinking from a deleted payslip (ON DELETE SET NULL).
    IF NEW.payment_approval_id IS NULL AND OLD.payment_approval_id IS NOT NULL
       AND (to_jsonb(NEW) - 'payment_approval_id') = (to_jsonb(OLD) - 'payment_approval_id') THEN
      RETURN NEW;
    END IF;
    RAISE EXCEPTION 'Pay records can''t be changed' USING ERRCODE = 'P0001';
  END IF;
  IF EXISTS (SELECT 1 FROM public.companies c WHERE c.id = OLD.company_id) THEN
    RAISE EXCEPTION 'Pay records can''t be removed' USING ERRCODE = 'P0001';
  END IF;
  RETURN OLD;
END $$;

DROP TRIGGER IF EXISTS trg_payroll_pay_records_locked ON public.payroll_pay_records;
CREATE TRIGGER trg_payroll_pay_records_locked
  BEFORE UPDATE OR DELETE ON public.payroll_pay_records
  FOR EACH ROW EXECUTE FUNCTION public._payroll_pay_records_locked();

-- Who made a change: their name in this company and their role; KaiSync when nobody is signed in.
CREATE OR REPLACE FUNCTION public._pay_record_actor(p_company_id uuid, p_uid uuid)
RETURNS text LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_uid uuid := p_uid;
  v_name text;
  v_role text;
BEGIN
  IF v_uid IS NULL THEN RETURN 'KaiSync'; END IF;
  SELECT nullif(trim(concat_ws(' ', e.name, e.surname)), '') INTO v_name
    FROM public.employees e WHERE e.user_id = v_uid AND e.company_id = p_company_id LIMIT 1;
  IF v_uid = auth.uid() THEN
    BEGIN
      v_role := public.get_my_role(p_company_id);
    EXCEPTION WHEN OTHERS THEN v_role := NULL;
    END;
  END IF;
  RETURN coalesce(v_name, 'User') || CASE WHEN v_role IS NOT NULL AND v_role <> '' THEN ' (' || v_role || ')' ELSE '' END;
END $$;

CREATE OR REPLACE FUNCTION public._pay_record_money(n numeric)
RETURNS text LANGUAGE sql IMMUTABLE AS $$ SELECT 'R' || to_char(coalesce(n, 0), 'FM999999990.00') $$;

-- Writes records when the Sunday / public holiday days on a payslip change.
CREATE OR REPLACE FUNCTION public._payroll_sunday_holiday_records()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_new jsonb := coalesce(NEW.sunday_holiday -> 'days', '[]'::jsonb);
  v_old jsonb := CASE WHEN TG_OP = 'UPDATE' THEN coalesce(OLD.sunday_holiday -> 'days', '[]'::jsonb) ELSE '[]'::jsonb END;
  d jsonb;
  o jsonb;
  v_actor text;
  v_day date;
  v_label text;
  v_legal numeric;
  v_paid numeric;
  v_below int;
  v_count int;
  -- Payslip edits are saved by the payroll function, which stamps the signed-in user as 'by'.
  v_by text := NEW.sunday_holiday ->> 'by';
  v_uid uuid := coalesce(auth.uid(), CASE WHEN v_by ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN v_by::uuid END);
BEGIN
  IF jsonb_typeof(v_new) <> 'array' THEN v_new := '[]'::jsonb; END IF;
  IF jsonb_typeof(v_old) <> 'array' THEN v_old := '[]'::jsonb; END IF;

  IF v_new IS DISTINCT FROM v_old THEN
    v_actor := public._pay_record_actor(NEW.company_id, v_uid);

    FOR d IN SELECT value FROM jsonb_array_elements(v_new) LOOP
      v_day := (d ->> 'date')::date;
      v_label := to_char(v_day, 'Dy DD Mon');
      v_legal := round(coalesce((d ->> 'legal')::numeric, 0), 2);
      v_paid := round(coalesce((d ->> 'paid')::numeric, 0), 2);
      SELECT value INTO o FROM jsonb_array_elements(v_old) WHERE value ->> 'date' = d ->> 'date' LIMIT 1;

      -- KaiSync's working-out (new day, or the legal amount / rule changed).
      IF o IS NULL
         OR round(coalesce((o ->> 'legal')::numeric, 0), 2) <> v_legal
         OR coalesce(o ->> 'rule', '') <> coalesce(d ->> 'rule', '') THEN
        INSERT INTO public.payroll_pay_records (company_id, payment_approval_id, employee_id, period_start, day, event, actor, message, legal, paid)
        VALUES (NEW.company_id, NEW.id, NEW.employee_id, NEW.period_start, v_day, 'worked_out', 'KaiSync',
          format('Worked out %s (%s): legal minimum %s on top of normal pay (%s), %s h worked',
            v_label, coalesce(nullif(d ->> 'name', ''), CASE WHEN d ->> 'kind' = 'sunday' THEN 'Sunday' ELSE 'public holiday' END),
            public._pay_record_money(v_legal), coalesce(nullif(d ->> 'rule', ''), 'BCEA'), coalesce(d ->> 'hours', '0')),
          v_legal, v_paid);
      END IF;

      -- HR changed the amount, or put it back.
      IF coalesce((d ->> 'overridden')::boolean, false) THEN
        IF o IS NULL OR NOT coalesce((o ->> 'overridden')::boolean, false)
           OR round(coalesce((o ->> 'paid')::numeric, 0), 2) <> v_paid THEN
          INSERT INTO public.payroll_pay_records (company_id, payment_approval_id, employee_id, period_start, day, event, actor_user_id, actor, message, legal, paid)
          VALUES (NEW.company_id, NEW.id, NEW.employee_id, NEW.period_start, v_day, 'changed', v_uid, v_actor,
            format('Changed %s to %s', v_label, public._pay_record_money(v_paid))
              || CASE WHEN v_paid + 0.004 < v_legal
                   THEN format('. KaiSync warned: %s below the legal minimum of %s', public._pay_record_money(v_legal - v_paid), public._pay_record_money(v_legal))
                   ELSE '' END,
            v_legal, v_paid);
        END IF;
      ELSIF o IS NOT NULL AND coalesce((o ->> 'overridden')::boolean, false) THEN
        INSERT INTO public.payroll_pay_records (company_id, payment_approval_id, employee_id, period_start, day, event, actor_user_id, actor, message, legal, paid)
        VALUES (NEW.company_id, NEW.id, NEW.employee_id, NEW.period_start, v_day, 'changed', v_uid, v_actor,
          format('Put %s back to KaiSync''s amount %s', v_label, public._pay_record_money(v_paid)), v_legal, v_paid);
      END IF;

      -- Reason for paying less.
      IF coalesce(nullif(trim(d ->> 'reason'), ''), '') <> ''
         AND (o IS NULL OR coalesce(o ->> 'reason', '') <> coalesce(d ->> 'reason', '') OR coalesce(o ->> 'detail', '') <> coalesce(d ->> 'detail', '')) THEN
        INSERT INTO public.payroll_pay_records (company_id, payment_approval_id, employee_id, period_start, day, event, actor_user_id, actor, message, legal, paid, reason)
        VALUES (NEW.company_id, NEW.id, NEW.employee_id, NEW.period_start, v_day, 'reason', v_uid, v_actor,
          format('Reason for %s: "%s"%s', v_label, trim(d ->> 'reason'),
            CASE WHEN coalesce(trim(d ->> 'detail'), '') <> '' THEN ' – ' || trim(d ->> 'detail') ELSE '' END),
          v_legal, v_paid, trim(d ->> 'reason'));
      END IF;
    END LOOP;

    -- Days no longer on the payslip (clock-ins changed).
    FOR o IN SELECT value FROM jsonb_array_elements(v_old) LOOP
      IF NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v_new) WHERE value ->> 'date' = o ->> 'date') THEN
        INSERT INTO public.payroll_pay_records (company_id, payment_approval_id, employee_id, period_start, day, event, actor, message, legal, paid)
        VALUES (NEW.company_id, NEW.id, NEW.employee_id, NEW.period_start, (o ->> 'date')::date, 'removed', 'KaiSync',
          format('%s is no longer a Sunday / public holiday worked on this payslip (clock-ins changed)', to_char((o ->> 'date')::date, 'Dy DD Mon')),
          round(coalesce((o ->> 'legal')::numeric, 0), 2), 0);
      END IF;
    END LOOP;
  END IF;

  -- Approval.
  IF TG_OP = 'UPDATE' AND NEW.status IN ('approved', 'paid') AND coalesce(OLD.status, '') NOT IN ('approved', 'paid')
     AND jsonb_array_length(v_new) > 0 THEN
    SELECT count(*), count(*) FILTER (WHERE round(coalesce((value ->> 'paid')::numeric, 0), 2) + 0.004 < round(coalesce((value ->> 'legal')::numeric, 0), 2))
      INTO v_count, v_below
      FROM jsonb_array_elements(v_new);
    INSERT INTO public.payroll_pay_records (company_id, payment_approval_id, employee_id, period_start, event, actor_user_id, actor, message)
    VALUES (NEW.company_id, NEW.id, NEW.employee_id, NEW.period_start, 'approved', auth.uid(), public._pay_record_actor(NEW.company_id, auth.uid()),
      format('Approved the payslip with %s Sunday / public holiday day(s)', v_count)
        || CASE WHEN v_below > 0 THEN format('; %s paid below the legal minimum (reason recorded)', v_below) ELSE ', all at or above the legal minimum' END);
  END IF;

  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS trg_payroll_sunday_holiday_records ON public.payment_approvals;
CREATE TRIGGER trg_payroll_sunday_holiday_records
  AFTER INSERT OR UPDATE OF sunday_holiday, status ON public.payment_approvals
  FOR EACH ROW EXECUTE FUNCTION public._payroll_sunday_holiday_records();

-- 3. No approval below the legal minimum without a reason -------------------------------------
CREATE OR REPLACE FUNCTION public._payroll_sunday_holiday_approval_check()
RETURNS trigger LANGUAGE plpgsql SET search_path = public AS $$
DECLARE
  v_days jsonb := coalesce(NEW.sunday_holiday -> 'days', '[]'::jsonb);
  v_bad text;
BEGIN
  IF NEW.status IN ('approved', 'paid') AND coalesce(OLD.status, '') NOT IN ('approved', 'paid')
     AND jsonb_typeof(v_days) = 'array' THEN
    SELECT string_agg(to_char((value ->> 'date')::date, 'DD Mon'), ', ') INTO v_bad
      FROM jsonb_array_elements(v_days)
     WHERE round(coalesce((value ->> 'paid')::numeric, 0), 2) + 0.004 < round(coalesce((value ->> 'legal')::numeric, 0), 2)
       AND coalesce(trim(value ->> 'reason'), '') = '';
    IF v_bad IS NOT NULL THEN
      RAISE EXCEPTION 'SUNDAY_HOLIDAY_BELOW_LAW: Sunday / public holiday pay is below the legal minimum on % with no reason. Open the payslip and use the legal amount or record a reason.', v_bad
        USING ERRCODE = 'P0001';
    END IF;
  END IF;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS trg_payroll_sunday_holiday_approval_check ON public.payment_approvals;
CREATE TRIGGER trg_payroll_sunday_holiday_approval_check
  BEFORE UPDATE OF status ON public.payment_approvals
  FOR EACH ROW EXECUTE FUNCTION public._payroll_sunday_holiday_approval_check();

COMMIT;
