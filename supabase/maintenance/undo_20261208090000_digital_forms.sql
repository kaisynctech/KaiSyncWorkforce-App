-- UNDO for 20261208090000_digital_forms.
-- Removes the Daily PPE check / Toolbox talk forms (and everything filled in on them), the new functions,
-- the reminders table and the new columns, and puts the old access rules and old submit function back.
BEGIN;

DROP FUNCTION IF EXISTS public.employee_forms_home(uuid, uuid, text);
DROP FUNCTION IF EXISTS public.hr_register_signoff(uuid, text, text);
DROP FUNCTION IF EXISTS public.employee_register_send(uuid, uuid, text, uuid);
DROP FUNCTION IF EXISTS public.employee_register_sign(uuid, uuid, text, uuid, text, text);
DROP FUNCTION IF EXISTS public.employee_register_remove(uuid, uuid, text, uuid, text);
DROP FUNCTION IF EXISTS public.employee_register_add(uuid, uuid, text, uuid, uuid, jsonb);
DROP FUNCTION IF EXISTS public.employee_register_people(uuid, uuid, text, uuid);
DROP FUNCTION IF EXISTS public.employee_register_start(uuid, uuid, text, uuid, text, text);
DROP FUNCTION IF EXISTS public.hr_remind_daily_check(uuid, uuid[]);
DROP FUNCTION IF EXISTS public.hr_verify_daily_check(uuid, jsonb, text, text);
DROP FUNCTION IF EXISTS public.employee_verify_daily_check(uuid, uuid, text, uuid, jsonb, text, text);
DROP FUNCTION IF EXISTS public._verify_daily_check(uuid, jsonb, text, text, uuid, uuid, text);
DROP FUNCTION IF EXISTS public.employee_get_form(uuid, uuid, text, uuid);
DROP FUNCTION IF EXISTS public.employee_team_daily_checks(uuid, uuid, text, date);
DROP FUNCTION IF EXISTS public.employee_submit_daily_check(uuid, uuid, text, uuid, jsonb, text);
DROP FUNCTION IF EXISTS public.employee_daily_check_today(uuid, uuid, text);
DROP FUNCTION IF EXISTS public._daily_check_failed(jsonb, jsonb);
DROP FUNCTION IF EXISTS public._form_signature_ok(text);
DROP FUNCTION IF EXISTS public._form_first_in(uuid, uuid, date);
DROP FUNCTION IF EXISTS public._form_prefill(uuid, uuid);
DROP FUNCTION IF EXISTS public._form_today(uuid);

DELETE FROM public.app_notifications WHERE type IN ('ppe_to_verify', 'ppe_failed', 'ppe_not_cleared', 'ppe_check_reminder', 'toolbox_talk_sign', 'toolbox_talk_signoff');
DROP TABLE IF EXISTS public.workflow_form_reminders;
DELETE FROM public.workflow_form_submissions s USING public.workflow_form_templates t
 WHERE t.id = s.template_id AND t.kind IN ('daily_check', 'register');
DELETE FROM public.workflow_form_templates WHERE kind IN ('daily_check', 'register');

DROP POLICY IF EXISTS workflow_form_submissions_office ON public.workflow_form_submissions;
CREATE POLICY workflow_form_submissions_all ON public.workflow_form_submissions
  FOR ALL USING (company_id = ANY (user_company_ids())) WITH CHECK (company_id = ANY (user_company_ids()));
DROP POLICY IF EXISTS workflow_form_templates_read ON public.workflow_form_templates;
DROP POLICY IF EXISTS workflow_form_templates_office ON public.workflow_form_templates;
CREATE POLICY workflow_form_templates_all ON public.workflow_form_templates
  FOR ALL USING (company_id = ANY (user_company_ids())) WITH CHECK (company_id = ANY (user_company_ids()));
DROP FUNCTION IF EXISTS public._office_company_ids();

DROP INDEX IF EXISTS public.workflow_form_submissions_one_check_a_day;
DROP INDEX IF EXISTS public.workflow_form_submissions_day_idx;
ALTER TABLE public.workflow_form_submissions DROP CONSTRAINT IF EXISTS workflow_form_submissions_status_chk;
ALTER TABLE public.workflow_form_submissions
  DROP COLUMN IF EXISTS form_date, DROP COLUMN IF EXISTS status, DROP COLUMN IF EXISTS failed_items,
  DROP COLUMN IF EXISTS verification, DROP COLUMN IF EXISTS verified_at, DROP COLUMN IF EXISTS verified_by_employee,
  DROP COLUMN IF EXISTS verified_by_user, DROP COLUMN IF EXISTS signoff, DROP COLUMN IF EXISTS signed_off_at,
  DROP COLUMN IF EXISTS updated_at;
ALTER TABLE public.workflow_form_templates DROP CONSTRAINT IF EXISTS workflow_form_templates_kind_chk;
ALTER TABLE public.workflow_form_templates DROP COLUMN IF EXISTS kind, DROP COLUMN IF EXISTS config;

CREATE OR REPLACE FUNCTION public.employee_submit_workflow_form(p_company_id uuid, p_employee_id uuid, p_template_id uuid, p_data jsonb, p_job_id uuid DEFAULT NULL::uuid, p_site_id uuid DEFAULT NULL::uuid, p_session_token text DEFAULT NULL::text)
 RETURNS workflow_form_submissions
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
 SET row_security TO 'off'
AS $function$
declare
  v_row public.workflow_form_submissions;
begin
  PERFORM public._assert_worker_access(p_company_id, p_employee_id, p_session_token);

  if not public._employee_valid(p_company_id, p_employee_id) then
    raise exception 'invalid employee';
  end if;

  if not exists (
    select 1 from public.workflow_form_templates t
    where t.id = p_template_id and t.company_id = p_company_id and coalesce(t.is_active, true)
  ) then
    raise exception 'template not found';
  end if;

  insert into public.workflow_form_submissions (
    company_id, template_id, submitted_by, job_id, site_id, data, submitted_at
  ) values (
    p_company_id, p_template_id, p_employee_id, p_job_id, p_site_id,
    coalesce(p_data, '{}'::jsonb), now()
  )
  returning * into v_row;

  return v_row;
end;
$function$;

DELETE FROM supabase_migrations.schema_migrations WHERE version = '20261208090000';
COMMIT;
