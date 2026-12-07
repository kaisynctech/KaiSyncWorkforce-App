-- Fix (7 Dec 2026): "Undo cancel" / "Restart subscription" failed because billing_events.ref may not be empty.
-- Undo: supabase/maintenance/undo_20261207121000_billing_resume_fix.sql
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
  VALUES (p_company_id, CASE WHEN s.ended_at IS NOT NULL THEN 'resubscribed' ELSE 'cancel_undone' END, now()::text,
          jsonb_build_object('by', auth.uid()))
  ON CONFLICT DO NOTHING;
END $function$;
