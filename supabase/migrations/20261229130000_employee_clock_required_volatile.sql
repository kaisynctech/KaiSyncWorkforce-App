-- employee_clock_required was created STABLE (read-only), but it calls _assert_worker_access, which writes
-- (worker session check). The API then refused it (HTTP 405) and the app fell back to "required" (29 Dec 2026).
-- Same setting as the other worker checks (e.g. employee_push_status): VOLATILE. Nothing else changes.
-- Undo: maintenance/20261229130000_employee_clock_required_volatile_UNDO.sql
ALTER FUNCTION public.employee_clock_required(uuid, uuid, text) VOLATILE;
