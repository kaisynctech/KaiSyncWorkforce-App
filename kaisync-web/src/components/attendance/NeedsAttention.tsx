'use client'

/**
 * Attendance → Needs attention.
 * Today: who hasn't clocked in, who is still clocked in past their finish, who never clocked out on an earlier day,
 * each with a one-tap fix. Below: everyone's working hours, editable in a pop-up (only this person, or everyone on the shift).
 * Hours come from each person's shift (Mon–Fri, Saturday, Sunday). Someone who came in late is expected to finish later.
 */

import { useCallback, useEffect, useMemo, useState } from 'react'
import Link from 'next/link'
import { createClient } from '@/lib/supabase/client'
import { ModalShell } from '@/components/ui/ModalShell'
import { MONEY_TH, MONEY_TD } from '@/components/ui/StatusFilterTabs'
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

type Person = { id: string; name: string; surname: string; shift_template_id: string | null }
type Punch = { employee_id: string; type: string; date_time: string }

const SHIFT_COLS = 'id, name, start_time, end_time, break_minutes, ot_start_time, works_saturday, weekend_start_time, weekend_end_time, weekend_ot_start_time, works_sunday, sunday_start_time, sunday_end_time, sunday_ot_start_time'
/** First "not clocked in" / "still clocked in" grace, in minutes. */
const GRACE_MIN = 15

const hhmm = (t: string | null | undefined) => {
  const m = (t ?? '').match(/^(\d{1,2}):(\d{2})/)
  return m ? `${m[1].padStart(2, '0')}:${m[2]}` : ''
}
const mins = (t: string | null | undefined) => {
  const m = (t ?? '').match(/^(\d{1,2}):(\d{2})/)
  return m ? Number(m[1]) * 60 + Number(m[2]) : null
}
const clock = (n: number) => `${String(Math.floor(((n % 1440) + 1440) % 1440 / 60)).padStart(2, '0')}:${String(((n % 60) + 60) % 60).padStart(2, '0')}`

/** Date, weekday (0 = Sunday) and minutes since midnight of an instant in the company's time zone. */
function zoned(d: Date, timeZone: string) {
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', weekday: 'short', hour12: false }).formatToParts(d)
  const get = (k: string) => parts.find(p => p.type === k)?.value ?? ''
  const wd = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(get('weekday'))
  const hour = Number(get('hour')) % 24
  return { date: `${get('year')}-${get('month')}-${get('day')}`, weekday: wd, minutes: hour * 60 + Number(get('minute')) }
}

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
export function shiftSummary(s: AttentionShift | null | undefined): string {
  if (!s) return 'No hours set'
  const wk = range(s.start_time, s.end_time) || '—'
  const sat = satText(s), sun = sunText(s)
  const ends = !sat && !sun ? 'Sat, Sun off' : [sat ? `Sat ${sat}` : 'Sat off', sun ? `Sun ${sun}` : 'Sun off'].join(' · ')
  return `Mon–Fri ${wk} · ${ends}`
}

const dayLabel = (iso: string) => new Date(`${iso}T12:00:00`).toLocaleDateString('en-ZA', { weekday: 'short', day: 'numeric', month: 'short' })

type Issue = {
  person: Person
  shift: AttentionShift | null
  kind: 'not_in' | 'still_in' | 'no_out'
  text: string
  detail: string
  prefill: CorrectAttendancePrefill
}

const PILL: Record<Issue['kind'], string> = {
  not_in: 'bg-red-50 text-red-700',
  still_in: 'bg-amber-50 text-amber-700',
  no_out: 'bg-amber-50 text-amber-700',
}

