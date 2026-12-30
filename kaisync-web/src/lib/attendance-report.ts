/**
 * Attendance against each person's own shift (Reports › People, 31 Dec 2026): scheduled vs actual hours, and the days
 * with a missing clock-in or clock-out, a late arrival or an early finish. Pure maths here (tested); loading is in
 * components/insights/attendance-reports.ts. The shift rules match the payslip: the person's own shift, else the company
 * default shift; the break comes off only when more than 5 hours were worked (BREAK_AFTER_HOURS).
 */

export type ArShift = {
  id: string
  start_time?: string | null
  end_time?: string | null
  break_minutes?: number | null
  total_break_minutes?: number | null
  weekend_start_time?: string | null
  weekend_end_time?: string | null
  sunday_start_time?: string | null
  sunday_end_time?: string | null
  works_saturday?: boolean | null
  works_sunday?: boolean | null
  is_default?: boolean | null
}
export type ArPerson = {
  id: string
  name: string | null
  surname: string | null
  employee_number: string | null
  department: string | null
  branch: string | null
  shift_template_id: string | null
  worker_type?: string | null
  is_active?: boolean | null
  employment_date?: string | null
  start_date?: string | null
  termination_date?: string | null
  pay_full_monthly_salary?: boolean | null
}
export type ArPunch = { employee_id: string; type: string; date_time: string }
export type ArInput = {
  people: ArPerson[]
  shifts: ArShift[]
  punches: ArPunch[]
  leaves: { employee_id: string; start_date: string; end_date: string; leave_type?: string | null }[]
  absences: { employee_id: string; date: string }[]
  offDays: { employee_id: string; day: string }[]
  holidays: Set<string>
  from: string
  to: string
  /** Today in the company's time zone: later days are left out, today's open shift is not "missing". */
  today: string
  timeZone: string
  /** Late or early by more than this many minutes counts (the company's late setting). */
  graceMinutes: number
}
export type ArStatus = 'worked' | 'no_in' | 'no_out' | 'absent' | 'leave' | 'off' | 'holiday' | 'open'
export type ArDay = {
  person: ArPerson
  day: string
  /** Minutes from the day's midnight; end may pass 1440 for a night shift. */
  scheduled: { start: number; end: number; hours: number } | null
  status: ArStatus
  firstIn: string | null
  lastOut: string | null
  /** Hours worked on closed shifts, after the break (same rule as the payslip). */
  hours: number
  lateMin: number
  earlyMin: number
}

const r2 = (n: number) => Math.round(n * 100) / 100
const BREAK_AFTER_HOURS = 5

function mins(t: string | null | undefined): number | null {
  if (!t) return null
  const m = /^(\d{1,2}):(\d{2})/.exec(t)
  return m ? Number(m[1]) * 60 + Number(m[2]) : null
}
const breakOf = (s: ArShift | null) => Number(s?.total_break_minutes ?? s?.break_minutes ?? 0) || 0

/** The shift's hours on a weekday (0 Sunday … 6 Saturday), or null when it is not a work day. */
export function scheduleOn(s: ArShift | null, weekday: number): { start: number; end: number; hours: number } | null {
  if (!s) return null
  let a: number | null, b: number | null
  if (weekday === 6) {
    if (!s.works_saturday) return null
    a = mins(s.weekend_start_time) ?? mins(s.start_time); b = mins(s.weekend_end_time) ?? mins(s.end_time)
  } else if (weekday === 0) {
    if (!s.works_sunday) return null
    a = mins(s.sunday_start_time) ?? mins(s.start_time); b = mins(s.sunday_end_time) ?? mins(s.end_time)
  } else {
    a = mins(s.start_time); b = mins(s.end_time)
  }
  if (a == null || b == null) return null
  const end = b <= a ? b + 1440 : b
  const span = (end - a) / 60
  return { start: a, end, hours: r2(Math.max(0, span - (span > BREAK_AFTER_HOURS ? breakOf(s) / 60 : 0))) }
}

