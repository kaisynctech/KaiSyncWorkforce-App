/**
 * Mirrors KaiFlow.Timesheets.Models.LeavePolicy (BCEA defaults).
 */

export const LEAVE_TYPES = [
  { key: 'Annual Leave', label: 'Annual Leave', annualDays: 15, color: '#3B82F6', icon: 'beach_access' },
  // Sick leave: days per 3-year cycle on a 5-day week (BCEA s22: 6 weeks of work days).
  { key: 'Sick Leave', label: 'Sick Leave', annualDays: 30, color: '#22C55E', icon: 'local_hospital' },
  { key: 'Family Responsibility', label: 'Family Responsibility', annualDays: 3, color: '#A855F7', icon: 'family_restroom' },
  // Parental leave (31 Dec 2026): replaces maternity and paternity leave (Constitutional Court, Van Wyk [2025] ZACC 20,
  // 3 Oct 2025). The parents share 4 months and 10 days (130 calendar days), birth, adoptive and commissioning parents alike.
  { key: 'Parental Leave', label: 'Parental Leave', annualDays: 130, color: '#EC4899', icon: 'child_friendly' },
  { key: 'Study Leave', label: 'Study Leave', annualDays: 5, color: '#F59E0B', icon: 'school' },
  { key: 'Unpaid Leave', label: 'Unpaid Leave', annualDays: 365, color: '#64748B', icon: 'money_off' },
] as const

export const LEAVE_TYPE_KEYS = LEAVE_TYPES.map((t) => t.key)

/** Old types (before Van Wyk): can't be applied for any more; old requests still show with them. */
export const RETIRED_LEAVE_TYPES = ['Maternity Leave', 'Paternity Leave'] as const

/** What the person applying needs to know about parental leave (BCEA s25 as read by the Constitutional Court). */
export const PARENTAL_LEAVE_NOTE = 'Parents share 4 months and 10 days of parental leave between them, for a birth, an adoption or a surrogacy. A mother may not work for 6 weeks after the birth unless a doctor or midwife says she is fit. The company does not have to pay it; unpaid parental leave can be claimed from UIF.'

export function getAnnualDays(leaveType: string): number {
  return LEAVE_TYPES.find((t) => t.key.toLowerCase() === leaveType.toLowerCase())?.annualDays ?? 0
}

export function getLeaveIcon(leaveType: string): string {
  return LEAVE_TYPES.find((t) => t.key.toLowerCase() === leaveType.toLowerCase())?.icon ?? 'event_busy'
}

export type LeaveRequestLike = {
  leave_type: string
  start_date: string
  total_days: number
  status: string
}

export type LeaveSummary = {
  leave_type: string
  annual_days: number
  days_approved: number
  days_pending: number
  days_remaining: number
}

export function computeLeaveSummary(requests: LeaveRequestLike[]): LeaveSummary[] {
  const thisYear = new Date().getFullYear()
  const yearly = requests.filter((r) => new Date(r.start_date).getFullYear() === thisYear)
  return LEAVE_TYPE_KEYS.map((leaveType) => {
    const forType = yearly.filter((r) => r.leave_type === leaveType)
    const approved = forType
      .filter((r) => r.status === 'approved')
      .reduce((s, r) => s + r.total_days, 0)
    const pending = forType
      .filter((r) => r.status === 'pending')
      .reduce((s, r) => s + r.total_days, 0)
    const annual = getAnnualDays(leaveType)
    return {
      leave_type: leaveType,
      annual_days: annual,
      days_approved: approved,
      days_pending: pending,
      days_remaining: Math.max(0, annual - approved),
    }
  }).filter((s) => s.days_approved > 0 || s.days_pending > 0 || s.annual_days > 0)
}