export function NeedsAttention({
  companyId,
  timeZone,
  scope,
  onCorrect,
  onCount,
  active = true,
}: {
  companyId: string
  timeZone: string
  /** Employees this HR person may see (null = everyone). */
  scope: Set<string> | null
  onCorrect: (p: CorrectAttendancePrefill) => void
  onCount?: (n: number) => void
  /** True while the tab is showing: it reloads when opened. */
  active?: boolean
}) {
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [people, setPeople] = useState<Person[]>([])
  const [shifts, setShifts] = useState<Map<string, AttentionShift>>(new Map())
  const [punches, setPunches] = useState<Punch[]>([])
  const [onLeave, setOnLeave] = useState<Set<string>>(new Set())
  const [offToday, setOffToday] = useState<Set<string>>(new Set())
  const [now, setNow] = useState(() => new Date())
  const [editing, setEditing] = useState<Person | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [reminders, setReminders] = useState<Map<string, ReminderRow>>(new Map())
  const [remindersReady, setRemindersReady] = useState(false)
  const [approvals, setApprovals] = useState<Approval[]>([])
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [settings, setSettings] = useState<ReminderSettings | null>(null)

  const today = zoned(now, timeZone)

  const load = useCallback(async () => {
    setError(null)
    const supabase = createClient()
    const t = zoned(new Date(), timeZone).date
    const since = new Date(Date.now() - 8 * 24 * 3600 * 1000).toISOString()
    const [emp, sh, pu, lv, off] = await Promise.all([
      supabase.from('employees').select('id, name, surname, shift_template_id').eq('company_id', companyId).eq('is_active', true),
      supabase.from('employee_shift_templates').select(SHIFT_COLS).eq('company_id', companyId),
      supabase.from('time_punches').select('employee_id, type, date_time').eq('company_id', companyId).gte('date_time', since).order('date_time', { ascending: true }),
      supabase.from('leave_requests').select('employee_id').eq('company_id', companyId).eq('status', 'approved').lte('start_date', t).gte('end_date', t),
      supabase.from('attendance_day_marks').select('employee_id').eq('company_id', companyId).eq('day', t).eq('kind', 'off'),
    ])
    const err = emp.error?.message || sh.error?.message || pu.error?.message || lv.error?.message || off.error?.message
    // Reminders and approvals: shown when the database has them (missing = the feature isn't switched on yet).
    const [rem, ap, st] = await Promise.all([
      supabase.rpc('hr_reminder_status', { p_company_id: companyId }),
      supabase.from('attendance_approvals').select('id, employee_id, day, in_punch_id, worker_time, worker_reason, status').eq('company_id', companyId).eq('status', 'waiting').order('day'),
      supabase.from('clock_reminder_settings').select('enabled, first_after_min, second_after_min, still_after_min, repeat_min, close_at_midnight').eq('company_id', companyId).maybeSingle(),
    ])
    if (!rem.error) {
      setReminders(new Map(((rem.data ?? []) as ReminderRow[]).map(r => [r.employee_id, r])))
      setRemindersReady(true)
    }
    if (!ap.error) {
      const rows = (ap.data ?? []) as Approval[]
      const inIds = rows.map(r => r.in_punch_id)
      const ins = inIds.length ? await supabase.from('time_punches').select('id, date_time').in('id', inIds) : { data: [] }
      const inAt = new Map(((ins.data ?? []) as { id: string; date_time: string }[]).map(p => [p.id, p.date_time]))
      setApprovals(rows.map(r => ({ ...r, in_at: inAt.get(r.in_punch_id) ?? null })))
    }
    if (!st.error) setSettings((st.data as ReminderSettings | null) ?? { enabled: false, first_after_min: 15, second_after_min: 60, still_after_min: 15, repeat_min: 60, close_at_midnight: false })
    if (err) { setError(err); setLoading(false); return }
    const ppl = ((emp.data ?? []) as Person[])
      .filter(p => !scope || scope.has(p.id))
      .sort((a, b) => `${a.name} ${a.surname}`.localeCompare(`${b.name} ${b.surname}`))
    setPeople(ppl)
    setShifts(new Map(((sh.data ?? []) as AttentionShift[]).map(s => [s.id, s])))
    setPunches((pu.data ?? []) as Punch[])
    setOnLeave(new Set(((lv.data ?? []) as { employee_id: string }[]).map(r => r.employee_id)))
    setOffToday(new Set(((off.data ?? []) as { employee_id: string }[]).map(r => r.employee_id)))
    setNow(new Date())
    setLoading(false)
  }, [companyId, scope, timeZone])

  useEffect(() => { void load() }, [load])
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { if (active) void load() }, [active])
  // Every minute: the clock moves on (late / still in) and new clock-ins are picked up.
  useEffect(() => {
    const timer = window.setInterval(() => { void load() }, 60_000)
    return () => window.clearInterval(timer)
  }, [load])
  useEffect(() => {
    const supabase = createClient()
    const ch = supabase.channel('needs-attention')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'time_punches', filter: `company_id=eq.${companyId}` }, () => { void load() })
      .subscribe()
    return () => { supabase.removeChannel(ch) }
  }, [companyId, load])

  const issues = useMemo<Issue[]>(() => {
    const byPerson = new Map<string, Punch[]>()
    for (const p of punches) {
      const list = byPerson.get(p.employee_id) ?? []
      list.push(p)
      byPerson.set(p.employee_id, list)
    }
    const out: Issue[] = []
    for (const person of people) {
      const shift = person.shift_template_id ? shifts.get(person.shift_template_id) ?? null : null
      const list = byPerson.get(person.id) ?? []
      const last = list[list.length - 1]
      const lastAt = last ? zoned(new Date(last.date_time), timeZone) : null

      // Clocked in on an earlier day and never clocked out.
      if (last && last.type === 'in' && lastAt && lastAt.date < today.date) {
        out.push({
          person, shift, kind: 'no_out',
          text: `Didn't clock out on ${dayLabel(lastAt.date)}`,
          detail: `clocked in ${clock(lastAt.minutes)}`,
          prefill: { employeeId: person.id, workDate: lastAt.date, timeIn: clock(lastAt.minutes), mode: 'out_only' },
        })
        continue
      }
      const hours = hoursOn(shift, today.weekday)
      if (!hours || onLeave.has(person.id) || offToday.has(person.id)) continue
      const todays = list.filter(p => zoned(new Date(p.date_time), timeZone).date === today.date)
      const firstIn = todays.find(p => p.type === 'in')
      if (!firstIn) {
        if (today.minutes >= hours.start + GRACE_MIN) {
          out.push({
            person, shift, kind: 'not_in', text: 'Not clocked in',
            detail: `shift started ${clock(hours.start)}`,
            prefill: { employeeId: person.id, workDate: today.date, timeIn: clock(hours.start), mode: 'in_only' },
          })
        }
        continue
      }
      if (last && last.type === 'in') {
        // Expected finish moves later by however late they came in.
        const inAt = zoned(new Date(firstIn.date_time), timeZone).minutes
        const expected = Math.max(hours.end, inAt + (hours.end - hours.start))
        if (today.minutes >= expected + GRACE_MIN) {
          const late = inAt - hours.start
          out.push({
            person, shift, kind: 'still_in', text: 'Still clocked in',
            detail: `${late > 0 ? `came in ${late}m late, ` : ''}expected out ${clock(expected)}`,
            prefill: { employeeId: person.id, workDate: today.date, timeIn: clock(inAt), timeOut: clock(Math.min(today.minutes, 1439)), mode: 'out_only' },
          })
        }
      }
    }
    return out
  }, [people, shifts, punches, onLeave, offToday, today.date, today.minutes, today.weekday, timeZone])

  useEffect(() => { onCount?.(issues.length + approvals.length) }, [issues.length, approvals.length, onCount])

  const nameOf = useMemo(() => new Map(people.map(p => [p.id, `${p.name} ${p.surname}`])), [people])
  const remindedText = (id: string, kind: 'not_in' | 'still_in') => {
    const r = reminders.get(id)
    const times = (r?.reminded ?? []).filter(x => x.startsWith(kind)).map(x => x.split('@')[1])
    if (!r || r.phones === 0) return 'reminders off'
    return times.length ? `reminded ${times.join(', ')}` : ''
  }

  async function approve(a: Approval, time: string) {
    setBusy(a.id)
    const { error: e } = await createClient().rpc('hr_approve_finish_time', { p_approval_id: a.id, p_time: time || null })
    setBusy(null)
    if (e) { setError(e.message); return }
    await load()
  }

  const usersOf = useMemo(() => {
    const m = new Map<string, number>()
    for (const p of people) if (p.shift_template_id) m.set(p.shift_template_id, (m.get(p.shift_template_id) ?? 0) + 1)
    return m
  }, [people])

  async function markOff(p: Person) {
    setBusy(p.id)
    const { error: e } = await createClient().rpc('hr_mark_day_off', { p_company_id: companyId, p_employee_id: p.id, p_day: today.date, p_off: true, p_note: null })
    setBusy(null)
    if (e) { setError(e.message); return }
    await load()
  }

  const btn = 'h-6 px-2 rounded-md border border-border bg-surface text-[11px] font-semibold text-text-primary hover:bg-background whitespace-nowrap'
  const btnP = 'h-6 px-2 rounded-md bg-primary text-white text-[11px] font-semibold hover:opacity-90 whitespace-nowrap'

  if (loading) return <div className="py-12 text-center text-[12px] text-text-disabled">Loading…</div>

  return (
    <div className="space-y-4">
      {error && <p className="text-error text-[13px]">{error}</p>}

      <section>
        <p className="text-[11px] font-bold uppercase tracking-wide text-text-secondary mb-1.5">Today · {dayLabel(today.date)}</p>
        <div className="bg-surface rounded-lg border border-divider overflow-x-auto">
          {issues.length === 0 ? (
            <p className="py-8 text-center text-[13px] text-text-secondary">Nothing needs fixing right now.</p>
          ) : (
            <table className="w-full">
              <thead><tr>
                <th className={`${MONEY_TH} text-left`}>Person</th>
                <th className={`${MONEY_TH} text-left max-sm:hidden`}>Shift</th>
                <th className={`${MONEY_TH} text-left`}>What&apos;s wrong</th>
                {remindersReady && <th className={`${MONEY_TH} text-left max-sm:hidden`}>Reminders</th>}
                <th className={`${MONEY_TH} text-right`}></th>
              </tr></thead>
              <tbody>
                {issues.map(i => (
                  <tr key={`${i.person.id}-${i.kind}`} className="border-b border-divider last:border-0">
                    <td className={`${MONEY_TD} font-semibold text-text-primary`}>{i.person.name} {i.person.surname}</td>
                    <td className={`${MONEY_TD} text-text-primary max-sm:hidden`}>
                      {shiftSummary(i.shift)}
                      <button type="button" onClick={() => setEditing(i.person)} className="ml-1.5 text-[11px] font-semibold text-primary hover:underline">Edit</button>
                    </td>
                    <td className={MONEY_TD}>
                      <span className={`text-[10px] font-semibold px-1.5 py-0.5 rounded-full ${PILL[i.kind]}`}>{i.text}</span>
                      <span className="ml-1.5 text-text-secondary">{i.detail}</span>
                      {remindersReady && i.kind !== 'no_out' && remindedText(i.person.id, i.kind) && (
                        <span className="ml-1.5 text-text-secondary">· {remindedText(i.person.id, i.kind)}</span>
                      )}
                    </td>
                    {remindersReady && <td className={`${MONEY_TD} max-sm:hidden`}><ReminderPill row={reminders.get(i.person.id)} /></td>}
                    <td className={`${MONEY_TD} text-right`}>
                      <div className="flex gap-1 justify-end">
                        {i.kind === 'not_in' ? (
                          <>
                            <button type="button" className={btnP} onClick={() => onCorrect(i.prefill)}>Add clock-in</button>
                            <Link href={`/dashboard/leave/apply?employeeId=${i.person.id}`} className={`${btn} inline-flex items-center`}>On leave</Link>
                            <button type="button" className={btn} disabled={busy === i.person.id} onClick={() => void markOff(i.person)}>Off today</button>
                          </>
                        ) : (
                          <button type="button" className={btnP} onClick={() => onCorrect(i.prefill)}>Clock out</button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </section>

      {approvals.length > 0 && (
        <section>
          <p className="text-[11px] font-bold uppercase tracking-wide text-text-secondary mb-1.5">To approve ({approvals.length})</p>
          <div className="bg-surface rounded-lg border border-divider overflow-x-auto">
            <table className="w-full">
              <thead><tr>
                <th className={`${MONEY_TH} text-left`}>Person</th>
                <th className={`${MONEY_TH} text-left`}>Day</th>
                <th className={`${MONEY_TH} text-left`}>In</th>
                <th className={`${MONEY_TH} text-left`}>Out</th>
                <th className={`${MONEY_TH} text-left max-sm:hidden`}>What happened</th>
                <th className={`${MONEY_TH} text-right`}></th>
              </tr></thead>
              <tbody>
                {approvals.map(a => <ApprovalRow key={a.id} a={a} name={nameOf.get(a.employee_id) ?? '—'} timeZone={timeZone} busy={busy === a.id} onApprove={t => void approve(a, t)} />)}
              </tbody>
            </table>
          </div>
          <p className="text-[11px] text-text-secondary mt-1">A shift closed at midnight counts no hours until its finish time is approved.</p>
        </section>
      )}

      {settings && (
        <div className="flex items-center justify-between gap-2 bg-surface rounded-lg border border-divider px-3 py-2">
          <p className="text-[12px] text-text-primary">
            <b>Clock reminders:</b>{' '}
            {settings.enabled
              ? `on · not clocked in ${settings.first_after_min} min and ${settings.second_after_min} min after start · still clocked in ${settings.still_after_min} min after finish, then every ${settings.repeat_min} min${settings.close_at_midnight ? ' · forgotten shifts closed at midnight' : ''}`
              : 'off'}
          </p>
          <button type="button" className={btn} onClick={() => setSettingsOpen(true)}>Change</button>
        </div>
      )}

      <section>
        <p className="text-[11px] font-bold uppercase tracking-wide text-text-secondary mb-1.5">Everyone&apos;s hours ({people.length})</p>
        <div className="bg-surface rounded-lg border border-divider overflow-x-auto">
          <table className="w-full">
            <thead><tr>
              <th className={`${MONEY_TH} text-left`}>Person</th>
              <th className={`${MONEY_TH} text-left`}>Mon–Fri</th>
              <th className={`${MONEY_TH} text-left`}>Saturday</th>
              <th className={`${MONEY_TH} text-left`}>Sunday</th>
              <th className={`${MONEY_TH} text-left max-sm:hidden`}>Overtime from</th>
              {remindersReady && <th className={`${MONEY_TH} text-left`}>Reminders</th>}
              <th className={`${MONEY_TH} text-right`}></th>
            </tr></thead>
            <tbody>
              {people.map(p => {
                const s = p.shift_template_id ? shifts.get(p.shift_template_id) ?? null : null
                const ot = s ? [hhmm(s.ot_start_time), s.works_saturday && hhmm(s.weekend_ot_start_time) ? `Sat ${hhmm(s.weekend_ot_start_time)}` : '', s.works_sunday && hhmm(s.sunday_ot_start_time) ? `Sun ${hhmm(s.sunday_ot_start_time)}` : ''].filter(Boolean).join(' · ') : ''
                return (
                  <tr key={p.id} className="border-b border-divider last:border-0">
                    <td className={`${MONEY_TD} font-semibold text-text-primary`}>{p.name} {p.surname}</td>
                    <td className={`${MONEY_TD} text-text-primary`}>{s ? range(s.start_time, s.end_time) || '—' : <span className="text-red-600">No hours set</span>}</td>
                    <td className={`${MONEY_TD} ${s && satText(s) ? 'text-text-primary' : 'text-text-secondary'}`}>{s ? satText(s) || 'Off' : '—'}</td>
                    <td className={`${MONEY_TD} ${s && sunText(s) ? 'text-text-primary' : 'text-text-secondary'}`}>{s ? sunText(s) || 'Off' : '—'}</td>
                    <td className={`${MONEY_TD} text-text-primary max-sm:hidden`}>{ot || '—'}</td>
                    {remindersReady && <td className={MONEY_TD}><ReminderPill row={reminders.get(p.id)} /></td>}
                    <td className={`${MONEY_TD} text-right`}><button type="button" className={btn} onClick={() => setEditing(p)}>Edit hours</button></td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      </section>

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

type ReminderRow = { employee_id: string; phones: number; reminded: string[] | null; still_working: boolean }
type Approval = {
  id: string; employee_id: string; day: string; in_punch_id: string
  worker_time: string | null; worker_reason: string | null; status: string; in_at?: string | null
}
type ReminderSettings = {
  enabled: boolean; first_after_min: number; second_after_min: number; still_after_min: number; repeat_min: number; close_at_midnight: boolean
}

function ReminderPill({ row }: { row: ReminderRow | undefined }) {
  const on = !!row && row.phones > 0
  return (
    <span className={`text-[10px] font-semibold px-1.5 py-0.5 rounded-full ${on ? 'bg-emerald-50 text-emerald-700' : 'bg-amber-50 text-amber-700'}`}>
      {on ? (row!.still_working ? 'On · still working' : 'On') : 'Off'}
    </span>
  )
}

function ApprovalRow({ a, name, timeZone, busy, onApprove }: {
  a: Approval; name: string; timeZone: string; busy: boolean; onApprove: (time: string) => void
}) {
  const [time, setTime] = useState(hhmm(a.worker_time))
  const inAt = a.in_at ? new Date(a.in_at).toLocaleTimeString('en-GB', { timeZone, hour: '2-digit', minute: '2-digit', hour12: false }) : '—'
  const what = a.worker_time
    ? `Forgot to clock out. Says they left at ${hhmm(a.worker_time)}${a.worker_reason ? `: "${a.worker_reason}"` : ''}`
    : 'Closed at midnight · hasn\'t given a time yet'
  return (
    <tr className="border-b border-divider last:border-0">
      <td className={`${MONEY_TD} font-semibold text-text-primary`}>{name}</td>
      <td className={`${MONEY_TD} text-text-primary`}>{dayLabel(a.day)}</td>
      <td className={`${MONEY_TD} text-text-primary`}>{inAt}</td>
      <td className={MONEY_TD}><input type="time" value={time} onChange={e => setTime(e.target.value)} className="h-6 w-[74px] px-1 border border-border rounded text-[11px] font-semibold bg-surface text-text-primary" /></td>
      <td className={`${MONEY_TD} text-text-secondary max-sm:hidden whitespace-normal min-w-[220px]`}>{what}</td>
      <td className={`${MONEY_TD} text-right`}>
        <button type="button" disabled={busy || !time} onClick={() => onApprove(time)} className="h-6 px-2 rounded-md bg-emerald-600 text-white text-[11px] font-semibold disabled:opacity-50">
          {busy ? 'Saving…' : 'Approve'}
        </button>
      </td>
    </tr>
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
