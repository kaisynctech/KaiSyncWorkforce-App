/**
 * Clocked overtime per person per day for a month (31 Dec 2026), worked out the same way as the payslip screen
 * (each person's shift, or the company default; the company's late and overtime-start minutes; the company time zone).
 */
import { fetchAllPages } from '@/lib/fetch-pages'
import type { SupabaseClient } from '@supabase/supabase-js'
import { buildPunchSessions, toLocalDateStr, type ShiftTemplateLike } from '@/lib/punch-session'
import { SHIFT_TEMPLATE_NAMED_SELECT } from '@/lib/shift-template-schedule'
import { loadPayrollSettings } from '@/lib/payroll-settings'
import type { PunchLike } from '@/lib/payroll/calculator'
import type { OvertimeDecisionRow } from '@/lib/payroll/overtime-approval'

export type OtPerson = { id: string; name: string | null; surname: string | null; employee_number: string | null; department: string | null; branch: string | null; shift_template_id: string | null; daily_hours: number | null }
export type OtDay = { person: OtPerson; day: string; clockIn: Date; clockOut: Date | null; hours: number; lateMinutes: number }
export type OtMonth = {
  needed: boolean
  days: OtDay[]
  decisions: (OvertimeDecisionRow & { note: string | null; decided_at: string })[]
  /** Payslip status by person (approved / paid ones can't be changed). */
  slipStatus: Map<string, string>
  locked: boolean
}

export function monthRange(month: string): { from: string; to: string } {
  const end = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0)).toISOString().slice(0, 10)
  return { from: `${month}-01`, to: end }
}

async function all<T>(q: (from: number, to: number) => PromiseLike<{ data: unknown; error: { message: string } | null }>): Promise<T[]> {
  const out: T[] = []
  for (let from = 0; ; from += 1000) {
    const { data, error } = await q(from, from + 999)
    if (error) throw new Error(error.message)
    const rows = (data ?? []) as T[]
    out.push(...rows)
    if (rows.length < 1000) return out
  }
}

export async function loadOvertimeMonth(sb: SupabaseClient, companyId: string, month: string): Promise<OtMonth> {
  const { from, to } = monthRange(month)
  const [settingsRes, company, people, templates, decisions, slips, locks] = await Promise.all([
    loadPayrollSettings(sb, companyId),
    sb.from('companies').select('custom_settings').eq('id', companyId).maybeSingle(),
    all<OtPerson & { worker_type: string | null; is_active: boolean | null; termination_date: string | null }>((a, b) => sb.from('employees')
      .select('id, name, surname, employee_number, department, branch, shift_template_id, daily_hours, worker_type, is_active, termination_date')
      .eq('company_id', companyId).order('id').range(a, b)),
    sb.from('employee_shift_templates').select(`${SHIFT_TEMPLATE_NAMED_SELECT}, is_default`).eq('company_id', companyId),
    // Paged: one read returns at most 1000 rows, and a large company has more decisions or payslips in a month.
    all<OtMonth['decisions'][number]>((a, b) => sb.from('overtime_approvals' as never).select('id, employee_id, day, clocked_hours, approved_hours, note, decided_at')
      .eq('company_id', companyId).gte('day', from).lte('day', to).order('id').range(a, b)),
    all<{ employee_id: string; status: string }>((a, b) => sb.from('payment_approvals').select('id, employee_id, status')
      .eq('company_id', companyId).lte('period_start', to).gte('period_end', from).order('id').range(a, b)),
    sb.from('payroll_period_locks').select('period_start').eq('company_id', companyId).lte('period_start', to).gte('period_end', from),
  ])
  if (!settingsRes.ok) throw new Error(settingsRes.message)
  for (const r of [company, templates, locks]) if (r.error) throw new Error(r.error.message)
  const settings = settingsRes.settings
  const tz = settings.company_timezone || 'Africa/Johannesburg'
  const custom = ((company.data as { custom_settings?: Record<string, unknown> } | null)?.custom_settings ?? {})
  const lateMin = Number(custom.late_threshold_minutes ?? 30) || 30
  const otMin = Number(custom.ot_start_after_minutes ?? 30) || 30
  const tpl = (templates.data ?? []) as unknown as (ShiftTemplateLike & { id: string; is_default?: boolean | null })[]
  const byId = new Map(tpl.map(t => [t.id, t]))
  const fallback = tpl.find(t => t.is_default) ?? null
  // Up to midday after the month ends, so a shift that runs past midnight on the last day has its clock-out.
  const next = new Date(Date.UTC(Number(to.slice(0, 4)), Number(to.slice(5, 7)) - 1, Number(to.slice(8, 10)) + 1)).toISOString().slice(0, 10)
  // Read several pages at a time: a busy month has 14,000+ clock records.
  const punches = await fetchAllPages<PunchLike>(
    () => sb.from('time_punches').select('id', { count: 'exact', head: true })
      .eq('company_id', companyId).gte('date_time', `${from}T00:00:00`).lte('date_time', `${next}T12:00:00`),
    (a, b) => sb.from('time_punches').select('id, employee_id, type, date_time')
      .eq('company_id', companyId).gte('date_time', `${from}T00:00:00`).lte('date_time', `${next}T12:00:00`).order('date_time').order('id').range(a, b))
  const byPerson = new Map<string, PunchLike[]>()
  for (const p of punches) byPerson.set(p.employee_id, [...(byPerson.get(p.employee_id) ?? []), p])
  const days: OtDay[] = []
  for (const person of people) {
    if (['contractor', 'subcontractor'].includes(String(person.worker_type ?? '').toLowerCase())) continue
    // Only people on payroll this month, like the payroll function: active, or left on or after the 1st.
    if (!person.is_active && !(person.termination_date && person.termination_date >= from)) continue
    const mine = byPerson.get(person.id)
    if (!mine?.length) continue
    const rows = buildPunchSessions(mine, {
      employeeId: person.id, dailyHours: Number(person.daily_hours) || 8, lateThresholdMinutes: lateMin, otStartAfterMinutes: otMin,
      shiftTemplate: (person.shift_template_id ? byId.get(person.shift_template_id) : null) ?? fallback, timeZone: tz,
    })
    for (const s of rows) {
      if (s.isOpen || s.isAbsentDay || s.isLeaveDay || !(s.overtimeHours > 0)) continue
      const day = toLocalDateStr(s.clockIn, tz)
      if (day < from || day > to) continue
      days.push({ person, day, clockIn: s.clockIn, clockOut: s.clockOut, hours: Math.round(s.overtimeHours * 100) / 100, lateMinutes: s.lateMinutes })
    }
  }
  days.sort((a, b) => a.day.localeCompare(b.day) || `${a.person.surname}${a.person.name}`.localeCompare(`${b.person.surname}${b.person.name}`))
  return {
    needed: settings.overtime_needs_approval,
    days,
    decisions,
    slipStatus: new Map(slips.map(s => [s.employee_id, s.status])),
    locked: ((locks.data ?? []) as unknown[]).length > 0,
  }
}

/** Search by name in either order ("Bongani Khumalo" or "Khumalo, Bongani"), or by employee number. */
export function matchesPerson(p: { name: string | null; surname: string | null; employee_number?: string | null }, search: string): boolean {
  const words = search.toLowerCase().replace(/,/g, ' ').split(/\s+/).filter(Boolean)
  if (!words.length) return true
  const hay = `${p.name ?? ''} ${p.surname ?? ''} ${p.employee_number ?? ''}`.toLowerCase()
  return words.every(w => hay.includes(w))
}
