-- Cancel subscription (7 Dec 2026, Nyarie)
--  • The company owner cancels in Settings → Billing. No refund: access continues to the end of the period
--    already paid for (or the end of the free trial), and no new bills are made from the moment they cancel.
--  • They choose what happens to their data afterwards: deleted 90 days after access ends (default), or archived
--    for 2 years (free) and then deleted. They can undo the cancel, or come back later, and everything is as it was.
--  • When access ends the account becomes read-only (the same lock as an unpaid bill) and the saved card is switched off.
--    The subscription status itself is left alone, so every module can still be viewed and exported.
--  • Deleting is never automatic: the platform admin sees "due for deletion" and deletes by hand after checking.
-- Undo: supabase/maintenance/undo_20261207120000_billing_cancel.sql

ALTER TABLE public.saas_company_subscriptions
  ADD COLUMN IF NOT EXISTS cancel_requested_at timestamptz,
  ADD COLUMN IF NOT EXISTS cancel_at date,                -- last day of access
  ADD COLUMN IF NOT EXISTS cancel_data_choice text CHECK (cancel_data_choice IN ('delete', 'archive')),
  ADD COLUMN IF NOT EXISTS cancel_reason text,
  ADD COLUMN IF NOT EXISTS cancelled_by uuid,
  ADD COLUMN IF NOT EXISTS ended_at timestamptz,          -- access actually ended (account read-only)
  ADD COLUMN IF NOT EXISTS delete_after date;             -- from this day the data may be deleted

