import { describe, expect, it } from 'vitest'
import { attendanceDays, problemDays, scheduleOn, scheduleVsActual, type ArInput, type ArPerson, type ArShift } from './attendance-report'

const TZ = 'Africa/Johannesburg' // UTC+2, no daylight saving
const at = (day: string, hhmm: string) => new Date(`${day}T${hhmm}:00+02:00`).toISOString()
const office: ArShift = { id: 's1', start_time: '07:00', end_time: '16:00', break_minutes: 60, works_saturday: false, works_sunday: false, is_default: true }
const night: ArShift = { id: 's2', start_time: '19:00', end_time: '04:00', break_minutes: 60 }
const person = (over: Partial<ArPerson> = {}): ArPerson => ({ id: 'p1', name: 'Thabo', surname: 'Daniels', employee_number: 'IV-1', department: 'Ops', branch: 'CPT', shift_template_id: null, is_active: true, ...over })
const base = (over: Partial<ArInput> = {}): ArInput => ({
  people: [person()], shifts: [office, night], punches: [], leaves: [], absences: [], offDays: [], holidays: new Set(),
  from: '2026-10-05', to: '2026-10-09', today: '2026-10-31', timeZone: TZ, graceMinutes: 15, ...over,
})
const punch = (day: string, inT: string, outT?: string, outDay = day) => [
  { employee_id: 'p1', type: 'in', date_time: at(day, inT) },
  ...(outT ? [{ employee_id: 'p1', type: 'out', date_time: at(outDay, outT) }] : []),
]

describe('scheduleOn', () => {
  it('weekday hours after the break, weekends only when worked, night shifts past midnight', () => {
    expect(scheduleOn(office, 1)).toEqual({ start: 420, end: 960, hours: 8 })
    expect(scheduleOn(office, 6)).toBeNull()
    expect(scheduleOn(night, 2)).toEqual({ start: 1140, end: 1680, hours: 8 })
  })
})

describe('attendanceDays', () => {
  it('a normal week: worked days, a missing clock-in, a missing clock-out, late and early', () => {
    const days = attendanceDays(base({
      punches: [
        ...punch('2026-10-05', '07:00', '16:00'),           // on time: 9h less 1h break = 8h
        ...punch('2026-10-06', '07:40', '16:00'),           // 40 min late
        ...punch('2026-10-07', '07:05', '15:20'),           // 5 min late (inside grace), left 40 min early
        ...punch('2026-10-09', '07:00'),                    // never clocked out
      ],                                                     // 8 Oct: no clock-in
    }))
    const by = Object.fromEntries(days.map(d => [d.day, d]))
    expect(by['2026-10-05']).toMatchObject({ status: 'worked', hours: 8, lateMin: 0, earlyMin: 0 })
    expect(by['2026-10-06']).toMatchObject({ status: 'worked', lateMin: 40 })
    expect(by['2026-10-07']).toMatchObject({ status: 'worked', lateMin: 0, earlyMin: 40 })
    expect(by['2026-10-08']).toMatchObject({ status: 'no_in' })
    expect(by['2026-10-09']).toMatchObject({ status: 'no_out', hours: 0 })

    const [s] = scheduleVsActual(days)
    expect(s).toMatchObject({ scheduled_days: 5, scheduled_hours: 40, worked_days: 4, missing_in: 1, missing_out: 1, late_days: 1, early_days: 1 })
    expect(s.hours).toBeCloseTo(22.58, 2)
    expect(s.difference).toBe(Math.round((s.hours - 40) * 100) / 100)

    const p = problemDays(days, TZ)
    expect(p.map(r => [r.d, r.problem, r.minutes])).toEqual([
      ['2026-10-06', 'Late', 40], ['2026-10-07', 'Left early', 40], ['2026-10-08', "Didn't clock in", null], ['2026-10-09', "Didn't clock out", null],
    ])
    expect(p[0]).toMatchObject({ shift: '07:00–16:00', clocked_in: '07:40', clocked_out: '16:00' })
  })

  it('leave, days marked off and public holidays are not asked for; recorded absences show as absent', () => {
    const days = attendanceDays(base({
      leaves: [{ employee_id: 'p1', start_date: '2026-10-05', end_date: '2026-10-06' }],
      offDays: [{ employee_id: 'p1', day: '2026-10-07' }],
      holidays: new Set(['2026-10-08']),
      absences: [{ employee_id: 'p1', date: '2026-10-09' }],
    }))
    expect(days.map(d => d.status)).toEqual(['leave', 'leave', 'off', 'holiday', 'absent'])
    expect(scheduleVsActual(days)[0]).toMatchObject({ scheduled_days: 1, leave_days: 2, missing_in: 0 })
    expect(problemDays(days, TZ)).toEqual([])
  })

  it('a night shift belongs to the day it started, with its clock-out the next morning', () => {
    const days = attendanceDays(base({ people: [person({ shift_template_id: 's2' })], from: '2026-10-05', to: '2026-10-05',
      punches: punch('2026-10-05', '19:00', '03:30', '2026-10-06') }))
    expect(days).toHaveLength(1)
    expect(days[0]).toMatchObject({ status: 'worked', hours: 7.5, earlyMin: 30 })
  })

  it('leaves out contractors, people not required to clock in, days before they started or after they left, and later days', () => {
    const people = [
      person({ id: 'c', worker_type: 'contractor' }),
      person({ id: 'f', pay_full_monthly_salary: true }),
      person({ id: 'n', employment_date: '2026-10-08' }),
      person({ id: 'l', is_active: false, termination_date: '2026-10-06' }),
      person({ id: 'x', is_active: false, termination_date: null }),
    ]
    const days = attendanceDays(base({ people, today: '2026-10-08' }))
    const ids = (id: string) => days.filter(d => d.person.id === id).map(d => d.day)
    expect(ids('c')).toEqual([]); expect(ids('f')).toEqual([]); expect(ids('x')).toEqual([])
    expect(ids('n')).toEqual([])                          // starts on the 8th, which is today: the day is not over
    expect(ids('l')).toEqual(['2026-10-05', '2026-10-06'])
  })

  it("today's open shift is not a missing clock-out", () => {
    const days = attendanceDays(base({ from: '2026-10-05', to: '2026-10-05', today: '2026-10-05', punches: punch('2026-10-05', '07:00') }))
    expect(days[0].status).toBe('open')
    expect(problemDays(days, TZ)).toEqual([])
  })

  it('uses the company default shift when the person has none, and their own shift when set', () => {
    const own = attendanceDays(base({ people: [person({ shift_template_id: 's2' })], from: '2026-10-05', to: '2026-10-05' }))
    expect(own[0].scheduled?.start).toBe(1140)
    const dflt = attendanceDays(base({ from: '2026-10-05', to: '2026-10-05' }))
    expect(dflt[0].scheduled?.start).toBe(420)
  })
})
