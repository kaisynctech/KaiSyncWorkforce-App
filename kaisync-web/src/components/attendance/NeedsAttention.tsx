'use client'

/**
 * Attendance → Needs attention: one table, one row per employee per day.
 * Hours (Mon–Fri on top, Saturday / Sunday underneath, with Edit), overtime start, clock in / out, what's wrong
 * (tap it to see everything that happened that day: clocks, notes, reminders, when the app was opened) and the fix.
 * Dates (today, yesterday, this week, this month, custom), search, status and reminder filters like other tables.
 * Hours come from each person's shift. Someone who came in late is expected to finish later.
 */

import { useCallback, useEffect, useMemo, useState } from 'react'
import Link from 'next/link'
import { createClient } from '@/lib/supabase/client'
import { syncPayslipForDay } from '@/lib/payroll-attendance-sync'
import { ModalShell } from '@/components/ui/ModalShell'
import { MONEY_TH, MONEY_TD, StatusFilterTabs } from '@/components/ui/StatusFilterTabs'
import { ResetFiltersButton, StatusHeaderFilter, TextHeaderFilter, matchText, statusTab } from '@/components/ui/MoneyListFilters'
import type { CorrectAttendancePrefill } from '@/components/attendance/CorrectAttendanceForm'

export type AttentionShift = {
  id: string
  name: string | null
  start_time: string | null
  end_time: string | null
  break_minutes: number | null
  ot_start_time: string | null
  works_saturday: boolean | null
  weekend_start_time: string | null
  weekend_end_time: string | null
  weekend_ot_start_time: string | null
  works_sunday: boolean | null
  sunday_start_time: string | null
  sunday_end_time: string | null
  sunday_ot_start_time: string | null
}

type Person = { id: string; name: string; surname: string; employee_number: string | null; shift_template_id: string | null; pay_full_monthly_salary?: boolean | null }
type Punch = { id: string; employee_id: string; type: string; date_time: string; notes: string | null; address: string | null }
type Leave = { employee_id: string; start_date: string; end_date: string; leave_type: string | null }
type Mark = { employee_id: string; day: string; note: string | null }
type Sent = { employee_id: string; day: string; kind: string; sent_at: string; phones: number; delivered: number | null }
type ReminderRow = { employee_id: string; phones: number; reminded: string[] | null; still_working: boolean }
type Approval = {
  id: string; employee_id: string; day: string; in_punch_id: string
  worker_time: string | null; worker_reason: string | null; status: string; approved_time: string | null
}
type LateClaim = {
  id: string; employee_id: string; day: string; in_punch_id: string; tapped_at: string; shift_start: string | null
  claimed_time: string | null; reason: string | null; status: string
  evidence: { reminders?: { kind: string; at: string; delivered: number }[]; first_opened?: string | null; address?: string | null; has_location?: boolean; month_count?: number } | null
}
/** A worker's own timesheet (forgot to clock in) waiting for HR (31 Dec 2026). */
type SheetReq = { id: string; employee_id: string; work_date: string; time_in: string; time_out: string; reason: string | null; status: string }
type ReminderSettings = {
  enabled: boolean; first_after_min: number; second_after_min: number; still_after_min: number; repeat_min: number; close_at_midnight: boolean
}

type Kind = 'not_in' | 'absent' | 'still_in' | 'no_out' | 'approve' | 'claim_in' | 'sheet' | 'working' | 'not_started' | 'done' | 'leave' | 'off'
const ATTENTION: Kind[] = ['not_in', 'absent', 'still_in', 'no_out', 'approve', 'claim_in', 'sheet']
const KIND_LABEL: Record<Kind, string> = {
  not_in: 'Not clocked in', absent: 'Didn\'t clock in', still_in: 'Still clocked in', no_out: 'Didn\'t clock out',
  approve: 'To approve', claim_in: 'Arrival to approve', sheet: 'Timesheet to approve', working: 'Working', not_started: 'Not started yet', done: 'Done', leave: 'On leave', off: 'Off',
}
const KIND_PILL: Record<Kind, string> = {
  not_in: 'bg-red-50 text-red-700', absent: 'bg-red-50 text-red-700', still_in: 'bg-amber-50 text-amber-700',
  no_out: 'bg-amber-50 text-amber-700', approve: 'bg-violet-50 text-violet-700', claim_in: 'bg-violet-50 text-violet-700', sheet: 'bg-violet-50 text-violet-700', working: 'bg-blue-50 text-blue-700',
  not_started: 'bg-blue-50 text-blue-700', done: 'bg-emerald-50 text-emerald-700', leave: 'bg-violet-50 text-violet-700',
  off: 'bg-slate-100 text-slate-700',
}

type Row = {
  key: string
  person: Person
  shift: AttentionShift | null
  day: string
  kind: Kind
  inAt: string | null
  outAt: string | null
  lateMin: number
  detail: string
  approval: Approval | null
  claim: LateClaim | null
  sheet?: SheetReq | null
  prefill: CorrectAttendancePrefill
}

const SHIFT_COLS = 'id, name, start_time, end_time, break_minutes, ot_start_time, works_saturday, weekend_start_time, weekend_end_time, weekend_ot_start_time, works_sunday, sunday_start_time, sunday_end_time, sunday_ot_start_time'
const GRACE_MIN = 15
const PAGE = 100

const hhmm = (t: string | null | undefined) => {
  const m = (t ?? '').match(/^(\d{1,2}):(\d{2})/)
  return m ? `${m[1].padStart(2, '0')}:${m[2]}` : ''
}
const mins = (t: string | null | undefined) => {
  const m = (t ?? '').match(/^(\d{1,2}):(\d{2})/)
  return m ? Number(m[1]) * 60 + Number(m[2]) : null
}
const clock = (n: number) => `${String(Math.floor((((n % 1440) + 1440) % 1440) / 60)).padStart(2, '0')}:${String(((n % 60) + 60) % 60).padStart(2, '0')}`

