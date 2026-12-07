-- Undo 20261207120000: remove Cancel subscription. Companies that already cancelled go back to normal billing.
-- A company already made read-only by a cancel stays read-only: lift it in Platform → PayFast billing if needed.
BEGIN;
SELECT cron.unschedule('billing-end-cancelled');
DROP FUNCTION IF EXISTS public.billing_end_cancelled();
DROP FUNCTION IF EXISTS public.billing_resume(uuid);
DROP FUNCTION IF EXISTS public.billing_cancel(uuid, text, text);
CREATE OR REPLACE FUNCTION public.billing_create_due_bills(p_mode text)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  r record; s public.saas_company_subscriptions%ROWTYPE; p record; v_plan public.saas_plans%ROWTYPE; k record;
  v_today date := (now() AT TIME ZONE 'Africa/Johannesburg')::date; v_n int := 0; v_sum jsonb; q jsonb;
  st public.billing_settings%ROWTYPE; v_extra numeric; v_amount numeric; v_override numeric; v_start date;
BEGIN
  SELECT * INTO st FROM public.billing_settings WHERE id;
  FOR r IN
    SELECT c.id, (sc.trial_ends_at AT TIME ZONE 'Africa/Johannesburg')::date anchor
      FROM public.companies c JOIN public.saas_company_subscriptions sc ON sc.company_id = c.id
     WHERE c.billing_enabled AND NOT coalesce(c.is_platform_home, false) AND sc.trial_ends_at IS NOT NULL
       AND (sc.trial_ends_at AT TIME ZONE 'Africa/Johannesburg')::date <= v_today
  LOOP
    SELECT * INTO p FROM public.billing_period_for(r.anchor, v_today);
    SELECT * INTO s FROM public.saas_company_subscriptions WHERE company_id = r.id FOR UPDATE;

    IF s.subscription_status = 'trialing' THEN
      v_plan := public.billing_effective_plan(r.id);
      UPDATE public.saas_company_subscriptions SET plan_id = v_plan.id, chosen_plan_id = NULL WHERE id = s.id;
    END IF;
    IF (s.pending_plan_id IS NOT NULL OR s.pending_cycle IS NOT NULL)
       AND (s.billing_cycle = 'monthly' OR s.annual_period_end IS NULL OR v_today > s.annual_period_end)
       AND NOT EXISTS (SELECT 1 FROM public.billing_bills b WHERE b.company_id = r.id AND b.period_start = p.period_start AND b.kind IN ('monthly', 'annual')) THEN
      UPDATE public.saas_company_subscriptions SET plan_id = coalesce(pending_plan_id, plan_id), billing_cycle = coalesce(pending_cycle, billing_cycle),
        pending_plan_id = NULL, pending_cycle = NULL,
        annual_period_start = CASE WHEN coalesce(pending_cycle, billing_cycle) = 'monthly' THEN NULL ELSE annual_period_start END,
        annual_period_end = CASE WHEN coalesce(pending_cycle, billing_cycle) = 'monthly' THEN NULL ELSE annual_period_end END
       WHERE id = s.id;
    END IF;
    SELECT * INTO s FROM public.saas_company_subscriptions WHERE company_id = r.id;

    v_sum := public.kaiflow_sync_company_subscription(r.id);
    CONTINUE WHEN coalesce((v_sum ->> 'billable')::boolean, true) = false;

    IF s.billing_cycle = 'monthly' THEN
      CONTINUE WHEN EXISTS (SELECT 1 FROM public.billing_bills b WHERE b.company_id = r.id AND b.period_start = p.period_start AND b.kind = 'monthly');
      v_amount := round(coalesce((v_sum ->> 'cycle_total')::numeric, 0), 2);
      CONTINUE WHEN v_amount <= 0;
      INSERT INTO public.billing_bills (company_id, period_start, period_end, amount, lines, plan_name, due_date, mode, kind, snapshot)
      VALUES (r.id, p.period_start, p.period_end, v_amount,
        coalesce(v_sum -> 'lines', '[]'::jsonb) || CASE WHEN (v_sum ->> 'vat')::numeric > 0 THEN jsonb_build_array(jsonb_build_object('description', 'VAT', 'amount', (v_sum ->> 'vat')::numeric)) ELSE '[]'::jsonb END,
        v_sum ->> 'plan_name', p.period_start, p_mode, 'monthly', v_sum)
      ON CONFLICT DO NOTHING;
      IF FOUND THEN v_n := v_n + 1; END IF;
    ELSIF s.annual_period_end IS NULL OR v_today > s.annual_period_end THEN
      v_start := coalesce(s.annual_period_end + 1, p.period_start);
      CONTINUE WHEN EXISTS (SELECT 1 FROM public.billing_bills b WHERE b.company_id = r.id AND b.period_start = v_start AND b.kind = 'annual');
      v_amount := round(coalesce((v_sum ->> 'cycle_total')::numeric, 0), 2);
      CONTINUE WHEN v_amount <= 0;
      INSERT INTO public.billing_bills (company_id, period_start, period_end, amount, lines, plan_name, due_date, mode, kind, snapshot)
      VALUES (r.id, v_start, (v_start + interval '1 year' - interval '1 day')::date, v_amount,
        (SELECT coalesce(jsonb_agg(jsonb_build_object('description', (l ->> 'description') || ' × 12 months', 'amount', (l ->> 'amount')::numeric * 12)), '[]'::jsonb)
           FROM jsonb_array_elements(v_sum -> 'lines') l)
        || jsonb_build_array(jsonb_build_object('description', v_sum ->> 'discount_label', 'amount', -(v_sum ->> 'discount')::numeric))
        || CASE WHEN (v_sum ->> 'vat')::numeric > 0 THEN jsonb_build_array(jsonb_build_object('description', 'VAT', 'amount', (v_sum ->> 'vat')::numeric)) ELSE '[]'::jsonb END,
        v_sum ->> 'plan_name', v_start, p_mode, 'annual', v_sum)
      ON CONFLICT DO NOTHING;
      IF FOUND THEN
        v_n := v_n + 1;
        UPDATE public.saas_company_subscriptions SET annual_period_start = v_start,
          annual_period_end = (v_start + interval '1 year' - interval '1 day')::date,
          annual_paid_amount = round((v_sum ->> 'cycle_subtotal')::numeric - (v_sum ->> 'discount')::numeric, 2),
          annual_base_monthly = (v_sum ->> 'monthly_charge')::numeric
         WHERE id = s.id;
      END IF;
    ELSE
      CONTINUE WHEN EXISTS (SELECT 1 FROM public.billing_bills b WHERE b.company_id = r.id AND b.period_start = p.period_start AND b.kind = 'extras');
      v_extra := (v_sum ->> 'monthly_charge')::numeric - coalesce(s.annual_base_monthly, (v_sum ->> 'monthly_charge')::numeric);
      CONTINUE WHEN v_extra <= 0;
      v_amount := round(v_extra * (1 - st.annual_discount), 2);
      IF st.vat_enabled THEN v_amount := v_amount + round(v_amount * st.vat_rate, 2); END IF;
      INSERT INTO public.billing_bills (company_id, period_start, period_end, amount, lines, plan_name, due_date, mode, kind, snapshot)
      VALUES (r.id, p.period_start, p.period_end, v_amount,
        jsonb_build_array(
          jsonb_build_object('description', 'Extras added since your annual bill (this month)', 'amount', v_extra),
          jsonb_build_object('description', format('Annual discount (%s%%)', round(st.annual_discount * 100)), 'amount', -round(v_extra * st.annual_discount, 2)))
        || CASE WHEN st.vat_enabled THEN jsonb_build_array(jsonb_build_object('description', 'VAT', 'amount', round(round(v_extra * (1 - st.annual_discount), 2) * st.vat_rate, 2))) ELSE '[]'::jsonb END,
        v_sum ->> 'plan_name', p.period_start, p_mode, 'extras', v_sum)
      ON CONFLICT DO NOTHING;
      IF FOUND THEN v_n := v_n + 1; END IF;
    END IF;

    UPDATE public.saas_company_subscriptions SET subscription_status = 'active', billing_status = 'active',
           next_billing_date = (p.period_end + 1), updated_at = now()
     WHERE company_id = r.id AND subscription_status = 'trialing';
  END LOOP;
  RETURN v_n;
