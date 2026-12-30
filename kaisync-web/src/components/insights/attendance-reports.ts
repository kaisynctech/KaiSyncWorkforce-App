/**
 * Attendance against each person's own shift (31 Dec 2026): scheduled vs actual hours, and missing clock-ins and
 * clock-outs, late arrivals and early finishes. Read with HR's own access; the maths is in lib/attendance-report (tested).
 */
import type { SupabaseClient } from '@supabase/supabase-js'
import { count, hours } from '@/lib/insights/format'
import type { TableSpec } from '@/lib/insights/table'
import { fetchAllPages } from '@/lib/fetch-pages'
import { loadPublicHolidays, saPublicHolidays } from '@/lib/leave-policy'
import {
  attendanceDays, daysBetween, problemDays, scheduleVsActual, zonedParts,
  type ArDay, type ArPerson, type ArPunch, type ArShift, type ProblemRow, type ScheduleRow,
} from '@/lib/attendance-report'
import type { ReportDef, ReportFilters } from './reports'

const PEOPLE = 'id, name, surname, employee_number, department, branch, shift_template_id, worker_type, is_active, employment_date, termination_date, pay_full_monthly_salary'
const SHIFTS = 'id, start_time, end_time, break_minutes, weekend_start_time, weekend_end_time, sunday_start_time, sunday_end_time, works_saturday, works_sunday, is_default'
const MAX_DAYS = 93

type Loaded = { days: ArDay[]; grace: number; timeZone: string; options: { branches: string[]; departments: string[] } }

async function load(sb: SupabaseClient, companyId: string, f: ReportFilters): Promise<Loaded> {
  if (daysBetween(f.from, f.to).length > MAX_DAYS) throw new Error('Pick a period of up to 3 months for this report.')
  const [settings, company, shifts, people] = await Promise.all([
    sb.from('company_settings').select('timezone').eq('company_id', companyId).maybeSingle(),
    sb.from('companies').select('custom_settings').eq('id', companyId).maybeSingle(),
    sb.from('employee_shift_templates').select(SHIFTS).eq('company_id', companyId),
    fetchAllPages<ArPerson>(
      () => sb.from('employees').select('id', { count: 'exact', head: true }).eq('company_id', companyId),
      (a, b) => sb.from('employees').select(PEOPLE).eq('company_id', companyId).order('id').range(a, b)),
  ])
  for (const r of [settings, company, shifts]) if (r.error) throw new Error(r.error.message)
  const timeZone = ((settings.data as { timezone?: string | null } | null)?.timezone || '').trim() || 'Africa/Johannesburg'
  const custom = ((company.data as { custom_settings?: Record<string, unknown> } | null)?.custom_settings ?? {})
  // The payslip's late setting (default 30 minutes), so the report and the payslip call the same days late.
  const grace = Number(custom.late_threshold_minutes ?? 30) || 30

  const options = {
    branches: [...new Set(people.map(p => p.branch).filter(Boolean) as string[])].sort(),
    departments: [...new Set(people.map(p => p.department).filter(Boolean) as string[])].sort(),
  }
  const shown = people.filter(p => (!f.branch || (p.branch ?? '') === f.branch) && (!f.department || (p.department ?? '') === f.department))
  const ids = new Set(shown.map(p => p.id))

  // Up to midday after the period, so a night shift on the last day has its clock-out.
  const next = new Date(Date.UTC(Number(f.to.slice(0, 4)), Number(f.to.slice(5, 7)) - 1, Number(f.to.slice(8, 10)) + 1)).toISOString().slice(0, 10)
  const since = `${f.from}T00:00:00`, until = `${next}T12:00:00`
  const [punches, leaves, absences, offDays, serverHolidays] = await Promise.all([
    fetchAllPages<ArPunch>(
      () => sb.from('time_punches').select('id', { count: 'exact', head: true }).eq('company_id', companyId).gte('date_time', since).lte('date_time', until),
      (a, b) => sb.from('time_punches').select('employee_id, type, date_time').eq('company_id', companyId).gte('date_time', since).lte('date_time', until)
        .order('date_time').order('id').range(a, b)),
    fetchAllPages<{ employee_id: string; start_date: string; end_date: string }>(
      () => sb.from('leave_requests').select('id', { count: 'exact', head: true }).eq('company_id', companyId).eq('status', 'approved').lte('start_date', f.to).gte('end_date', f.from),
      (a, b) => sb.from('leave_requests').select('employee_id, start_date, end_date').eq('company_id', companyId).eq('status', 'approved')
        .lte('start_date', f.to).gte('end_date', f.from).order('id').range(a, b)),
    fetchAllPages<{ employee_id: string; date: string }>(
      () => sb.from('daily_absences').select('id', { count: 'exact', head: true }).eq('company_id', companyId).gte('date', f.from).lte('date', f.to),
      (a, b) => sb.from('daily_absences').select('employee_id, date').eq('company_id', companyId).gte('date', f.from).lte('date', f.to).order('id').range(a, b)),
    fetchAllPages<{ employee_id: string; day: string }>(
      () => sb.from('attendance_day_marks').select('id', { count: 'exact', head: true }).eq('company_id', companyId).eq('kind', 'off').gte('day', f.from).lte('day', f.to),
      (a, b) => sb.from('attendance_day_marks').select('employee_id, day').eq('company_id', companyId).eq('kind', 'off').gte('day', f.from).lte('day', f.to).order('id').range(a, b)),
    loadPublicHolidays(sb as never),
  ])
  let holidays = serverHolidays
  if (!holidays) {
    holidays = new Set<string>()
    for (let y = Number(f.from.slice(0, 4)); y <= Number(f.to.slice(0, 4)); y++) for (const d of saPublicHolidays(y)) holidays.add(d)
  }
  const days = attendanceDays({
    people: shown, shifts: (shifts.data ?? []) as unknown as ArShift[],
    punches: punches.filter(p => ids.has(p.employee_id)), leaves, absences, offDays, holidays,
    from: f.from, to: f.to, today: zonedParts(new Date(), timeZone).date, timeZone, graceMinutes: grace,
  })
  return { days, grace, timeZone, options }
}

