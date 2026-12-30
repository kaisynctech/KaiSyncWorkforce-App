/**
 * Leave liability, the team leave calendar and the leave reports (31 Dec 2026).
 * - Liability: annual leave owed to each person if they left on the day (days earned so far + carried - taken; the same
 *   rule as final pay, hr_annual_leave_owed) x their BCEA s35 daily rate (the same as final pay, bceaRates).
 * - Calendar: one row per person, one column per day of the month; approved and waiting leave, weekends and public holidays.
 */
import { bceaRates, type RatePerson } from '@/lib/payroll/final-pay'

export type LeavePerson = RatePerson & {
  id: string; name: string | null; surname: string | null; employee_number: string | null
  department: string | null; branch: string | null; is_active?: boolean | null
  employment_date?: string | null; termination_date?: string | null
}
export type LeaveOwed = { owed: number; earned: number; carried: number; taken: number; used_before: number; annual_days: number; year_start: string; year_end: string }
export type LeaveReq = {
  id: string; employee_id: string; leave_type: string; start_date: string; end_date: string | null
  total_days: number | null; status: string; half_day_start?: boolean | null; half_day_end?: boolean | null; reason?: string | null
}

const r2 = (n: number) => Math.round(n * 100) / 100
const num = (v: unknown) => { const x = Number(v); return Number.isFinite(x) ? x : 0 }
export const personName = (p: { name: string | null; surname: string | null }) => `${p.surname ?? ''}, ${p.name ?? ''}`.replace(/^, |, $/g, '').trim()

export type LiabilityRow = {
  employee_id: string; code: string; name: string; department: string; branch: string
  earned: number; carried: number; taken: number; days: number; daily: number; basis: string; value: number
}

/** Annual leave owed in rands, per person, with the BCEA daily rate used. */
export function liabilityRows(people: LeavePerson[], owed: Map<string, LeaveOwed>): LiabilityRow[] {
  const rows: LiabilityRow[] = []
  for (const p of people) {
    const o = owed.get(p.id)
    if (!o) continue
    const { daily, basis } = bceaRates(p)
    const days = r2(Math.max(0, num(o.owed)))
    rows.push({
      employee_id: p.id, code: p.employee_number ?? '', name: personName(p), department: p.department ?? '', branch: p.branch ?? '',
      earned: r2(num(o.earned)), carried: r2(num(o.carried)), taken: r2(num(o.taken) + num(o.used_before)),
      days, daily, basis, value: r2(days * daily),
    })
  }
  return rows.sort((a, b) => b.value - a.value || a.name.localeCompare(b.name))
}

/** Totals of a list of rows for one key, by department or site. */
export function groupTotals<T extends Record<string, unknown>>(rows: T[], by: keyof T, keys: (keyof T)[]): { name: string; people: number; [k: string]: number | string }[] {
  const m = new Map<string, { name: string; people: number; [k: string]: number | string }>()
  for (const r of rows) {
    const name = String(r[by] || 'None')
    const g = m.get(name) ?? { name, people: 0, ...Object.fromEntries(keys.map(k => [k, 0])) }
    g.people = Number(g.people) + 1
    for (const k of keys) g[k as string] = r2(Number(g[k as string]) + num(r[k]))
    m.set(name, g)
  }
  return [...m.values()].sort((a, b) => a.name.localeCompare(b.name))
}

const iso = (t: number) => new Date(t).toISOString().slice(0, 10)
const dayMs = 86400000
const utc = (d: string) => Date.UTC(Number(d.slice(0, 4)), Number(d.slice(5, 7)) - 1, Number(d.slice(8, 10)))

export function monthDays(month: string): string[] {
  const start = utc(`${month}-01`)
  const end = Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0)
  const out: string[] = []
  for (let t = start; t <= end; t += dayMs) out.push(iso(t))
  return out
}

export type CalendarCell = { type: string; status: 'approved' | 'pending'; half: boolean; requestId: string } | null
export type CalendarRow = { person: LeavePerson; cells: CalendarCell[]; days: number }

