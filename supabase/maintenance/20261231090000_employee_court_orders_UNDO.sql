-- Undo 20261231090000_employee_court_orders.sql. Deletes all recorded court orders (the lines already on payslips stay).
DROP TRIGGER IF EXISTS trg_employee_court_orders_audit ON public.employee_court_orders;
DROP FUNCTION IF EXISTS public._employee_court_orders_audit();
DROP TABLE IF EXISTS public.employee_court_orders;