/** Date (YYYY-MM-DD) and minutes after midnight of an instant in a time zone. */
export function zonedParts(iso: string | Date, timeZone: string): { date: string; minutes: number } {
  const d = typeof iso === 'string' ? new Date(iso) : iso
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
    .formatToParts(d)
  const g = (t: string) => parts.find(p => p.type === t)?.value ?? '00'
  return { date: `${g('year')}-${g('month')}-${g('day')}`, minutes: Number(g('hour')) * 60 + Number(g('minute')) }
}
const dayNumber = (d: string) => Date.UTC(Number(d.slice(0, 4)), Number(d.slice(5, 7)) - 1, Number(d.slice(8, 10))) / 86_400_000
const weekdayOf = (d: string) => new Date(`${d}T00:00:00Z`).getUTCDay()
export function daysBetween(from: string, to: string): string[] {
  const out: string[] = []
  for (let n = dayNumber(from); n <= dayNumber(to); n++) out.push(new Date(n * 86_400_000).toISOString().slice(0, 10))
  return out
}

/** Is the person on the payroll (and expected to clock in) that day? */
function employedOn(p: ArPerson, day: string): boolean {
  const start = p.employment_date || p.start_date
  if (start && day < start) return false
  if (p.termination_date && day > p.termination_date) return false
  if (p.is_active === false && !p.termination_date) return false
  return true
}

/** Contractors and people not required to clock in are left out of attendance checks. */
export function clocksIn(p: ArPerson): boolean {
  return !['contractor', 'subcontractor'].includes(String(p.worker_type ?? '').toLowerCase()) && p.pay_full_monthly_salary !== true
}

type Session = { inAt: string; outAt: string | null }

export function attendanceDays(input: ArInput): ArDay[] {
  const { timeZone } = input
  const fallback = input.shifts.find(s => s.is_default) ?? null
  const shiftById = new Map(input.shifts.map(s => [s.id, s]))
  // Shifts: an in followed by an out; the shift belongs to the day of its clock-in (night shifts too).
  const sessions = new Map<string, Session[]>()
  const byPerson = new Map<string, ArPunch[]>()
  for (const p of input.punches) byPerson.set(p.employee_id, [...(byPerson.get(p.employee_id) ?? []), p])
  for (const [pid, list] of byPerson) {
    list.sort((a, b) => a.date_time.localeCompare(b.date_time))
    let open: Session | null = null
    const add = (s: Session) => {
      const k = `${pid}|${zonedParts(s.inAt, timeZone).date}`
      sessions.set(k, [...(sessions.get(k) ?? []), s])
    }
    for (const p of list) {
      if (p.type === 'in') { if (open) add(open); open = { inAt: p.date_time, outAt: null } }
      else if (p.type === 'out' && open) { open.outAt = p.date_time; add(open); open = null }
    }
    if (open) add(open)
  }
  const leaveOn = new Set<string>(), absentOn = new Set(input.absences.map(a => `${a.employee_id}|${a.date}`)), offOn = new Set(input.offDays.map(o => `${o.employee_id}|${o.day}`))
  for (const l of input.leaves) for (const d of daysBetween(l.start_date > input.from ? l.start_date : input.from, l.end_date < input.to ? l.end_date : input.to)) leaveOn.add(`${l.employee_id}|${d}`)

  const out: ArDay[] = []
  for (const person of input.people) {
    if (!clocksIn(person)) continue
    const shift = (person.shift_template_id ? shiftById.get(person.shift_template_id) : null) ?? fallback
    for (const day of daysBetween(input.from, input.to)) {
      if (day > input.today || !employedOn(person, day)) continue
      const k = `${person.id}|${day}`
      const sched = input.holidays.has(day) ? null : scheduleOn(shift, weekdayOf(day))
      const list = sessions.get(k) ?? []
      const base = { person, day, scheduled: sched, firstIn: list[0]?.inAt ?? null, lastOut: null as string | null, hours: 0, lateMin: 0, earlyMin: 0 }
      if (!list.length) {
        if (leaveOn.has(k)) { if (sched) out.push({ ...base, status: 'leave' }); continue }
        if (offOn.has(k)) { if (sched) out.push({ ...base, status: 'off' }); continue }
        if (input.holidays.has(day) && scheduleOn(shift, weekdayOf(day))) { out.push({ ...base, status: 'holiday' }); continue }
        if (!sched) continue
        if (day === input.today) continue // the day is not over yet
        out.push({ ...base, status: absentOn.has(k) ? 'absent' : 'no_in' })
        continue
      }
      let hours = 0, missingOut = false, openNow = false, lastOut: string | null = null
      for (const s of list) {
        if (!s.outAt) { if (day === input.today) openNow = true; else missingOut = true; continue }
        const span = (new Date(s.outAt).getTime() - new Date(s.inAt).getTime()) / 3_600_000
        hours += Math.max(0, span - (span > BREAK_AFTER_HOURS ? breakOf(shift) / 60 : 0))
        lastOut = s.outAt
      }
      let lateMin = 0, earlyMin = 0
      if (sched) {
        const late = zonedParts(list[0].inAt, timeZone).minutes - sched.start
        if (late > input.graceMinutes) lateMin = late
        if (lastOut && !missingOut && !openNow) {
          const o = zonedParts(lastOut, timeZone)
          const outMin = (dayNumber(o.date) - dayNumber(day)) * 1440 + o.minutes
          const early = sched.end - outMin
          if (early > input.graceMinutes) earlyMin = early
        }
      }
      out.push({ ...base, lastOut, hours: r2(hours), lateMin, earlyMin, status: missingOut ? 'no_out' : openNow ? 'open' : 'worked' })
    }
  }
  return out
}

