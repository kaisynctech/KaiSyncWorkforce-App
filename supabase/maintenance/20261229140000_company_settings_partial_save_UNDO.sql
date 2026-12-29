-- UNDO of 20261229140000_company_settings_partial_save.sql: the live definition copied 29 Dec 2026 (md5 7a873c5559fb9a8942973942b0e5475f).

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
    timezone            = coalesce(EXCLUDED.timezone,            company_settings.timezone),
    currency            = coalesce(EXCLUDED.currency,            company_settings.currency),
    vat_rate            = coalesce(EXCLUDED.vat_rate,            company_settings.vat_rate),
    branding            = coalesce(EXCLUDED.branding,            company_settings.branding),
    logo_url            = coalesce(EXCLUDED.logo_url,            company_settings.logo_url),
    primary_color       = coalesce(EXCLUDED.primary_color,       company_settings.primary_color),
    secondary_color     = coalesce(EXCLUDED.secondary_color,     company_settings.secondary_color),
    payroll_preferences = coalesce(EXCLUDED.payroll_preferences, company_settings.payroll_preferences),
    leave_settings      = coalesce(EXCLUDED.leave_settings,      company_settings.leave_settings),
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