-- Who may cancel: the owner (or KaiSync's platform admin).
CREATE OR REPLACE FUNCTION public.billing_is_owner(p_company_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $function$
  SELECT public.platform_is_admin()
      OR EXISTS (SELECT 1 FROM public.companies c WHERE c.id = p_company_id AND c.owner_user_id = auth.uid())
      OR EXISTS (SELECT 1 FROM public.employees e WHERE e.company_id = p_company_id AND e.user_id = auth.uid()
                  AND coalesce(e.is_active, true) AND lower(coalesce(e.access_level, '')) = 'owner')
$function$;

-- The last day the company has already paid for (or the last day of its trial).
CREATE OR REPLACE FUNCTION public.billing_access_end(p_company_id uuid)
RETURNS date LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public' AS $function$
DECLARE s public.saas_company_subscriptions%ROWTYPE; v_today date := (now() AT TIME ZONE 'Africa/Johannesburg')::date;
  v_anchor date; p record;
BEGIN
  SELECT * INTO s FROM public.saas_company_subscriptions WHERE company_id = p_company_id;
  IF NOT FOUND THEN RETURN v_today; END IF;
  v_anchor := (s.trial_ends_at AT TIME ZONE 'Africa/Johannesburg')::date;
  IF v_anchor IS NULL THEN RETURN v_today; END IF;
  IF v_today < v_anchor THEN RETURN v_anchor - 1; END IF;                       -- still in the free trial
  IF s.billing_cycle = 'annual' AND s.annual_period_end IS NOT NULL AND s.annual_period_end >= v_today THEN
    RETURN s.annual_period_end;
  END IF;
  SELECT * INTO p FROM public.billing_period_for(v_anchor, v_today);
  RETURN p.period_end;
END $function$;

CREATE OR REPLACE FUNCTION public.billing_cancel(p_company_id uuid, p_data_choice text, p_reason text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $function$
DECLARE v_end date;
BEGIN
  IF auth.uid() IS NULL OR NOT public.billing_is_owner(p_company_id) THEN
    RAISE EXCEPTION 'Only the company owner can cancel the subscription.';
  END IF;
  IF p_data_choice NOT IN ('delete', 'archive') THEN RAISE EXCEPTION 'Please choose what happens to your data.'; END IF;
  IF EXISTS (SELECT 1 FROM public.saas_company_subscriptions WHERE company_id = p_company_id AND cancel_requested_at IS NOT NULL) THEN
    RAISE EXCEPTION 'The subscription is already cancelled.';
  END IF;
  v_end := public.billing_access_end(p_company_id);
  UPDATE public.saas_company_subscriptions
     SET cancel_requested_at = now(), cancel_at = v_end, cancel_data_choice = p_data_choice,
         cancel_reason = nullif(trim(coalesce(p_reason, '')), ''), cancelled_by = auth.uid(),
         pending_plan_id = NULL, pending_cycle = NULL, updated_at = now()
   WHERE company_id = p_company_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'No subscription found.'; END IF;
  INSERT INTO public.billing_events (company_id, kind, ref, detail)
  VALUES (p_company_id, 'cancel_requested', now()::text,
          jsonb_build_object('cancel_at', v_end, 'data', p_data_choice, 'reason', nullif(trim(coalesce(p_reason, '')), ''), 'by', auth.uid()))
  ON CONFLICT DO NOTHING;
  RETURN jsonb_build_object('cancel_at', v_end, 'data', p_data_choice);
END $function$;

-- Undo a cancel, or come back after access ended (before the data was deleted).
CREATE OR REPLACE FUNCTION public.billing_resume(p_company_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $function$
DECLARE s public.saas_company_subscriptions%ROWTYPE;
BEGIN
  IF auth.uid() IS NULL OR NOT public.billing_is_owner(p_company_id) THEN
    RAISE EXCEPTION 'Only the company owner can restart the subscription.';
  END IF;
  SELECT * INTO s FROM public.saas_company_subscriptions WHERE company_id = p_company_id FOR UPDATE;
  IF NOT FOUND OR s.cancel_requested_at IS NULL THEN RAISE EXCEPTION 'The subscription is not cancelled.'; END IF;
  UPDATE public.saas_company_subscriptions
     SET cancel_requested_at = NULL, cancel_at = NULL, cancel_data_choice = NULL, cancel_reason = NULL, cancelled_by = NULL,
         delete_after = NULL, ended_at = NULL, updated_at = now()
   WHERE id = s.id;
  IF s.ended_at IS NOT NULL THEN
    UPDATE public.companies SET billing_locked_at = NULL, billing_lock_reason = NULL
     WHERE id = p_company_id AND billing_lock_reason = 'Subscription cancelled';
  END IF;
  INSERT INTO public.billing_events (company_id, kind, ref, detail)
  VALUES (p_company_id, CASE WHEN s.ended_at IS NOT NULL THEN 'resubscribed' ELSE 'cancel_undone' END, NULL,
          jsonb_build_object('by', auth.uid()))
  ON CONFLICT DO NOTHING;
END $function$;

-- Daily: end access for companies whose last paid day has passed.
CREATE OR REPLACE FUNCTION public.billing_end_cancelled()
RETURNS int LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $function$
DECLARE r record; v_n int := 0; v_today date := (now() AT TIME ZONE 'Africa/Johannesburg')::date;
BEGIN
  FOR r IN SELECT * FROM public.saas_company_subscriptions
            WHERE cancel_requested_at IS NOT NULL AND ended_at IS NULL AND cancel_at < v_today FOR UPDATE
  LOOP
    UPDATE public.saas_company_subscriptions
       SET ended_at = now(),
           delete_after = CASE WHEN r.cancel_data_choice = 'archive' THEN (r.cancel_at + interval '2 years')::date ELSE r.cancel_at + 90 END,
           updated_at = now()
     WHERE id = r.id;
    UPDATE public.companies SET billing_locked_at = now(), billing_lock_reason = 'Subscription cancelled'
     WHERE id = r.company_id AND billing_locked_at IS NULL;
    UPDATE public.billing_payment_methods SET status = 'cancelled', ended_at = now()
     WHERE company_id = r.company_id AND status = 'active';
    INSERT INTO public.billing_events (company_id, kind, ref, detail)
    VALUES (r.company_id, 'access_ended', now()::text, jsonb_build_object('cancel_at', r.cancel_at, 'data', r.cancel_data_choice))
    ON CONFLICT DO NOTHING;
    v_n := v_n + 1;
  END LOOP;
  RETURN v_n;
END $function$;

-- No new bills once a company has cancelled.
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
    CONTINUE WHEN s.cancel_requested_at IS NOT NULL;   -- cancelled: no further charges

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

-- Paying an old bill must not reopen an account whose subscription has ended.
CREATE OR REPLACE FUNCTION public.billing_after_payment(p_company_id uuid)
 RETURNS void
 LANGUAGE sql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  UPDATE public.companies SET billing_locked_at = NULL, billing_lock_reason = NULL
   WHERE id = p_company_id AND billing_locked_at IS NOT NULL
     AND coalesce(billing_lock_reason, '') <> 'Subscription cancelled'
     AND NOT EXISTS (SELECT 1 FROM public.billing_bills b WHERE b.company_id = p_company_id AND b.status = 'open'
                     AND b.due_date <= (now() AT TIME ZONE 'Africa/Johannesburg')::date - 7)
$function$;

-- Settings → Billing: adds the cancel details and whether this person may cancel.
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
    'is_owner', public.billing_is_owner(c.id),
    'access_end', public.billing_access_end(c.id),
    'cancel', CASE WHEN s.cancel_requested_at IS NULL THEN NULL ELSE jsonb_build_object(
               'requested_at', s.cancel_requested_at, 'cancel_at', s.cancel_at, 'data', s.cancel_data_choice,
               'ended_at', s.ended_at, 'delete_after', s.delete_after) END,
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

-- Platform admin: adds the cancel and deletion dates.
CREATE OR REPLACE FUNCTION public.platform_billing_overview()
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
BEGIN
  IF NOT public.platform_is_admin() THEN RAISE EXCEPTION 'NOT_ALLOWED'; END IF;
  RETURN coalesce((SELECT jsonb_agg(x ORDER BY x.name) FROM (
    SELECT c.id, c.name, c.billing_enabled, c.billing_locked_at AS locked_at, c.billing_lock_reason AS lock_reason,
           s.subscription_status, s.trial_ends_at,
           s.cancel_requested_at, s.cancel_at, s.cancel_data_choice, s.cancel_reason, s.ended_at, s.delete_after,
           cs.monthly_charge,
           EXISTS (SELECT 1 FROM public.billing_payment_methods m WHERE m.company_id = c.id AND m.status = 'active') AS has_card,
           (SELECT coalesce(sum(b.amount), 0) FROM public.billing_bills b WHERE b.company_id = c.id AND b.status = 'open') AS owing,
           (SELECT min(b.due_date) FROM public.billing_bills b WHERE b.company_id = c.id AND b.status = 'open') AS oldest_due,
           (SELECT max(b.paid_at) FROM public.billing_bills b WHERE b.company_id = c.id AND b.status = 'paid') AS last_paid_at
    FROM public.companies c
    LEFT JOIN public.saas_company_subscriptions s ON s.company_id = c.id
    LEFT JOIN public.company_subscriptions cs ON cs.company_id = c.id) x), '[]'::jsonb);
END $function$;

REVOKE ALL ON FUNCTION public.billing_is_owner(uuid), public.billing_access_end(uuid), public.billing_cancel(uuid, text, text),
  public.billing_resume(uuid), public.billing_end_cancelled() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.billing_cancel(uuid, text, text), public.billing_resume(uuid) TO authenticated;
REVOKE ALL ON FUNCTION public.billing_is_owner(uuid), public.billing_access_end(uuid), public.billing_end_cancelled() FROM authenticated;

SELECT cron.schedule('billing-end-cancelled', '20 22 * * *', 'SELECT public.billing_end_cancelled()');
