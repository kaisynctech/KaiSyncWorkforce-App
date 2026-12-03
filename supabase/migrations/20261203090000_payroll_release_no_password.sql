-- Payroll release without re-entering the password (3 Dec 2026, Nyarie).
-- approve_payment_run no longer asks for step-up (password re-entry). The payments.approve permission check
-- and the audit event stay. Same change as bank details on 2 Dec. Undo: supabase/maintenance/undo_20261203090000_payroll_release_no_password.sql
CREATE OR REPLACE FUNCTION public.approve_payment_run(p_company_id uuid, p_payment_approval_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
BEGIN
    IF auth.uid() IS NULL THEN
        RAISE EXCEPTION 'Not authenticated' USING ERRCODE = 'P0001';
    END IF;

    IF NOT user_has_permission(p_company_id, 'payments.approve') THEN
        RAISE EXCEPTION 'INSUFFICIENT_ROLE: payments.approve permission required'
            USING ERRCODE = 'P0001';
    END IF;

    UPDATE payment_approvals
    SET status = 'approved'
    WHERE id         = p_payment_approval_id
      AND company_id = p_company_id
      AND status     = 'pending';

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Payment approval not found, not pending, or does not belong to this company'
            USING ERRCODE = 'P0002';
    END IF;

    BEGIN
        PERFORM write_audit_event(
            p_company_id,
            'payment.approved',
            'payment_approval',
            p_payment_approval_id::text,
            jsonb_build_object('status', 'pending'),
            jsonb_build_object('status', 'approved')
        );
    EXCEPTION WHEN OTHERS THEN
        RAISE NOTICE 'audit_write_failed: % %', SQLSTATE, SQLERRM;
    END;
END;
$function$;