function zoned(d: Date, timeZone: string) {
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false }).formatToParts(d)
  const get = (k: string) => parts.find(p => p.type === k)?.value ?? ''
  return { date: `${get('year')}-${get('month')}-${get('day')}`, minutes: (Number(get('hour')) % 24) * 60 + Number(get('minute')) }
}
const weekdayOf = (iso: string) => new Date(`${iso}T12:00:00Z`).getUTCDay()
const addDays = (iso: string, n: number) => { const d = new Date(`${iso}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10) }
function daysBetween(from: string, to: string): string[] {
  const out: string[] = []
  for (let d = from; d <= to && out.length < 62; d = addDays(d, 1)) out.push(d)
  return out
}
const dayLabel = (iso: string) => new Date(`${iso}T12:00:00`).toLocaleDateString('en-ZA', { weekday: 'short', day: 'numeric', month: 'short' })

/** The hours a shift asks for on a weekday (0 = Sunday), or null when it's a day off. */
export function hoursOn(s: AttentionShift | null | undefined, weekday: number): { start: number; end: number } | null {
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
  return { start: a, end: b <= a ? b + 1440 : b }
}

const range = (from?: string | null, to?: string | null) => (hhmm(from) && hhmm(to) ? `${hhmm(from)}–${hhmm(to)}` : '')
const satText = (s: AttentionShift) => (s.works_saturday ? range(s.weekend_start_time, s.weekend_end_time) || range(s.start_time, s.end_time) : '')
const sunText = (s: AttentionShift) => (s.works_sunday ? range(s.sunday_start_time, s.sunday_end_time) || range(s.start_time, s.end_time) : '')
function weekendLine(s: AttentionShift): string {
  const sat = satText(s), sun = sunText(s)
  if (!sat && !sun) return 'Sat, Sun off'
  return [sat ? `Sat ${sat}` : 'Sat off', sun ? `Sun ${sun}` : 'Sun off'].join(' · ')
}
function weekendOtLine(s: AttentionShift): string {
  const parts = [
    s.works_saturday && hhmm(s.weekend_ot_start_time) ? `Sat ${hhmm(s.weekend_ot_start_time)}` : '',
    s.works_sunday && hhmm(s.sunday_ot_start_time) ? `Sun ${hhmm(s.sunday_ot_start_time)}` : '',
  ].filter(Boolean)
  return parts.join(' · ')
}
/** One-line summary (used elsewhere). */
export function shiftSummary(s: AttentionShift | null | undefined): string {
  if (!s) return 'No hours set'
  return `Mon–Fri ${range(s.start_time, s.end_time) || '—'} · ${weekendLine(s)}`
}

type Preset = 'today' | 'yesterday' | 'week' | 'month' | 'custom'
const PRESETS: { id: Preset; label: string }[] = [
  { id: 'today', label: 'Today' }, { id: 'yesterday', label: 'Yesterday' }, { id: 'week', label: 'This week' },
  { id: 'month', label: 'This month' }, { id: 'custom', label: 'Custom' },
]
function presetRange(p: Preset, today: string, custom: { from: string; to: string }): { from: string; to: string } {
  if (p === 'today') return { from: today, to: today }
  if (p === 'yesterday') { const y = addDays(today, -1); return { from: y, to: y } }
  if (p === 'week') return { from: addDays(today, -((weekdayOf(today) + 6) % 7)), to: today }
  if (p === 'month') return { from: `${today.slice(0, 8)}01`, to: today }
  const from = custom.from || today
  const to = custom.to && custom.to >= from ? custom.to : from
  return { from, to: to > today ? today : to }
}

const STATUS_TABS = [
  statusTab('attention', 'Needs attention', ATTENTION, 'red'),
  statusTab('all', 'All', [], 'slate'),
  statusTab('not_in', 'Not clocked in', ['not_in', 'absent'], 'red'),
  statusTab('still_in', 'Still clocked in', ['still_in', 'no_out'], 'amber'),
  statusTab('approve', 'To approve', ['approve', 'claim_in', 'sheet'], 'purple'),
  statusTab('done', 'Done', ['done', 'working', 'not_started'], 'green'),
  statusTab('away', 'Leave / off', ['leave', 'off'], 'gray'),
]
const STATUS_OPTIONS = (Object.keys(KIND_LABEL) as Kind[]).map(k => ({ id: k, label: KIND_LABEL[k] }))

const REMINDER_NAME: Record<string, string> = { soon_in: '5 min before', start_in: 'at start', not_in_1: '15 min late', not_in_2: '1 hour late' }

/** "Says arrived 07:35 (tapped 08:40): reason · reminders 07:25 ✓, 07:30 ✓ · opened app 07:52 · 2nd claim this month" */
function claimDetail(c: LateClaim): string {
  const ev = c.evidence ?? {}
  const rem = (ev.reminders ?? []).map(r => `${r.at}${r.delivered > 0 ? ' ✓' : ' ✗'}`)
  const n = ev.month_count ?? 1
  return [
    `says arrived ${hhmm(c.claimed_time)}${c.reason ? `: "${c.reason}"` : ''}`,
    rem.length ? `reminders ${rem.join(', ')}` : 'no reminders sent',
    ev.first_opened ? `opened app ${ev.first_opened}` : 'app not opened before',
    `${n}${n === 1 ? 'st' : n === 2 ? 'nd' : n === 3 ? 'rd' : 'th'} claim this month`,
  ].join(' · ')
}

export type AttentionInput = {
  people: Person[]; shifts: Map<string, AttentionShift>; punches: Punch[]; leaves: Leave[]; marks: Mark[]
  approvals: Approval[]; sent: Sent[]; reminders: Map<string, ReminderRow>; remindersReady: boolean
  claims?: LateClaim[]
  /** Workers' timesheets waiting for HR. */
  sheets?: SheetReq[]
  /** Also show waiting timesheets for days before these dates (the Needs attention screen; not Payroll counts). */
  allWaitingSheets?: boolean
  from: string; to: string; today: { date: string; minutes: number }; timeZone: string
}

/** One row per employee per day with what's wrong (shared by Needs attention and Payroll). */
export function buildAttentionRows({ people, shifts, punches, leaves, marks, approvals, sent, reminders, remindersReady, claims = [], sheets = [], allWaitingSheets = false, from, to, today, timeZone }: AttentionInput): Row[] {
  const byPersonDay = new Map<string, Punch[]>()
  const lastBefore = new Map<string, Punch>()
  for (const p of punches) {
    const d = zoned(new Date(p.date_time), timeZone).date
    const k = `${p.employee_id}|${d}`
    const list = byPersonDay.get(k) ?? []
    list.push(p)
    byPersonDay.set(k, list)
    if (d < from) lastBefore.set(p.employee_id, p)
  }
  const apByOut = new Map<string, Approval>()
  for (const a of approvals) apByOut.set(`${a.employee_id}|${a.day}`, a)
  const claimOn = new Map<string, LateClaim>()
  for (const c of claims) if (c.status !== 'not_claimed') claimOn.set(`${c.employee_id}|${c.day}`, c)
  const sheetOn = new Map<string, SheetReq>()
  for (const r of sheets) if (r.status === 'waiting') sheetOn.set(`${r.employee_id}|${r.work_date}`, r)
  const usedSheets = new Set<string>()
  const sheetRow = (person: Person, shift: AttentionShift | null, r: SheetReq, key: string): Row => {
    usedSheets.add(r.id)
    const t = (iso: string) => clock(zoned(new Date(iso), timeZone).minutes)
    return { key, person, shift, day: r.work_date, kind: 'sheet', inAt: null, outAt: null, lateMin: 0, approval: null, claim: null, sheet: r,
      detail: `forgot to clock in · says ${t(r.time_in)}–${t(r.time_out)}${r.reason ? `: "${r.reason}"` : ''}`, prefill: {} }
  }
  const leaveOn = (id: string, d: string) => leaves.find(l => l.employee_id === id && l.start_date <= d && l.end_date >= d) ?? null
  const markOn = (id: string, d: string) => marks.find(m => m.employee_id === id && m.day === d) ?? null
  const reminded = (id: string, d: string, prefix: string) => sent
    .filter(s => s.employee_id === id && s.day === d && s.kind.startsWith(prefix))
    .map(s => new Date(s.sent_at).toLocaleTimeString('en-GB', { timeZone, hour: '2-digit', minute: '2-digit', hour12: false }))

  const out: Row[] = []
  for (const person of people) {
    const shift = person.shift_template_id ? shifts.get(person.shift_template_id) ?? null : null
    // Not required to clock in (Pay full monthly salary): a missing clock-in or clock-out is nothing to fix (23 Dec 2026).
    const noClockIn = person.pay_full_monthly_salary === true
    // Still clocked in from a day before these dates: show that day too, so it isn't missed.
    const prev = lastBefore.get(person.id)
    if (prev && prev.type === 'in' && !noClockIn) {
      const d = zoned(new Date(prev.date_time), timeZone)
      out.push({ key: `${person.id}|${d.date}`, person, shift, day: d.date, kind: 'no_out', inAt: prev.date_time, outAt: null, lateMin: 0,
        detail: 'never clocked out', approval: null, claim: null, prefill: { employeeId: person.id, workDate: d.date, timeIn: clock(d.minutes), mode: 'out_only' } })
    }
    for (const day of daysBetween(from, to)) {
      if (day > today.date) continue
      const list = byPersonDay.get(`${person.id}|${day}`) ?? []
      const hours = hoursOn(shift, weekdayOf(day))
      const ins = list.filter(p => p.type === 'in')
      const outs = list.filter(p => p.type === 'out')
      const firstIn = ins[0] ?? null
      const last = list[list.length - 1] ?? null
      const ap = apByOut.get(`${person.id}|${day}`) ?? null
      const lv = leaveOn(person.id, day)
      const mk = markOn(person.id, day)
      const inMin = firstIn ? zoned(new Date(firstIn.date_time), timeZone).minutes : null
      const lateMin = hours && inMin != null ? Math.max(0, inMin - hours.start) : 0
      const cl = claimOn.get(`${person.id}|${day}`) ?? null
      const base = { key: `${person.id}|${day}`, person, shift, day, approval: ap, claim: cl, lateMin,
        inAt: firstIn?.date_time ?? null, outAt: last && last.type === 'out' ? last.date_time : (outs[outs.length - 1]?.date_time ?? null) }
      const isToday = day === today.date
      const sh = sheetOn.get(`${person.id}|${day}`)
      if (sh) {
        // The worker sent a timesheet for this day: HR approves or declines it.
        out.push(sheetRow(person, shift, sh, list.length ? `${person.id}|${day}|sheet` : `${person.id}|${day}`))
        if (!list.length) continue
      }

      if (!list.length) {
        if (lv) { out.push({ ...base, kind: 'leave', detail: (lv.leave_type ?? 'leave').replace(/_/g, ' '), prefill: {} }); continue }
        if (mk) { out.push({ ...base, kind: 'off', detail: mk.note ?? 'marked off by HR', prefill: {} }); continue }
        if (!hours) continue   // not a working day for them
        if (noClockIn) continue  // not required to clock in
        if (isToday && today.minutes < hours.start + GRACE_MIN) {
          out.push({ ...base, kind: 'not_started', detail: `shift starts ${clock(hours.start)}`, prefill: {} }); continue
        }
        const r = reminded(person.id, day, 'not_in')
        const rem = reminders.get(person.id)
        out.push({
          ...base, kind: isToday ? 'not_in' : 'absent',
          detail: `shift ${isToday ? 'started' : 'was'} ${clock(hours.start)}${r.length ? ` · reminded ${r.join(', ')}` : remindersReady && (!rem || rem.phones === 0) ? ' · reminders off' : ''}`,
          prefill: { employeeId: person.id, workDate: day, timeIn: clock(hours.start), mode: 'in_only' },
        })
        continue
      }

      if (cl && cl.status === 'waiting') {
        out.push({ ...base, kind: 'claim_in', detail: claimDetail(cl), prefill: {} })
        continue
      }
      if (ap && ap.status === 'waiting') {
        out.push({
          ...base, kind: 'approve', outAt: null,
          detail: ap.worker_time ? `forgot to clock out · says ${hhmm(ap.worker_time)}${ap.worker_reason ? `: "${ap.worker_reason}"` : ''}` : 'closed at midnight · no time given yet',
          prefill: {},
        })
        continue
      }
      if (last && last.type === 'in' && noClockIn) {
        out.push({ ...base, kind: isToday ? 'working' : 'done', outAt: null, detail: isToday ? 'clocked in' : 'no clock-out (not required to clock in)', prefill: {} })
        continue
      }
      if (last && last.type === 'in') {
        if (!isToday) {
          out.push({ ...base, kind: 'no_out', outAt: null, detail: 'never clocked out',
            prefill: { employeeId: person.id, workDate: day, timeIn: clock(inMin ?? 0), mode: 'out_only' } })
          continue
        }
        const expected = hours && inMin != null ? Math.max(hours.end, inMin + (hours.end - hours.start)) : null
        const rem = reminders.get(person.id)
        if (expected != null && today.minutes >= expected + GRACE_MIN && !rem?.still_working) {
          const r = reminded(person.id, day, 'still_in')
          out.push({ ...base, kind: 'still_in', outAt: null,
            detail: `expected out ${clock(expected)}${r.length ? ` · reminded ${r.join(', ')}` : ''}`,
            prefill: { employeeId: person.id, workDate: day, timeIn: clock(inMin ?? 0), timeOut: clock(Math.min(today.minutes, 1439)), mode: 'out_only' } })
        } else {
          out.push({ ...base, kind: 'working', outAt: null, detail: rem?.still_working ? 'still working (overtime)' : 'clocked in', prefill: {} })
        }
        continue
      }
      const notes = [ap?.status === 'approved' ? `finish time approved (${hhmm(ap.approved_time)})` : '',
        cl?.status === 'approved' ? `arrival ${hhmm(cl.claimed_time)} approved` : cl?.status === 'declined' ? `said arrived ${hhmm(cl.claimed_time)} · declined` : ''].filter(Boolean)
      out.push({ ...base, kind: 'done', detail: notes.join(' · '), prefill: {} })
    }
  }
  // Waiting timesheets for earlier days, so HR sees them whichever dates are picked.
  if (allWaitingSheets) {
    const byId = new Map(people.map(p => [p.id, p]))
    for (const r of sheets) {
      const person = byId.get(r.employee_id)
      if (r.status !== 'waiting' || usedSheets.has(r.id) || !person || r.work_date > today.date) continue
      out.push(sheetRow(person, person.shift_template_id ? shifts.get(person.shift_template_id) ?? null : null, r, `${person.id}|${r.work_date}|sheet`))
    }
  }
  return out
}

/** Every row of a query, 1,000 at a time (the server sends at most 1,000 per request). */
async function fetchAll<T>(page: (from: number, to: number) => PromiseLike<{ data: unknown; error: { message: string } | null }>): Promise<{ data: T[]; error: string | null }> {
  const out: T[] = []
  for (let from = 0; from < 200_000; from += 1000) {
    const { data, error } = await page(from, from + 999)
    if (error) return { data: out, error: error.message }
    const rows = (data ?? []) as T[]
    out.push(...rows)
    if (rows.length < 1000) break
  }
  return { data: out, error: null }
}

export type AttentionData = {
  error: string | null
  people: Person[]; shifts: Map<string, AttentionShift>; punches: Punch[]; leaves: Leave[]; marks: Mark[]
  approvals: Approval[]; sent: Sent[]; reminders: Map<string, ReminderRow>; remindersReady: boolean
  claims: LateClaim[]
  sheets: SheetReq[]
  settings: ReminderSettings | null
}

/** Everything Needs attention needs for these dates (optionally one person). Shared with Payroll. */
export async function loadAttentionData(
  supabase: ReturnType<typeof createClient>,
  companyId: string,
  from: string,
  to: string,
  opts?: { scope?: Set<string> | null; employeeId?: string },
): Promise<AttentionData> {
  const one = opts?.employeeId
  // Punches from the day before (a shift still open from then) to the day after (UTC edges).
  const since = new Date(`${addDays(from, -1)}T00:00:00Z`).toISOString()
  const until = new Date(`${addDays(to, 1)}T23:59:59Z`).toISOString()
  const people = () => { let q = supabase.from('employees').select('id, name, surname, employee_number, shift_template_id, pay_full_monthly_salary').eq('company_id', companyId).eq('is_active', true); if (one) q = q.eq('id', one); return q }
  const punchQ = (a: number, b: number) => { let q = supabase.from('time_punches').select('id, employee_id, type, date_time, notes, address').eq('company_id', companyId).gte('date_time', since).lte('date_time', until); if (one) q = q.eq('employee_id', one); return q.order('date_time', { ascending: true }).order('id').range(a, b) }
  const leaveQ = () => { let q = supabase.from('leave_requests').select('employee_id, start_date, end_date, leave_type').eq('company_id', companyId).eq('status', 'approved').lte('start_date', to).gte('end_date', from); if (one) q = q.eq('employee_id', one); return q }
  const markQ = () => { let q = supabase.from('attendance_day_marks').select('employee_id, day, note').eq('company_id', companyId).eq('kind', 'off').gte('day', from).lte('day', to); if (one) q = q.eq('employee_id', one); return q }
  const apQ = () => { let q = supabase.from('attendance_approvals').select('id, employee_id, day, in_punch_id, worker_time, worker_reason, status, approved_time').eq('company_id', companyId).gte('day', from).lte('day', to); if (one) q = q.eq('employee_id', one); return q }
  // Claims from the start of the month too, so "nth claim this month" is right.
  const claimQ = () => { let q = supabase.from('late_in_claims').select('id, employee_id, day, in_punch_id, tapped_at, shift_start, claimed_time, reason, status, evidence').eq('company_id', companyId).gte('day', `${from.slice(0, 7)}-01`).lte('day', to); if (one) q = q.eq('employee_id', one); return q }
  // Waiting timesheets from the last 2 months (shown whichever dates are picked), and any in these dates.
  const sheetQ = () => { let q = supabase.from('timesheet_requests' as never).select('id, employee_id, work_date, time_in, time_out, reason, status').eq('company_id', companyId).eq('status', 'waiting').gte('work_date', addDays(from < addDays(to, -62) ? from : addDays(to, -62), 0)).lte('work_date', to); if (one) q = q.eq('employee_id', one); return q }
  const sentQ = () => { let q = supabase.from('clock_reminders_sent').select('employee_id, day, kind, sent_at, phones, delivered').eq('company_id', companyId).gte('day', from).lte('day', to); if (one) q = q.eq('employee_id', one); return q }
  const [emp, sh, pu, lv, off, ap, rem, se, st, cl, ts] = await Promise.all([
    fetchAll<Person>((a, b) => people().order('id').range(a, b)),
    supabase.from('employee_shift_templates').select(SHIFT_COLS).eq('company_id', companyId),
    fetchAll<Punch>(punchQ),
    fetchAll<Leave>((a, b) => leaveQ().range(a, b)),
    fetchAll<Mark>((a, b) => markQ().range(a, b)),
    fetchAll<Approval>((a, b) => apQ().range(a, b)),
    supabase.rpc('hr_reminder_status', { p_company_id: companyId }),
    fetchAll<Sent>((a, b) => sentQ().range(a, b)),
    supabase.from('clock_reminder_settings').select('enabled, first_after_min, second_after_min, still_after_min, repeat_min, close_at_midnight').eq('company_id', companyId).maybeSingle(),
    fetchAll<LateClaim>((a, b) => claimQ().range(a, b)),
    fetchAll<SheetReq>((a, b) => sheetQ().order('id').range(a, b)),
  ])
  const error = emp.error || sh.error?.message || pu.error || lv.error || off.error || null
  const scope = opts?.scope ?? null
  return {
    error,
    people: emp.data.filter(p => !scope || scope.has(p.id)).sort((a, b) => `${a.name} ${a.surname}`.localeCompare(`${b.name} ${b.surname}`)),
    shifts: new Map(((sh.data ?? []) as AttentionShift[]).map(s => [s.id, s])),
    punches: pu.data,
    leaves: lv.data,
    marks: off.data,
    approvals: ap.error ? [] : ap.data,
    sent: se.error ? [] : se.data,
    reminders: rem.error ? new Map() : new Map(((rem.data ?? []) as ReminderRow[]).map(r => [r.employee_id, r])),
    remindersReady: !rem.error,
    claims: cl.error ? [] : cl.data.filter(c => c.day >= from),
    sheets: ts.error ? [] : ts.data,
    settings: st.error ? null : ((st.data as ReminderSettings | null) ?? { enabled: false, first_after_min: 15, second_after_min: 60, still_after_min: 15, repeat_min: 60, close_at_midnight: false }),
  }
}

/** How many days need fixing per person for these dates (Payroll list and payslip). */
export async function loadAttentionCounts(
  supabase: ReturnType<typeof createClient>,
  companyId: string,
  from: string,
  to: string,
  timeZone: string,
  employeeId?: string,
): Promise<Map<string, number>> {
  const d = await loadAttentionData(supabase, companyId, from, to, { employeeId })
  const today = zoned(new Date(), timeZone)
  const rows = buildAttentionRows({ ...d, from, to: to > today.date ? today.date : to, today, timeZone })
  const out = new Map<string, number>()
  for (const r of rows) if (ATTENTION.includes(r.kind)) out.set(r.person.id, (out.get(r.person.id) ?? 0) + 1)
  return out
}

export function NeedsAttention({
  companyId,
  timeZone,
  scope,
  onCorrect,
  onCount,
  active = true,
  fixedEmployeeId,
  fixedRange,
}: {
  companyId: string
  timeZone: string
  /** Employees this HR person may see (null = everyone). */
  scope: Set<string> | null
  onCorrect: (p: CorrectAttendancePrefill) => void
  onCount?: (n: number) => void
  /** True while the tab is showing: it reloads when opened. */
  active?: boolean
  /** Payslip: only this person, only these dates (no date buttons or search). */
  fixedEmployeeId?: string
  fixedRange?: { from: string; to: string }
}) {
  const [now, setNow] = useState(() => new Date())
  const today = zoned(now, timeZone)

  const [preset, setPreset] = useState<Preset>('today')
  const [custom, setCustom] = useState({ from: '', to: '' })
  const [search, setSearch] = useState('')
  const [tab, setTab] = useState('attention')
  const [statusCol, setStatusCol] = useState<string[]>([])
  const [remCol, setRemCol] = useState<string[]>([])
  const [shown, setShown] = useState(PAGE)

  const picked = presetRange(preset, today.date, custom)
  const from = fixedRange ? fixedRange.from : picked.from
  const to = fixedRange ? (fixedRange.to > today.date ? today.date : fixedRange.to) : picked.to

  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [people, setPeople] = useState<Person[]>([])
  const [shifts, setShifts] = useState<Map<string, AttentionShift>>(new Map())
  const [punches, setPunches] = useState<Punch[]>([])
  const [leaves, setLeaves] = useState<Leave[]>([])
  const [marks, setMarks] = useState<Mark[]>([])
  const [sent, setSent] = useState<Sent[]>([])
  const [reminders, setReminders] = useState<Map<string, ReminderRow>>(new Map())
  const [remindersReady, setRemindersReady] = useState(false)
  const [approvals, setApprovals] = useState<Approval[]>([])
  const [claims, setClaims] = useState<LateClaim[]>([])
  const [sheets, setSheets] = useState<SheetReq[]>([])
  const [settings, setSettings] = useState<ReminderSettings | null>(null)
  const [todayCount, setTodayCount] = useState<number | null>(null)

  const [editing, setEditing] = useState<Person | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [story, setStory] = useState<Row | null>(null)

  const load = useCallback(async () => {
    setError(null)
    const d = await loadAttentionData(createClient(), companyId, from, to, { scope, employeeId: fixedEmployeeId })
    if (d.error) { setError(d.error); setLoading(false); return }
    setPeople(d.people)
    setShifts(d.shifts)
    setPunches(d.punches)
    setLeaves(d.leaves)
    setMarks(d.marks)
    setApprovals(d.approvals)
    setClaims(d.claims)
    setSheets(d.sheets)
    setReminders(d.reminders)
    setRemindersReady(d.remindersReady)
    setSent(d.sent)
    if (d.settings) setSettings(d.settings)
    setNow(new Date())
    setLoading(false)
  }, [companyId, scope, from, to, fixedEmployeeId])

  useEffect(() => { void load() }, [load])
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { if (active) void load() }, [active])
  useEffect(() => {
    const timer = window.setInterval(() => { void load() }, 60_000)
    return () => window.clearInterval(timer)
  }, [load])

  const rows = useMemo<Row[]>(() => buildAttentionRows({ people, shifts, punches, leaves, marks, approvals, sent, reminders, remindersReady, claims, sheets, allWaitingSheets: !fixedRange, from, to, today, timeZone }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [people, shifts, punches, leaves, marks, approvals, claims, sheets, sent, reminders, remindersReady, from, to, today.date, today.minutes, timeZone, fixedRange])

  // The tab's number: what needs fixing today (whatever dates are being looked at).
  useEffect(() => {
    if (fixedRange || (from === today.date && to === today.date)) setTodayCount(rows.filter(r => ATTENTION.includes(r.kind)).length)
  }, [rows, from, to, today.date])
  useEffect(() => { if (todayCount != null) onCount?.(todayCount) }, [todayCount, onCount])

  const searched = useMemo(() => rows.filter(r =>
    (!search || matchText(`${r.person.name} ${r.person.surname} ${r.person.employee_number ?? ''}`, search))
    && (!statusCol.length || statusCol.includes(r.kind))
    && (!remCol.length || remCol.includes((reminders.get(r.person.id)?.phones ?? 0) > 0 ? 'on' : 'off'))
  ), [rows, search, statusCol, remCol, reminders])
  const counts = useMemo(() => {
    const c: Record<string, number> = {}
    for (const t of STATUS_TABS) c[t.id] = t.id === 'all' ? searched.length : searched.filter(r => (t.match ?? []).includes(r.kind)).length
    return c
  }, [searched])
  const visible = useMemo(() => {
    const t = STATUS_TABS.find(x => x.id === tab)
    return tab === 'all' || !t ? searched : searched.filter(r => (t.match ?? []).includes(r.kind))
  }, [searched, tab])
  useEffect(() => { setShown(PAGE) }, [tab, search, from, to, statusCol, remCol])

  const filtersOn = preset !== 'today' || !!search || tab !== 'attention' || statusCol.length > 0 || remCol.length > 0
  function reset() { setPreset('today'); setCustom({ from: '', to: '' }); setSearch(''); setTab('attention'); setStatusCol([]); setRemCol([]) }

  const usersOf = useMemo(() => {
    const m = new Map<string, number>()
    for (const p of people) if (p.shift_template_id) m.set(p.shift_template_id, (m.get(p.shift_template_id) ?? 0) + 1)
    return m
  }, [people])

  async function markOff(r: Row) {
    setBusy(r.key)
    const { error: e } = await createClient().rpc('hr_mark_day_off', { p_company_id: companyId, p_employee_id: r.person.id, p_day: r.day, p_off: true, p_note: null })
    setBusy(null)
    if (e) { setError(e.message); return }
    await load()
  }
  async function approve(a: Approval, time: string) {
    setBusy(a.id)
    const supabase = createClient()
    const { error: e } = await supabase.rpc('hr_approve_finish_time', { p_approval_id: a.id, p_time: time || null })
    setBusy(null)
    if (e) { setError(e.message); return }
    void syncPayslipForDay(supabase, companyId, a.employee_id, a.day)
    await load()
  }

  async function decideClaim(c: LateClaim, ok: boolean) {
    if (!ok && !window.confirm(`Decline? Their clock-in stays at ${t(c.tapped_at)}.`)) return
    setBusy(c.id)
    const supabase = createClient()
    const { error: e } = await supabase.rpc('hr_decide_late_in', { p_claim_id: c.id, p_approve: ok, p_note: null })
    setBusy(null)
    if (e) { setError(e.message); return }
    if (ok) void syncPayslipForDay(supabase, companyId, c.employee_id, c.day)
    await load()
  }

  async function decideSheet(r: SheetReq, ok: boolean) {
    if (!ok && !window.confirm('Decline this timesheet? The day stays without clock records.')) return
    setBusy(r.id)
    const supabase = createClient()
    const { error: e } = await supabase.rpc('hr_decide_timesheet' as never, { p_request_id: r.id, p_approve: ok, p_note: null } as never)
    setBusy(null)
    if (e) { setError(e.message.includes('NOT_ALLOWED') ? 'Only HR can approve timesheets.' : e.message); return }
    if (ok) void syncPayslipForDay(supabase, companyId, r.employee_id, r.work_date)
    await load()
  }

  const t = (iso: string | null) => iso ? new Date(iso).toLocaleTimeString('en-GB', { timeZone, hour: '2-digit', minute: '2-digit', hour12: false }) : ''
  const TD = `${MONEY_TD} !text-[11px]`
  const TH = `${MONEY_TH} !text-[10px]`
  const btn = 'h-6 px-2 rounded-md border border-border bg-surface text-[10.5px] font-semibold text-text-primary hover:bg-background whitespace-nowrap'
  const btnP = 'h-6 px-2 rounded-md bg-primary text-white text-[10.5px] font-semibold hover:opacity-90 whitespace-nowrap'

  return (
    <div className="space-y-2.5">
      {error && <p className="text-error text-[13px]">{error}</p>}

      {!fixedRange && <div className="flex items-center gap-1.5 flex-wrap">
        {PRESETS.map(p => (
          <button key={p.id} type="button" onClick={() => setPreset(p.id)}
            className={`h-7 px-2.5 rounded-md border text-[11px] font-semibold ${preset === p.id ? 'bg-blue-600 text-white border-blue-600' : 'bg-surface border-border text-text-primary hover:bg-background'}`}>
            {p.label}
          </button>
        ))}
        {preset === 'custom' && (
          <span className="flex items-center gap-1.5">
            <input type="date" value={custom.from || from} max={today.date} onChange={e => setCustom(c => ({ ...c, from: e.target.value }))} className="h-7 px-2 bg-surface border border-border rounded-md text-[11px]" />
            <span className="text-text-secondary text-[11px]">to</span>
            <input type="date" value={custom.to || to} max={today.date} onChange={e => setCustom(c => ({ ...c, to: e.target.value }))} className="h-7 px-2 bg-surface border border-border rounded-md text-[11px]" />
          </span>
        )}
        {preset !== 'custom' && <span className="text-[11px] text-text-secondary ml-1">{from === to ? dayLabel(from) : `${dayLabel(from)} – ${dayLabel(to)}`}</span>}
      </div>}

      <div className="flex items-center gap-2 flex-wrap">
        {!fixedEmployeeId && <div className="flex items-center gap-1.5 h-8 px-2 bg-surface border border-border rounded-sm flex-1 min-w-[180px] max-w-xs">
          <span className="material-icons text-text-disabled text-[16px]">search</span>
          <input type="search" placeholder="Search employee name or number…" value={search} onChange={e => setSearch(e.target.value)}
            className="flex-1 min-w-0 text-[12px] text-text-primary placeholder:text-text-disabled bg-transparent focus:outline-none" />
        </div>}
        <StatusFilterTabs tabs={STATUS_TABS} value={tab} counts={counts} onChange={setTab} />
        <ResetFiltersButton disabled={!filtersOn} onReset={reset} />
      </div>

      <div className="bg-surface rounded-lg border border-divider overflow-x-auto">
        {loading ? (
          <div className="py-12 text-center text-[12px] text-text-disabled">Loading…</div>
        ) : (
          <table className="w-full">
            <thead><tr>
              <th className={`${TH} text-left`}><TextHeaderFilter label="Employee" value={search} onChange={setSearch} placeholder="Name or number" /></th>
              <th className={`${TH} text-left`}>Date</th>
              <th className={`${TH} text-left`}>Hours</th>
              <th className={`${TH} text-left max-sm:hidden`}>Overtime from</th>
              <th className={`${TH} text-left`}>In</th>
              <th className={`${TH} text-left`}>Out</th>
              <th className={`${TH} text-left`}><StatusHeaderFilter label="Status" options={STATUS_OPTIONS} selected={statusCol} onChange={setStatusCol} /></th>
              {remindersReady && (
                <th className={`${TH} text-left max-sm:hidden`}>
                  <StatusHeaderFilter label="Reminders" options={[{ id: 'on', label: 'On' }, { id: 'off', label: 'Off' }]} selected={remCol} onChange={setRemCol} />
                </th>
              )}
              <th className={`${TH} text-right`}></th>
            </tr></thead>
            <tbody>
              {visible.length === 0 && (
                <tr><td colSpan={9} className="py-8 text-center text-[12px] text-text-secondary">Nothing here for these dates and filters.</td></tr>
              )}
              {visible.slice(0, shown).map(r => {
                const s = r.shift
                const rem = reminders.get(r.person.id)
                return (
                  <tr key={r.key} className="border-b border-divider last:border-0 align-top">
                    <td className={TD}>
                      <Link href={`/dashboard/employees/${r.person.id}`} className="font-semibold text-text-primary hover:text-primary hover:underline">{r.person.name} {r.person.surname}</Link>
                      {r.person.employee_number && <span className="block text-[10px] text-text-secondary font-mono">{r.person.employee_number}</span>}
                    </td>
                    <td className={`${TD} text-text-primary`}>{dayLabel(r.day)}</td>
                    <td className={TD}>
                      {s ? (
                        <>
                          <span className="text-text-primary">Mon–Fri {range(s.start_time, s.end_time) || '—'}</span>
                          <button type="button" onClick={() => setEditing(r.person)} className="ml-1.5 text-[10.5px] font-semibold text-primary hover:underline">Edit</button>
                          <span className="block text-[10px] text-text-secondary">{weekendLine(s)}</span>
                        </>
                      ) : (
                        <>
                          <span className="text-red-600">No hours set</span>
                          <button type="button" onClick={() => setEditing(r.person)} className="ml-1.5 text-[10.5px] font-semibold text-primary hover:underline">Set</button>
                        </>
                      )}
                    </td>
                    <td className={`${TD} max-sm:hidden`}>
                      {s ? <><span className="text-text-primary">{hhmm(s.ot_start_time) || '—'}</span>
                        {weekendOtLine(s) && <span className="block text-[10px] text-text-secondary">{weekendOtLine(s)}</span>}</> : '—'}
                    </td>
                    <td className={TD}>
                      {r.inAt ? (
                        <span className={r.lateMin > 0 ? 'text-red-600 font-semibold' : 'text-emerald-700 font-semibold'}>
                          {t(r.inAt)}{r.lateMin > 0 && <span className="block text-[10px]">Late {r.lateMin}m</span>}
                        </span>
                      ) : <span className="text-text-secondary">—</span>}
                    </td>
                    <td className={TD}>
                      {r.kind === 'approve' && r.approval ? (
                        <ApproveTime a={r.approval} busy={busy === r.approval.id} onApprove={time => void approve(r.approval!, time)} />
                      ) : r.outAt ? <span className="text-text-primary">{t(r.outAt)}</span> : <span className="text-text-secondary">—</span>}
                    </td>
                    <td className={`${TD} whitespace-normal min-w-[190px]`}>
                      <button type="button" onClick={() => setStory(r)} className="text-left group" title="See what happened that day">
                        <span className={`text-[10px] font-semibold px-1.5 py-0.5 rounded-full ${KIND_PILL[r.kind]}`}>{KIND_LABEL[r.kind]}</span>
                        {r.detail && <span className="block text-[10.5px] text-text-secondary mt-0.5 line-clamp-2 group-hover:underline">{r.detail}</span>}
                        {!r.detail && <span className="block text-[10px] text-primary mt-0.5 group-hover:underline">Details</span>}
                      </button>
                    </td>
                    {remindersReady && (
                      <td className={`${TD} max-sm:hidden`}>
                        <span className={`text-[10px] font-semibold px-1.5 py-0.5 rounded-full ${rem && rem.phones > 0 ? 'bg-emerald-50 text-emerald-700' : 'bg-amber-50 text-amber-700'}`}>
                          {rem && rem.phones > 0 ? 'On' : 'Off'}
                        </span>
                      </td>
                    )}
                    <td className={`${TD} text-right`}>
                      <div className="flex gap-1 justify-end">
                        {(r.kind === 'not_in' || r.kind === 'absent') && (
                          <>
                            <button type="button" className={btnP} onClick={() => onCorrect(r.prefill)}>Add clock-in</button>
                            <Link href={`/dashboard/leave/apply?employeeId=${r.person.id}`} className={`${btn} inline-flex items-center`}>On leave</Link>
                            <button type="button" className={btn} disabled={busy === r.key} onClick={() => void markOff(r)}>Off</button>
                          </>
                        )}
                        {r.kind === 'claim_in' && r.claim && (
                          <>
                            <button type="button" className="h-6 px-2 rounded-md bg-emerald-600 text-white text-[10.5px] font-semibold disabled:opacity-50 whitespace-nowrap" disabled={busy === r.claim.id} onClick={() => void decideClaim(r.claim!, true)}>Approve {hhmm(r.claim.claimed_time)}</button>
                            <button type="button" className={btn} disabled={busy === r.claim.id} onClick={() => void decideClaim(r.claim!, false)}>Decline</button>
                          </>
                        )}
                        {r.kind === 'sheet' && r.sheet && (
                          <>
                            <button type="button" className="h-6 px-2 rounded-md bg-emerald-600 text-white text-[10.5px] font-semibold disabled:opacity-50 whitespace-nowrap" disabled={busy === r.sheet.id} onClick={() => void decideSheet(r.sheet!, true)}>Approve {t(r.sheet.time_in)}–{t(r.sheet.time_out)}</button>
                            <button type="button" className={btn} disabled={busy === r.sheet.id} onClick={() => void decideSheet(r.sheet!, false)}>Decline</button>
                          </>
                        )}
                        {(r.kind === 'still_in' || r.kind === 'no_out') && (
                          <button type="button" className={btnP} onClick={() => onCorrect(r.prefill)}>Clock out</button>
                        )}
                      </div>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        )}
      </div>
      {visible.length > shown && (
        <button type="button" onClick={() => setShown(n => n + PAGE)} className="w-full h-8 rounded-md border border-border bg-surface text-[12px] font-semibold text-text-primary">
          Show more ({visible.length - shown} more)
        </button>
      )}

      {settings && !fixedEmployeeId && (
        <div className="flex items-center justify-between gap-2 bg-surface rounded-lg border border-divider px-3 py-2">
          <p className="text-[11.5px] text-text-primary">
            <b>Clock reminders:</b>{' '}
            {settings.enabled
              ? `on · not clocked in ${settings.first_after_min} and ${settings.second_after_min} min after start · still clocked in ${settings.still_after_min} min after finish, then every ${settings.repeat_min} min${settings.close_at_midnight ? ' · forgotten shifts closed at midnight' : ''}`
              : 'off'}
          </p>
          <button type="button" className={btn} onClick={() => setSettingsOpen(true)}>Change</button>
        </div>
      )}

      {story && <DayStory companyId={companyId} row={story} timeZone={timeZone} sent={sent} onClose={() => setStory(null)} />}

      {settingsOpen && settings && (
        <ReminderSettingsModal companyId={companyId} value={settings} onClose={() => setSettingsOpen(false)} onSaved={async () => { setSettingsOpen(false); await load() }} />
      )}

      {editing && (
        <EditHoursModal
          companyId={companyId}
          person={editing}
          shift={editing.shift_template_id ? shifts.get(editing.shift_template_id) ?? null : null}
          sharedWith={editing.shift_template_id ? usersOf.get(editing.shift_template_id) ?? 1 : 1}
          onClose={() => setEditing(null)}
          onSaved={async () => { setEditing(null); await load() }}
        />
      )}
    </div>
  )
}

function ApproveTime({ a, busy, onApprove }: { a: Approval; busy: boolean; onApprove: (time: string) => void }) {
  const [time, setTime] = useState(hhmm(a.worker_time))
  return (
    <span className="flex items-center gap-1">
      <input type="time" value={time} onChange={e => setTime(e.target.value)} className="h-6 w-[72px] px-1 border border-border rounded text-[10.5px] font-semibold bg-surface text-text-primary" />
      <button type="button" disabled={busy || !time} onClick={() => onApprove(time)} className="h-6 px-2 rounded-md bg-emerald-600 text-white text-[10.5px] font-semibold disabled:opacity-50">
        {busy ? '…' : 'Approve'}
      </button>
    </span>
  )
}

type Story = { at: string; what: string; note?: string | null; tone?: 'red' | 'amber' | 'green' | 'blue' }
const KIND_SENT: Record<string, string> = {
  soon_in: '"Your shift starts soon" reminder', start_in: '"Time to clock in" reminder',
  not_in: '"You haven\'t clocked in" reminder', still_in: '"Still clocked in" reminder',
}
const OPENED_BUTTON: Record<string, string> = { 'Clock Out': 'Clock out button showing', 'Clock In': 'Clock in button showing' }

/** Everything that happened for one person on one day: clocks and their notes, reminders, app opens and taps. */
function DayStory({ companyId, row, timeZone, sent, onClose }: { companyId: string; row: Row; timeZone: string; sent: Sent[]; onClose: () => void }) {
  const [items, setItems] = useState<Story[] | null>(null)
  useEffect(() => {
    let off = false
    void (async () => {
      const supabase = createClient()
      const start = new Date(`${addDays(row.day, -1)}T22:00:00Z`).toISOString()
      const end = new Date(`${addDays(row.day, 1)}T02:00:00Z`).toISOString()
      const [pu, ev] = await Promise.all([
        supabase.from('time_punches').select('type, date_time, notes, address, punched_by_manager_id').eq('employee_id', row.person.id).gte('date_time', start).lte('date_time', end).order('date_time'),
        supabase.from('app_events').select('created_at, action, level, error_text, meta').eq('company_id', companyId).eq('screen', 'clock')
          .eq('meta->>employee_id', row.person.id).gte('created_at', start).lte('created_at', end).order('created_at').limit(200),
      ])
      const inDay = (iso: string) => zoned(new Date(iso), timeZone).date === row.day
      const list: Story[] = []
      for (const p of (pu.data ?? []) as { type: string; date_time: string; notes: string | null; address: string | null; punched_by_manager_id: string | null }[]) {
        if (!inDay(p.date_time)) continue
        list.push({ at: p.date_time, what: `${p.type === 'in' ? 'Clocked in' : 'Clocked out'}${p.punched_by_manager_id ? ' (by HR)' : ''}${p.address ? ` · ${p.address}` : ''}`, note: p.notes, tone: p.type === 'in' ? 'green' : 'blue' })
      }
      for (const s of sent.filter(x => x.employee_id === row.person.id && x.day === row.day)) {
        list.push({ at: s.sent_at, what: `${KIND_SENT[s.kind.replace(/_\d+$/, '')] ?? 'Reminder'} sent to ${s.phones} phone${s.phones === 1 ? '' : 's'}${s.delivered != null ? ` · ${s.delivered} delivered` : ''}`, tone: 'amber' })
      }
      for (const e of (ev.data ?? []) as { created_at: string; action: string; level: string; error_text: string | null; meta: Record<string, unknown> | null }[]) {
        if (!inDay(e.created_at)) continue
        const m = e.meta ?? {}
        if (e.action === 'opened') {
          const b = String(m.button ?? '')
          list.push({ at: e.created_at, what: `Opened the app · ${OPENED_BUTTON[b] ?? (m.shown === false ? 'clock not showing' : b || 'clock showing')}` })
        } else if (e.action === 'tap') {
          list.push({ at: e.created_at, what: `Tapped ${m.type === 'out' ? 'Clock out' : 'Clock in'}` })
        } else if (e.action === 'failed' || e.action === 'blocked_location' || e.action === 'blocked_leave' || e.action === 'blocked_absent') {
          list.push({ at: e.created_at, what: e.action === 'failed' ? 'Clock didn\'t save' : e.action.replace('blocked_', 'Blocked: '), note: e.error_text, tone: 'red' })
        } else if (e.action === 'saved_on_phone') {
          list.push({ at: e.created_at, what: 'No signal: saved on the phone to send later', tone: 'amber' })
        }
      }
      if (row.claim && row.claim.claimed_time) {
        const c = row.claim
        list.push({ at: c.tapped_at, what: `Said they arrived at ${hhmm(c.claimed_time)}${c.status === 'approved' ? ' · approved' : c.status === 'declined' ? ' · declined' : ' · waiting for HR'}`, note: c.reason, tone: 'blue' })
      }
      if (row.approval?.worker_time) {
        list.push({ at: `${row.day}T23:59:00`, what: `Gave finish time ${hhmm(row.approval.worker_time)}`, note: row.approval.worker_reason, tone: 'blue' })
      }
      list.sort((a, b) => a.at.localeCompare(b.at))
      if (!off) setItems(list)
    })()
    return () => { off = true }
  }, [companyId, row, timeZone, sent])

  const t = (iso: string) => iso.endsWith('T23:59:00') ? 'next day' : new Date(iso).toLocaleTimeString('en-GB', { timeZone, hour: '2-digit', minute: '2-digit', hour12: false })
  const dot: Record<string, string> = { red: 'bg-red-500', amber: 'bg-amber-500', green: 'bg-emerald-600', blue: 'bg-blue-600' }
  return (
    <ModalShell open onClose={onClose} title={`${row.person.name} ${row.person.surname} · ${dayLabel(row.day)}`}>
      <div className="space-y-2">
        <p className="text-[12px]"><span className={`text-[10px] font-semibold px-1.5 py-0.5 rounded-full ${KIND_PILL[row.kind]}`}>{KIND_LABEL[row.kind]}</span> <span className="text-text-secondary">{row.detail}</span></p>
        {items === null ? <p className="text-[12px] text-text-disabled">Loading…</p> : items.length === 0 ? (
          <p className="text-[12px] text-text-secondary">Nothing recorded on the app for this day.</p>
        ) : (
          <ul className="divide-y divide-divider border border-divider rounded-lg">
            {items.map((i, n) => (
              <li key={n} className="flex gap-2 px-2.5 py-1.5 text-[12px]">
                <span className="w-[54px] shrink-0 tabular-nums text-text-secondary">{t(i.at)}</span>
                <span className={`mt-1.5 h-1.5 w-1.5 rounded-full shrink-0 ${dot[i.tone ?? ''] ?? 'bg-slate-400'}`} />
                <span className="text-text-primary">{i.what}{i.note && <span className="block text-[11.5px] text-text-secondary whitespace-pre-wrap">&quot;{i.note}&quot;</span>}</span>
              </li>
            ))}
          </ul>
        )}
        <p className="text-[11px] text-text-secondary">&quot;Opened the app&quot; shows which button was on their screen at the time.</p>
      </div>
    </ModalShell>
  )
}

type DayForm = { works: boolean; start: string; end: string; ot: string }

function EditHoursModal({ companyId, person, shift, sharedWith, onClose, onSaved }: {
  companyId: string
  person: Person
  shift: AttentionShift | null
  sharedWith: number
  onClose: () => void
  onSaved: () => void | Promise<void>
}) {
  const wkStart = hhmm(shift?.start_time) || '07:30'
  const wkEnd = hhmm(shift?.end_time) || '16:30'
  const [week, setWeek] = useState<DayForm>({ works: true, start: wkStart, end: wkEnd, ot: hhmm(shift?.ot_start_time) || wkEnd })
  const [sat, setSat] = useState<DayForm>({
    works: !!shift?.works_saturday,
    start: hhmm(shift?.weekend_start_time) || wkStart, end: hhmm(shift?.weekend_end_time) || wkEnd,
    ot: hhmm(shift?.weekend_ot_start_time) || hhmm(shift?.weekend_end_time) || wkEnd,
  })
  const [sun, setSun] = useState<DayForm>({
    works: !!shift?.works_sunday,
    start: hhmm(shift?.sunday_start_time) || wkStart, end: hhmm(shift?.sunday_end_time) || wkEnd,
    ot: hhmm(shift?.sunday_ot_start_time) || hhmm(shift?.sunday_end_time) || wkEnd,
  })
  const [lunch, setLunch] = useState(String(shift?.break_minutes ?? 60))
  const [scope, setScope] = useState<'person' | 'shift'>('person')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)

  async function save() {
    setBusy(true)
    setErr(null)
    const { error } = await createClient().rpc('hr_save_employee_hours', {
      p_company_id: companyId,
      p_employee_id: person.id,
      p_scope: sharedWith > 1 ? scope : 'shift',
      p_hours: {
        start: week.start, end: week.end, ot_start: week.ot || null, break_minutes: Number(lunch) || 0,
        sat: { works: sat.works, start: sat.start, end: sat.end, ot_start: sat.ot || null },
        sun: { works: sun.works, start: sun.start, end: sun.end, ot_start: sun.ot || null },
      },
    })
    setBusy(false)
    if (error) { setErr(error.message); return }
    await onSaved()
  }

  const inp = 'h-7 w-[78px] px-1.5 border border-border rounded-md text-[12px] font-semibold bg-surface text-text-primary'
  const yesNo = (v: boolean, set: (b: boolean) => void, fixed = false) => (
    <span className="inline-flex border border-divider rounded-md overflow-hidden">
      <button type="button" disabled={fixed} onClick={() => set(true)} className={`px-2 h-6 text-[11px] font-semibold ${v ? 'bg-emerald-600 text-white' : 'bg-surface text-text-secondary'}`}>Yes</button>
      {!fixed && <button type="button" onClick={() => set(false)} className={`px-2 h-6 text-[11px] font-semibold ${!v ? 'bg-red-600 text-white' : 'bg-surface text-text-secondary'}`}>No</button>}
    </span>
  )
  const row = (label: string, d: DayForm, set: (d: DayForm) => void, fixed = false) => (
    <tr className="border-b border-divider">
      <td className={`${MONEY_TD} font-semibold text-text-primary`}>{label}</td>
      <td className={MONEY_TD}>{yesNo(d.works, works => set({ ...d, works }), fixed)}</td>
      {d.works ? (
        <>
          <td className={MONEY_TD}><input type="time" className={inp} value={d.start} onChange={e => set({ ...d, start: e.target.value })} /></td>
          <td className={MONEY_TD}><input type="time" className={inp} value={d.end} onChange={e => set({ ...d, end: e.target.value })} /></td>
          <td className={MONEY_TD}><input type="time" className={inp} value={d.ot} onChange={e => set({ ...d, ot: e.target.value })} /></td>
        </>
      ) : (
        <td colSpan={3} className={`${MONEY_TD} text-text-secondary`}>Doesn&apos;t work</td>
      )}
    </tr>
  )

  return (
    <ModalShell
      open
      onClose={onClose}
      size="lg"
      title={`Working hours · ${person.name} ${person.surname}`}
      footer={
        <div className="flex justify-end gap-2">
          <button type="button" onClick={onClose} className="h-8 px-3 rounded-md border border-border text-[12px] font-semibold">Cancel</button>
          <button type="button" onClick={() => void save()} disabled={busy} className="h-8 px-3 rounded-md bg-primary text-white text-[12px] font-semibold disabled:opacity-50">{busy ? 'Saving…' : 'Save hours'}</button>
        </div>
      }
    >
      <div className="space-y-3">
        <div className="overflow-x-auto">
          <table className="w-full">
            <thead><tr>
              <th className={`${MONEY_TH} text-left`}>Day</th>
              <th className={`${MONEY_TH} text-left`}>Works?</th>
              <th className={`${MONEY_TH} text-left`}>Start</th>
              <th className={`${MONEY_TH} text-left`}>Finish</th>
              <th className={`${MONEY_TH} text-left`}>Overtime from</th>
            </tr></thead>
            <tbody>
              {row('Mon–Fri', week, setWeek, true)}
              {row('Saturday', sat, setSat)}
              {row('Sunday', sun, setSun)}
            </tbody>
          </table>
        </div>
        <label className="flex items-center gap-2 text-[12px] text-text-primary">
          <span className="font-semibold">Lunch</span>
          <input type="number" min={0} step={5} value={lunch} onChange={e => setLunch(e.target.value)} className="h-7 w-[70px] px-1.5 border border-border rounded-md text-[12px] font-semibold bg-surface" />
          <span className="text-text-secondary">minutes, not paid</span>
        </label>
        {sharedWith > 1 && (
          <div className="text-[12px] text-text-primary space-y-1">
            <p className="font-semibold">Change this for:</p>
            <label className="flex items-center gap-2"><input type="radio" checked={scope === 'person'} onChange={() => setScope('person')} />Only {person.name}</label>
            <label className="flex items-center gap-2"><input type="radio" checked={scope === 'shift'} onChange={() => setScope('shift')} />Everyone on &quot;{shift?.name ?? 'this shift'}&quot; ({sharedWith} people)</label>
          </div>
        )}
        <p className="text-[11px] text-text-secondary">Late, overtime, reminders and payroll all use these hours.</p>
        {err && <p className="text-[12px] text-red-600">{err}</p>}
      </div>
    </ModalShell>
  )
}

function ReminderSettingsModal({ companyId, value, onClose, onSaved }: {
  companyId: string; value: ReminderSettings; onClose: () => void; onSaved: () => void | Promise<void>
}) {
  const [v, setV] = useState<ReminderSettings>(value.enabled ? value : { ...value, enabled: true, close_at_midnight: true })
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  async function save() {
    setBusy(true)
    setErr(null)
    const { error } = await createClient().rpc('hr_save_reminder_settings', {
      p_company_id: companyId, p_enabled: v.enabled, p_first: v.first_after_min, p_second: v.second_after_min,
      p_still: v.still_after_min, p_repeat: v.repeat_min, p_close_at_midnight: v.close_at_midnight,
    })
    setBusy(false)
    if (error) { setErr(error.message); return }
    await onSaved()
  }
  const num = (k: keyof ReminderSettings, label: string, min: number, max: number) => (
    <label className="flex items-center justify-between gap-3 text-[12px] text-text-primary">
      <span>{label}</span>
      <span className="flex items-center gap-1">
        <input type="number" min={min} max={max} value={Number(v[k])} onChange={e => setV({ ...v, [k]: Number(e.target.value) })} className="h-7 w-[64px] px-1.5 border border-border rounded-md text-[12px] font-semibold bg-surface" />
        <span className="text-text-secondary">min</span>
      </span>
    </label>
  )
  return (
    <ModalShell open onClose={onClose} title="Clock reminders" footer={
      <div className="flex justify-end gap-2">
        <button type="button" onClick={onClose} className="h-8 px-3 rounded-md border border-border text-[12px] font-semibold">Cancel</button>
        <button type="button" onClick={() => void save()} disabled={busy} className="h-8 px-3 rounded-md bg-primary text-white text-[12px] font-semibold disabled:opacity-50">{busy ? 'Saving…' : 'Save'}</button>
      </div>
    }>
      <div className="space-y-2.5">
        <label className="flex items-center gap-2 text-[12px] font-semibold text-text-primary">
          <input type="checkbox" checked={v.enabled} onChange={e => setV({ ...v, enabled: e.target.checked })} />Send clock reminders to phones
        </label>
        {num('first_after_min', 'First "not clocked in" reminder, after shift start', 0, 240)}
        {num('second_after_min', 'Second "not clocked in" reminder, after shift start', 0, 480)}
        {num('still_after_min', '"Still clocked in" reminder, after expected finish', 0, 240)}
        {num('repeat_min', 'Then every', 15, 480)}
        <label className="flex items-center gap-2 text-[12px] text-text-primary">
          <input type="checkbox" checked={v.close_at_midnight} onChange={e => setV({ ...v, close_at_midnight: e.target.checked })} />
          Close forgotten shifts at midnight (no hours until the finish time is approved)
        </label>
        <p className="text-[11px] text-text-secondary">Times come from each person&apos;s own hours. Someone who came in late is expected to finish later. Nobody on leave or off is reminded.</p>
        {err && <p className="text-[12px] text-red-600">{err}</p>}
      </div>
    </ModalShell>
  )
}
