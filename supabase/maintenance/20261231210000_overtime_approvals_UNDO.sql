-- UNDO for 20261231210000_overtime_approvals.sql. Removes the overtime decisions table and its functions.
-- Run only while no company has "Pay overtime only when approved" switched on (payroll would then pay no overtime).
DROP FUNCTION IF EXISTS public.hr_clear_overtime_decision(uuid, uuid, date);
DROP FUNCTION IF EXISTS public.hr_decide_overtime(uuid, jsonb);
DROP FUNCTION IF EXISTS public._overtime_day_open(uuid, uuid, date);
DROP TABLE IF EXISTS public.overtime_approvals;
