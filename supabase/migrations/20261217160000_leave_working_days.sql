-- Leave days are counted on the server, on each employee's own work week, without South African public holidays.
-- 1) Declared (once-off) public holidays, e.g. election days. The 12 holidays in the Public Holidays Act are calculated.
CREATE TABLE IF NOT EXISTS public.public_holidays_declared (
  day        date PRIMARY KEY,
  name       text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.public_holidays_declared ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS public_holidays_declared_read ON public.public_holidays_declared;
CREATE POLICY public_holidays_declared_read ON public.public_holidays_declared FOR SELECT TO anon, authenticated USING (true);
GRANT SELECT ON public.public_holidays_declared TO anon, authenticated;
INSERT INTO public.public_holidays_declared (day, name) VALUES
  ('2026-11-04', 'Local Government Elections')
ON CONFLICT (day) DO NOTHING;

-- 2) Easter Sunday (Gregorian).
CREATE OR REPLACE FUNCTION public._easter_sunday(p_year int)
RETURNS date LANGUAGE plpgsql IMMUTABLE SET search_path TO 'public' AS $$
DECLARE a int; b int; c int; d int; e int; f int; g int; h int; i int; k int; l int; m int; mo int; dy int;
BEGIN
  a := p_year % 19; b := p_year / 100; c := p_year % 100; d := b / 4; e := b % 4;
  f := (b + 8) / 25; g := (b - f + 1) / 3; h := (19 * a + b - d - g + 15) % 30;
  i := c / 4; k := c % 4; l := (32 + 2 * e + 2 * i - h - k) % 7; m := (a + 11 * h + 22 * l) / 451;
  mo := (h + l - 7 * m + 114) / 31; dy := ((h + l - 7 * m + 114) % 31) + 1;
  RETURN make_date(p_year, mo, dy);
END $$;

-- 3) South African public holidays between two dates: the Act's 12 holidays, the Monday after one that falls on a Sunday, and declared days.
CREATE OR REPLACE FUNCTION public.sa_public_holidays(p_from date, p_to date)
RETURNS TABLE(day date, name text) LANGUAGE sql STABLE SET search_path TO 'public' AS $$
  WITH yrs AS (
    SELECT generate_series(extract(year FROM p_from)::int, extract(year FROM p_to)::int) AS y
  ), fixed AS (
    SELECT make_date(y, f.m, f.d) AS day, f.n AS name
      FROM yrs CROSS JOIN (VALUES (1,1,'New Year''s Day'),(3,21,'Human Rights Day'),(4,27,'Freedom Day'),(5,1,'Workers'' Day'),
        (6,16,'Youth Day'),(8,9,'National Women''s Day'),(9,24,'Heritage Day'),(12,16,'Day of Reconciliation'),
        (12,25,'Christmas Day'),(12,26,'Day of Goodwill')) AS f(m, d, n)
    UNION ALL SELECT public._easter_sunday(y) - 2, 'Good Friday' FROM yrs
    UNION ALL SELECT public._easter_sunday(y) + 1, 'Family Day' FROM yrs
  ), all_days AS (
    SELECT day, name FROM fixed
    UNION ALL SELECT day + 1, name || ' (Monday)' FROM fixed WHERE extract(isodow FROM day) = 7
    UNION ALL SELECT d.day, d.name FROM public.public_holidays_declared d
  )
  SELECT DISTINCT ON (day) day, name FROM all_days WHERE day BETWEEN p_from AND p_to ORDER BY day, name;
$$;
GRANT EXECUTE ON FUNCTION public.sa_public_holidays(date, date) TO anon, authenticated;

-- 4) Days a leave request uses.
--    Maternity / paternity / parental leave: consecutive calendar days (BCEA).
--    All other types: the employee's work days (work days per week: 5 = Mon-Fri, 6 = Mon-Sat, 4 = Mon-Thu ...), not counting public holidays.
CREATE OR REPLACE FUNCTION public._leave_request_days(p_employee_id uuid, p_leave_type text, p_start date, p_end date,
  p_half_start boolean DEFAULT false, p_half_end boolean DEFAULT false)