export type ScheduleRow = {
  employee_id: string; name: string; code: string; department: string; branch: string
  scheduled_days: number; scheduled_hours: number; worked_days: number; hours: number; difference: number
  leave_days: number; missing_in: number; missing_out: number; late_days: number; early_days: number
}

/** One line per person: what the shift asked for against what was clocked. */
export function scheduleVsActual(days: ArDay[]): ScheduleRow[] {
  const by = new Map<string, ScheduleRow>()
  for (const d of days) {
    const p = d.person
    let r = by.get(p.id)
    if (!r) {
      r = { employee_id: p.id, name: `${p.surname ?? ''}, ${p.name ?? ''}`, code: p.employee_number ?? '', department: p.department ?? '', branch: p.branch ?? '',
        scheduled_days: 0, scheduled_hours: 0, worked_days: 0, hours: 0, difference: 0, leave_days: 0, missing_in: 0, missing_out: 0, late_days: 0, early_days: 0 }
      by.set(p.id, r)
    }
    // Leave, days marked off and public holidays are not asked for.
    if (d.scheduled && d.status !== 'leave' && d.status !== 'off' && d.status !== 'holiday') { r.scheduled_days++; r.scheduled_hours += d.scheduled.hours }
    if (d.status === 'worked' || d.status === 'no_out' || d.status === 'open') { r.worked_days++; r.hours += d.hours }
    if (d.status === 'leave') r.leave_days++
    if (d.status === 'no_in') r.missing_in++
    if (d.status === 'no_out') r.missing_out++
    if (d.lateMin > 0) r.late_days++
    if (d.earlyMin > 0) r.early_days++
  }
  return [...by.values()].map(r => ({ ...r, scheduled_hours: r2(r.scheduled_hours), hours: r2(r.hours), difference: r2(r.hours - r.scheduled_hours) }))
    .sort((a, b) => a.name.localeCompare(b.name))
}

export type ProblemRow = {
  employee_id: string; d: string; name: string; code: string; department: string; branch: string
  shift: string; clocked_in: string; clocked_out: string; problem: string; minutes: number | null
}
const clock = (m: number) => `${String(Math.floor((m % 1440) / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`

/** Each day with a missing clock-in or clock-out, a late arrival or an early finish (a day can have two). */
export function problemDays(days: ArDay[], timeZone: string): ProblemRow[] {
  const out: ProblemRow[] = []
  for (const d of days) {
    const p = d.person
    const base = {
      employee_id: p.id, d: d.day, name: `${p.surname ?? ''}, ${p.name ?? ''}`, code: p.employee_number ?? '', department: p.department ?? '', branch: p.branch ?? '',
      shift: d.scheduled ? `${clock(d.scheduled.start)}–${clock(d.scheduled.end)}` : 'Not a work day',
      clocked_in: d.firstIn ? clock(zonedParts(d.firstIn, timeZone).minutes) : '—',
      clocked_out: d.lastOut ? clock(zonedParts(d.lastOut, timeZone).minutes) : '—',
    }
    if (d.status === 'no_in') out.push({ ...base, problem: "Didn't clock in", minutes: null })
    if (d.status === 'no_out') out.push({ ...base, clocked_out: '—', problem: "Didn't clock out", minutes: null })
    if (d.lateMin > 0) out.push({ ...base, problem: 'Late', minutes: d.lateMin })
    if (d.earlyMin > 0) out.push({ ...base, problem: 'Left early', minutes: d.earlyMin })
  }
  return out.sort((a, b) => a.d.localeCompare(b.d) || a.name.localeCompare(b.name))
}