const sum = <T,>(rows: T[], key: keyof T) => Math.round(rows.reduce((a, r) => a + (Number(r[key]) || 0), 0) * 100) / 100
const LEFT_OUT = 'Contractors and people not required to clock in are left out, as are days before someone started or after they left.'

export const ATTENDANCE_REPORTS: ReportDef[] = [
  {
    key: 'scheduled-vs-actual',
    title: 'Scheduled vs actual hours',
    description: "Each person: the days and hours their shift asked for against the days and hours they clocked.",
    section: 'People', icon: 'compare_arrows', org: true,
    async load(sb, id, f) {
      const { days, options } = await load(sb, id, f)
      const rows = scheduleVsActual(days)
      return {
        options,
        kpis: [
          { label: 'People', value: count(rows.length) },
          { label: 'Hours scheduled', value: hours(sum(rows, 'scheduled_hours')) },
          { label: 'Hours worked', value: hours(sum(rows, 'hours')) },
          { label: 'Days with no clock-in', value: count(sum(rows, 'missing_in')) },
        ],
        tables: [{
          title: 'Scheduled vs actual hours',
          columns: [
            { key: 'code', label: 'No.', width: 0.8 },
            { key: 'name', label: 'Name', width: 1.8 },
            { key: 'department', label: 'Department', width: 1.3 },
            { key: 'branch', label: 'Site', width: 1.3 },
            { key: 'scheduled_days', label: 'Days scheduled', kind: 'count', width: 0.9 },
            { key: 'worked_days', label: 'Days worked', kind: 'count', width: 0.8 },
            { key: 'scheduled_hours', label: 'Hours scheduled', kind: 'hours', width: 0.9 },
            { key: 'hours', label: 'Hours worked', kind: 'hours', width: 0.9 },
            { key: 'difference', label: 'Difference', kind: 'hours', width: 0.9 },
            { key: 'leave_days', label: 'Leave', kind: 'count', width: 0.6 },
            { key: 'missing_in', label: 'No clock-in', kind: 'count', width: 0.8 },
            { key: 'missing_out', label: 'No clock-out', kind: 'count', width: 0.8 },
            { key: 'late_days', label: 'Late', kind: 'count', width: 0.6 },
            { key: 'early_days', label: 'Left early', kind: 'count', width: 0.7 },
          ],
          rows,
          totals: {
            scheduled_days: sum(rows, 'scheduled_days'), worked_days: sum(rows, 'worked_days'), scheduled_hours: sum(rows, 'scheduled_hours'),
            hours: sum(rows, 'hours'), difference: sum(rows, 'difference'), leave_days: sum(rows, 'leave_days'), missing_in: sum(rows, 'missing_in'),
            missing_out: sum(rows, 'missing_out'), late_days: sum(rows, 'late_days'), early_days: sum(rows, 'early_days'),
          },
          note: 'Scheduled: each person\'s own shift (else the company\'s default shift), without public holidays, leave and days marked off. '
            + 'Hours worked: clocked time on shifts with a clock-out, less the break when more than 5 hours were worked (as on the payslip); '
            + `a day with no clock-out counts no hours. ${LEFT_OUT}`,
        } satisfies TableSpec<ScheduleRow>],
      }
    },
  },
  {
    key: 'attendance-problems',
    title: 'Missing clocks, late and left early',
    description: "Each day someone didn't clock in or out, arrived late or left before their shift ended.",
    section: 'People', icon: 'running_with_errors', org: true,
    async load(sb, id, f) {
      const { days, grace, timeZone, options } = await load(sb, id, f)
      const all = problemDays(days, timeZone)
      const rows = all.slice(0, 5000)
      const n = (p: string) => all.filter(r => r.problem === p).length
      return {
        options,
        kpis: [
          { label: "Didn't clock in", value: count(n("Didn't clock in")) },
          { label: "Didn't clock out", value: count(n("Didn't clock out")) },
          { label: 'Late', value: count(n('Late')) },
          { label: 'Left early', value: count(n('Left early')) },
        ],
        tables: [{
          title: 'Missing clocks, late and left early',
          columns: [
            { key: 'd', label: 'Day', kind: 'day', width: 1 },
            { key: 'name', label: 'Name', width: 1.8 },
            { key: 'department', label: 'Department', width: 1.3 },
            { key: 'branch', label: 'Site', width: 1.3 },
            { key: 'shift', label: 'Shift', width: 1 },
            { key: 'clocked_in', label: 'Clocked in', width: 0.8 },
            { key: 'clocked_out', label: 'Clocked out', width: 0.8 },
            { key: 'problem', label: 'Problem', width: 1.1 },
            { key: 'minutes', label: 'Minutes', kind: 'count', width: 0.7 },
          ],
          rows,
          note: `Late or left early: more than ${grace} minutes after the shift start or before the shift end (the company's late setting). `
            + `Public holidays, leave and days marked off are not counted. ${LEFT_OUT}`
            + (all.length > rows.length ? ` Showing the first ${rows.length} of ${all.length}: pick a shorter period, a site or a department to see the rest.` : ''),
        } satisfies TableSpec<ProblemRow>],
      }
    },
  },
]