/** One row per person with approved or waiting leave in the month (or everyone, when asked). */
export function calendarRows(month: string, people: LeavePerson[], requests: LeaveReq[], o: { everyone?: boolean } = {}): { days: string[]; rows: CalendarRow[] } {
  const days = monthDays(month)
  const first = days[0], last = days[days.length - 1]
  const live = requests.filter(r => (r.status === 'approved' || r.status === 'pending') && r.start_date <= last && (r.end_date ?? r.start_date) >= first)
  const byPerson = new Map<string, LeaveReq[]>()
  for (const r of live) byPerson.set(r.employee_id, [...(byPerson.get(r.employee_id) ?? []), r])
  const rows: CalendarRow[] = []
  for (const p of people) {
    const mine = byPerson.get(p.id) ?? []
    if (!mine.length && !o.everyone) continue
    // Approved first, so a day with both shows the approved leave.
    mine.sort((a, b) => (a.status === 'approved' ? 0 : 1) - (b.status === 'approved' ? 0 : 1))
    const cells: CalendarCell[] = days.map(d => {
      const r = mine.find(x => x.start_date <= d && (x.end_date ?? x.start_date) >= d)
      if (!r) return null
      const half = (d === r.start_date && !!r.half_day_start) || (d === (r.end_date ?? r.start_date) && !!r.half_day_end)
      return { type: r.leave_type, status: r.status as 'approved' | 'pending', half, requestId: r.id }
    })
    rows.push({ person: p, cells, days: cells.filter(Boolean).length })
  }
  rows.sort((a, b) => personName(a.person).localeCompare(personName(b.person)))
  return { days, rows }
}

/** Short label for a leave type in a calendar cell. */
export function typeShort(type: string): string {
  const t = type.toLowerCase()
  if (t.startsWith('annual')) return 'A'
  if (t.startsWith('sick')) return 'S'
  if (t.startsWith('family')) return 'F'
  if (t.startsWith('parental') || t.startsWith('maternity') || t.startsWith('paternity')) return 'P'
  if (t.startsWith('study')) return 'St'
  if (t.startsWith('unpaid')) return 'U'
  return type.trim().slice(0, 2)
}

export type TakenRow = {
  id: string; employee_id: string; code: string; name: string; department: string; branch: string
  type: string; from: string; to: string; days: number; status: string; reason: string
}

/** Leave requests that touch the period, newest first. A request over the period's edge shows all its days. */
export function takenRows(people: LeavePerson[], requests: LeaveReq[], from: string, to: string, o: { types?: (t: string) => boolean; statuses?: string[] } = {}): TakenRow[] {
  const byId = new Map(people.map(p => [p.id, p]))
  const statuses = o.statuses ?? ['approved']
  return requests
    .filter(r => statuses.includes(r.status) && r.start_date <= to && (r.end_date ?? r.start_date) >= from && (!o.types || o.types(r.leave_type)))
    .flatMap(r => {
      const p = byId.get(r.employee_id)
      if (!p) return []
      return [{
        id: r.id, employee_id: r.employee_id, code: p.employee_number ?? '', name: personName(p), department: p.department ?? '', branch: p.branch ?? '',
        type: r.leave_type, from: r.start_date, to: r.end_date ?? r.start_date, days: r2(num(r.total_days)), status: r.status, reason: (r.reason ?? '').slice(0, 120),
      }]
    })
    .sort((a, b) => b.from.localeCompare(a.from) || a.name.localeCompare(b.name))
}

export type BalanceIn = { employee_id: string; leave_type: string; entitled: number; carried: number; used: number; remaining: number; carriedExpiresOn: string | null; yearStart?: string; yearEnd?: string }
export type ExpiringRow = { employee_id: string; code: string; name: string; department: string; branch: string; type: string; carried: number; expires: string; remaining: number; daysLeft: number }

/** Carried-over days that run out within the window (default 60 days), soonest first. */
export function expiringCarried(people: LeavePerson[], balances: BalanceIn[], today: string, withinDays = 60): ExpiringRow[] {
  const byId = new Map(people.map(p => [p.id, p]))
  const out: ExpiringRow[] = []
  for (const b of balances) {
    const p = byId.get(b.employee_id)
    if (!p || !(b.carried > 0) || !b.carriedExpiresOn || b.remaining <= 0) continue
    const daysLeft = Math.round((utc(b.carriedExpiresOn) - utc(today)) / dayMs)
    if (daysLeft < 0 || daysLeft > withinDays) continue
    out.push({ employee_id: b.employee_id, code: p.employee_number ?? '', name: personName(p), department: p.department ?? '', branch: p.branch ?? '', type: b.leave_type, carried: r2(b.carried), expires: b.carriedExpiresOn, remaining: r2(b.remaining), daysLeft })
  }
  return out.sort((a, b) => a.daysLeft - b.daysLeft || a.name.localeCompare(b.name))
}

/** Org filter: site and department. */
export function matchesOrg(p: { department: string | null; branch: string | null }, f: { branch: string; department: string }): boolean {
  return (!f.branch || (p.branch ?? '') === f.branch) && (!f.department || (p.department ?? '') === f.department)
}