function isoDay(d: Date): string {
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`
}

/** South African public holidays for a year (a holiday on a Sunday moves to the Monday). */
export function saPublicHolidays(year: number): Set<string> {
  // Easter Sunday (Anonymous Gregorian algorithm)
  const a = year % 19, b = Math.floor(year / 100), c = year % 100
  const d = Math.floor(b / 4), e = b % 4, f = Math.floor((b + 8) / 25), g = Math.floor((b - f + 1) / 3)
  const h = (19 * a + b - d - g + 15) % 30, i = Math.floor(c / 4), k = c % 4
  const l = (32 + 2 * e + 2 * i - h - k) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451)
  const month = Math.floor((h + l - 7 * m + 114) / 31), day = ((h + l - 7 * m + 114) % 31) + 1
  const easter = Date.UTC(year, month - 1, day)
  const out = new Set<string>()
  const fixed: [number, number][] = [[1, 1], [3, 21], [4, 27], [5, 1], [6, 16], [8, 9], [9, 24], [12, 16], [12, 25], [12, 26]]
  for (const [mo, dd] of fixed) {
    const dt = new Date(Date.UTC(year, mo - 1, dd))
    out.add(isoDay(dt))
    if (dt.getUTCDay() === 0) out.add(isoDay(new Date(dt.getTime() + 86400000)))
  }
  out.add(isoDay(new Date(easter - 2 * 86400000))) // Good Friday
  out.add(isoDay(new Date(easter + 86400000)))     // Family Day
  return out
}

/** Holidays from the server (sa_public_holidays): the Public Holidays Act days plus declared days such as election days. */
export async function loadPublicHolidays(supabase: { rpc: (fn: string, args: Record<string, unknown>) => PromiseLike<{ data: unknown; error: unknown }> }): Promise<Set<string> | null> {
  const now = new Date()
  const from = `${now.getFullYear() - 1}-01-01`
  const to = `${now.getFullYear() + 2}-12-31`
  const { data, error } = await supabase.rpc('sa_public_holidays', { p_from: from, p_to: to })
  if (error || !Array.isArray(data)) return null
  return new Set((data as { day: string }[]).map(r => String(r.day).slice(0, 10)))
}

/** Maternity, paternity and parental leave are consecutive calendar days (BCEA). */
export function isCalendarDayLeave(leaveType: string | null | undefined): boolean {
  return /(maternity|paternity|parental)/i.test(leaveType ?? '')
}

/**
 * Leave days between two dates (inclusive). Same rule as the server (_leave_request_days), which has the final say:
 * - maternity / paternity / parental leave: calendar days;
 * - other leave: only the employee's work days (work days per week: 5 = Mon-Fri, 6 = Mon-Sat, 4 = Mon-Thu, 7 = every day),
 *   not counting public holidays (from the server; the Act's holidays are calculated here if the server list isn't loaded yet).
 */
export function calcLeaveTotalDays(start: string, end: string, workDaysWeekly: number = 5, publicHolidays?: Set<string> | null, leaveType?: string | null): number {
  if (!start || !end) return 1
  const from = new Date(`${start.slice(0, 10)}T00:00:00Z`).getTime()
  const to = new Date(`${end.slice(0, 10)}T00:00:00Z`).getTime()
  if (!Number.isFinite(from) || !Number.isFinite(to) || to < from) return 0
  if (isCalendarDayLeave(leaveType)) return Math.round((to - from) / 86400000) + 1
  const n = Number.isFinite(workDaysWeekly) && workDaysWeekly >= 1 && workDaysWeekly <= 7 ? Math.round(workDaysWeekly) : 5
  const fallback = new Map<number, Set<string>>()
  let count = 0
  for (let t = from; t <= to; t += 86400000) {
    const dt = new Date(t)
    const wd = dt.getUTCDay()
    if ((wd === 0 ? 7 : wd) > n) continue
    const iso = isoDay(dt)
    if (publicHolidays) {
      if (publicHolidays.has(iso)) continue
    } else {
      const y = dt.getUTCFullYear()
      if (!fallback.has(y)) fallback.set(y, saPublicHolidays(y))
      if (fallback.get(y)!.has(iso)) continue
    }
    count++
  }
  return count
}

/** Leave attachment accept list */
export const LEAVE_ATTACHMENT_ACCEPT = '.pdf,.jpg,.jpeg,.png,.doc,.docx'
