-- Company settings: a save only changes the parts it sends (29 Dec 2026).
-- Bug: upsert_company_settings replaced every part on update, so saving Payroll settings (which sends only
-- payroll_preferences) wiped leave_settings and branding to {} and reset timezone / currency / VAT rate to the defaults
-- (Ironvale lost 18 leave settings on 23 Dec 2026, audit log). The first save (INSERT) is unchanged; access check,
-- lockout validation and audit are unchanged.
-- Undo: maintenance/20261229140000_company_settings_partial_save_UNDO.sql

CREATE OR REPLACE FUNCTION public.upsert_company_settings(p_company_id uuid, p_payload jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_row       public.company_settings%ROWTYPE;
  v_before    jsonb;
  v_sec       jsonb;
  v_threshold integer;
BEGIN
  IF NOT (public.is_company_owner(p_company_id) OR public.platform_is_admin()) THEN
    RAISE EXCEPTION 'Access denied';
  END IF;

  SELECT to_jsonb(cs) INTO v_before
  FROM company_settings cs
  WHERE cs.company_id = p_company_id;

  -- SR-8: Validate lockout_threshold if security_settings provided
  IF p_payload ? 'security_settings' THEN
    v_sec := p_payload->'security_settings';
    IF v_sec IS NOT NULL AND v_sec != 'null'::jsonb AND v_sec ? 'lockout_threshold' THEN
      v_threshold := (v_sec->>'lockout_threshold')::integer;
      IF v_threshold < 3 OR v_threshold > 10 THEN
        RAISE EXCEPTION 'lockout_threshold must be between 3 and 10 inclusive'
          USING ERRCODE = 'P0001';
      END IF;
    END IF;
  END IF;

  INSERT INTO public.company_settings (
    company_id, timezone, currency, vat_rate, branding, logo_url,
    primary_color, secondary_color, payroll_preferences, leave_settings,
    security_settings, updated_at
  ) VALUES (
    p_company_id,
    coalesce(p_payload->>'timezone', 'Africa/Johannesburg'),
    coalesce(p_payload->>'currency', 'ZAR'),
    coalesce((p_payload->>'vat_rate')::numeric, 15.00),
    coalesce(p_payload->'branding', '{}'::jsonb),
    p_payload->>'logo_url',
    p_payload->>'primary_color',
    p_payload->>'secondary_color',
    coalesce(p_payload->'payroll_preferences', '{}'::jsonb),
    coalesce(p_payload->'leave_settings', '{}'::jsonb),
    coalesce(
      CASE WHEN p_payload ? 'security_settings' AND p_payload->'security_settings' != 'null'::jsonb
           THEN p_payload->'security_settings' END,
      '{"lockout_threshold": 5, "portal_code_expiry_days": 365}'::jsonb
    ),
    now()
  )
  ON CONFLICT (company_id) DO UPDATE SET
    -- Only the parts that were sent change (29 Dec 2026). Before, saving Payroll settings alone also replaced
    -- leave settings and branding with {} and reset time zone, currency and VAT rate to the defaults.
    timezone            = CASE WHEN p_payload ? 'timezone'            THEN EXCLUDED.timezone            ELSE company_settings.timezone END,
    currency            = CASE WHEN p_payload ? 'currency'            THEN EXCLUDED.currency            ELSE company_settings.currency END,
    vat_rate            = CASE WHEN p_payload ? 'vat_rate'            THEN EXCLUDED.vat_rate            ELSE company_settings.vat_rate END,
    branding            = CASE WHEN p_payload ? 'branding'            THEN EXCLUDED.branding            ELSE company_settings.branding END,
    logo_url            = CASE WHEN p_payload ? 'logo_url'            THEN coalesce(EXCLUDED.logo_url, company_settings.logo_url) ELSE company_settings.logo_url END,
    primary_color       = CASE WHEN p_payload ? 'primary_color'       THEN coalesce(EXCLUDED.primary_color, company_settings.primary_color) ELSE company_settings.primary_color END,
    secondary_color     = CASE WHEN p_payload ? 'secondary_color'     THEN coalesce(EXCLUDED.secondary_color, company_settings.secondary_color) ELSE company_settings.secondary_color END,
    payroll_preferences = CASE WHEN p_payload ? 'payroll_preferences' THEN EXCLUDED.payroll_preferences ELSE company_settings.payroll_preferences END,
    leave_settings      = CASE WHEN p_payload ? 'leave_settings'      THEN EXCLUDED.leave_settings      ELSE company_settings.leave_settings END,
    security_settings   = CASE
                            WHEN p_payload ? 'security_settings'
                             AND p_payload->'security_settings' != 'null'::jsonb
                              THEN p_payload->'security_settings'
                            ELSE company_settings.security_settings
                          END,
    updated_at          = now()
  RETURNING * INTO v_row;

  BEGIN
    PERFORM write_audit_event(
      p_company_id,
      'company.settings_updated',
      'company_settings',
      p_company_id::text,
      v_before,
      to_jsonb(v_row)
    );
  EXCEPTION WHEN OTHERS THEN
    RAISE NOTICE 'audit_write_failed: % %', SQLSTATE, SQLERRM;
  END;

  RETURN to_jsonb(v_row);
END;
$function$;