END $function$;

CREATE OR REPLACE FUNCTION public.billing_after_payment(p_company_id uuid)
 RETURNS void
 LANGUAGE sql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  UPDATE public.companies SET billing_locked_at = NULL, billing_lock_reason = NULL
   WHERE id = p_company_id AND billing_locked_at IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM public.billing_bills b WHERE b.company_id = p_company_id AND b.status = 'open'
                     AND b.due_date <= (now() AT TIME ZONE 'Africa/Johannesburg')::date - 7)
$function$;

CREATE OR REPLACE FUNCTION public.billing_overview(p_company_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE v jsonb;
BEGIN
  IF NOT public.billing_can_manage(p_company_id) THEN RAISE EXCEPTION 'NOT_ALLOWED'; END IF;
  SELECT jsonb_build_object(
    'billing_enabled', c.billing_enabled,
    'locked_at', c.billing_locked_at,
    'lock_reason', c.billing_lock_reason,
    'trial_ends_at', s.trial_ends_at,
    'subscription_status', s.subscription_status,
    'card', (SELECT jsonb_build_object('added_at', m.created_at, 'added_by', m.added_by_name, 'mode', m.mode)
             FROM public.billing_payment_methods m WHERE m.company_id = c.id AND m.status = 'active' LIMIT 1),
    'open_bills', coalesce((SELECT jsonb_agg(jsonb_build_object('id', b.id, 'number', b.bill_number, 'amount', b.amount,
               'period_start', b.period_start, 'period_end', b.period_end, 'due_date', b.due_date,
               'last_error', b.last_error, 'attempts', b.charge_attempts) ORDER BY b.due_date)
             FROM public.billing_bills b WHERE b.company_id = c.id AND b.status = 'open'), '[]'::jsonb),
    'history', coalesce((SELECT jsonb_agg(x ORDER BY x.period_start DESC) FROM (
             SELECT b.id, b.bill_number AS number, b.amount, b.period_start, b.period_end, b.status, b.paid_at, b.paid_via, b.lines, b.plan_name
             FROM public.billing_bills b WHERE b.company_id = c.id AND b.status <> 'void'
             ORDER BY b.period_start DESC LIMIT 24) x), '[]'::jsonb))
  INTO v
  FROM public.companies c LEFT JOIN public.saas_company_subscriptions s ON s.company_id = c.id
  WHERE c.id = p_company_id;
  RETURN v;
END $function$;

CREATE OR REPLACE FUNCTION public.platform_billing_overview()
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
BEGIN
  IF NOT public.platform_is_admin() THEN RAISE EXCEPTION 'NOT_ALLOWED'; END IF;
  RETURN coalesce((SELECT jsonb_agg(x ORDER BY x.name) FROM (
    SELECT c.id, c.name, c.billing_enabled, c.billing_locked_at AS locked_at, s.subscription_status, s.trial_ends_at,
           cs.monthly_charge,
           EXISTS (SELECT 1 FROM public.billing_payment_methods m WHERE m.company_id = c.id AND m.status = 'active') AS has_card,
           (SELECT coalesce(sum(b.amount), 0) FROM public.billing_bills b WHERE b.company_id = c.id AND b.status = 'open') AS owing,
           (SELECT min(b.due_date) FROM public.billing_bills b WHERE b.company_id = c.id AND b.status = 'open') AS oldest_due,
           (SELECT max(b.paid_at) FROM public.billing_bills b WHERE b.company_id = c.id AND b.status = 'paid') AS last_paid_at
    FROM public.companies c
    LEFT JOIN public.saas_company_subscriptions s ON s.company_id = c.id
    LEFT JOIN public.company_subscriptions cs ON cs.company_id = c.id) x), '[]'::jsonb);
END $function$;

DROP FUNCTION IF EXISTS public.billing_access_end(uuid);
DROP FUNCTION IF EXISTS public.billing_is_owner(uuid);
ALTER TABLE public.saas_company_subscriptions
  DROP COLUMN IF EXISTS cancel_requested_at, DROP COLUMN IF EXISTS cancel_at, DROP COLUMN IF EXISTS cancel_data_choice,
  DROP COLUMN IF EXISTS cancel_reason, DROP COLUMN IF EXISTS cancelled_by, DROP COLUMN IF EXISTS ended_at, DROP COLUMN IF EXISTS delete_after;
DELETE FROM supabase_migrations.schema_migrations WHERE version = '20261207120000';
COMMIT;