RETURNS double precision LANGUAGE plpgsql STABLE SET search_path TO 'public' AS $$
DECLARE wd int; n double precision; start_counts boolean; end_counts boolean;
BEGIN
  IF p_start IS NULL OR p_end IS NULL OR p_end < p_start THEN RETURN 0; END IF;
  IF lower(coalesce(p_leave_type, '')) ~ '(maternity|paternity|parental)' THEN
    RETURN (p_end - p_start + 1)::double precision;
  END IF;
  SELECT CASE WHEN e.work_days_weekly BETWEEN 1 AND 7 THEN e.work_days_weekly ELSE 5 END INTO wd
    FROM public.employees e WHERE e.id = p_employee_id;
  wd := coalesce(wd, 5);
  SELECT count(*) INTO n
    FROM generate_series(p_start, p_end, interval '1 day') g(d)
   WHERE extract(isodow FROM g.d) <= wd
     AND NOT EXISTS (SELECT 1 FROM public.sa_public_holidays(p_start, p_end) h WHERE h.day = g.d::date);
  start_counts := extract(isodow FROM p_start) <= wd AND NOT EXISTS (SELECT 1 FROM public.sa_public_holidays(p_start, p_start));
  end_counts   := extract(isodow FROM p_end)   <= wd AND NOT EXISTS (SELECT 1 FROM public.sa_public_holidays(p_end, p_end));
  IF p_start = p_end THEN
    IF start_counts AND (coalesce(p_half_start, false) OR coalesce(p_half_end, false)) THEN n := 0.5; END IF;
  ELSE
    IF start_counts AND coalesce(p_half_start, false) THEN n := n - 0.5; END IF;
    IF end_counts AND coalesce(p_half_end, false) THEN n := n - 0.5; END IF;
  END IF;
  RETURN n;
END $$;

-- 5) The server always sets total_days, whatever app or version saved the request.
CREATE OR REPLACE FUNCTION public._leave_requests_set_days()
RETURNS trigger LANGUAGE plpgsql SET search_path TO 'public' AS $$
BEGIN
  NEW.total_days := public._leave_request_days(NEW.employee_id, NEW.leave_type, NEW.start_date, NEW.end_date, NEW.half_day_start, NEW.half_day_end);
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS trg_leave_requests_set_days ON public.leave_requests;
CREATE TRIGGER trg_leave_requests_set_days BEFORE INSERT OR UPDATE ON public.leave_requests
  FOR EACH ROW EXECUTE FUNCTION public._leave_requests_set_days();

-- 6) Recount saved requests. Old values are kept so the undo can put them back.
CREATE TABLE IF NOT EXISTS public._leave_days_backup_20261217 (
  id uuid PRIMARY KEY, old_total_days double precision NOT NULL, new_total_days double precision NOT NULL, changed_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public._leave_days_backup_20261217 ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public._leave_days_backup_20261217 FROM anon, authenticated;
INSERT INTO public._leave_days_backup_20261217 (id, old_total_days, new_total_days)
SELECT r.id, r.total_days, public._leave_request_days(r.employee_id, r.leave_type, r.start_date, r.end_date, r.half_day_start, r.half_day_end)
  FROM public.leave_requests r
 WHERE r.total_days IS DISTINCT FROM public._leave_request_days(r.employee_id, r.leave_type, r.start_date, r.end_date, r.half_day_start, r.half_day_end)
ON CONFLICT (id) DO NOTHING;
-- The BEFORE trigger recounts; the existing balance trigger then updates each employee's balance.
UPDATE public.leave_requests r SET total_days = b.new_total_days
  FROM public._leave_days_backup_20261217 b WHERE b.id = r.id;
