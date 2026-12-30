import { describe, expect, it } from 'vitest'
import { calendarRows, expiringCarried, groupTotals, liabilityRows, monthDays, takenRows, typeShort, type LeavePerson, type LeaveReq } from './leave-reports'

const person = (o: Partial<LeavePerson>): LeavePerson => ({
  id: 'a', name: 'Thandi', surname: 'Nkosi', employee_number: 'IV-1', department: 'Admin', branch: 'Head office',
  monthly_salary: 21667, work_days_weekly: 5, daily_hours: 8, pay_by_hour: false, ...o,
})
const req = (o: Partial<LeaveReq>): LeaveReq => ({ id: 'r', employee_id: 'a', leave_type: 'Annual Leave', start_date: '2026-12-14', end_date: '2026-12-16', total_days: 3, status: 'approved', ...o })

describe('leave liability', () => {
  it('days owed (as final pay works them out) x the BCEA daily rate; hourly staff by hours a day', () => {
    const people = [person({}), person({ id: 'b', name: 'Sipho', surname: 'Dube', pay_by_hour: true, hourly_rate: 40, monthly_salary: 0, daily_hours: 9, department: 'Site' })]
    const owed = new Map([
      ['a', { owed: 10.5, earned: 13.75, carried: 2, taken: 4, used_before: 1.25, annual_days: 15, year_start: '2026-01-01', year_end: '2026-12-31' }],
      ['b', { owed: 3, earned: 3, carried: 0, taken: 0, used_before: 0, annual_days: 15, year_start: '2026-01-01', year_end: '2026-12-31' }],
    ])
    const rows = liabilityRows(people, owed)
    // 21 667 / (4.333 x 5) = 1 000.09 a day (final pay's rule)
    expect(rows[0]).toMatchObject({ name: 'Nkosi, Thandi', days: 10.5, earned: 13.75, carried: 2, taken: 5.25, daily: 1000.09, value: 10500.95 })
    expect(rows[1]).toMatchObject({ name: 'Dube, Sipho', days: 3, daily: 360, value: 1080, basis: 'hourly rate x 9 hours' })
    expect(groupTotals(rows, 'department', ['days', 'value'])).toEqual([
      { name: 'Admin', people: 1, days: 10.5, value: 10500.95 }, { name: 'Site', people: 1, days: 3, value: 1080 },
    ])
  })
  it('nobody without a figure from the server', () => {
    expect(liabilityRows([person({})], new Map())).toEqual([])
  })
})

describe('team leave calendar', () => {
  it('a row per person with leave in the month; approved over waiting; half days; declined left out', () => {
    const people = [person({}), person({ id: 'b', surname: 'Botha', name: 'Katlego' }), person({ id: 'c', surname: 'Zulu', name: 'Nomvula' })]
    const { days, rows } = calendarRows('2026-12', people, [
      req({ id: '1', half_day_start: true }),
      req({ id: '2', employee_id: 'b', leave_type: 'Sick Leave', start_date: '2026-11-30', end_date: '2026-12-01', status: 'pending' }),
      req({ id: '3', employee_id: 'b', start_date: '2026-12-01', end_date: '2026-12-01' }),
      req({ id: '4', employee_id: 'c', status: 'declined' }),
    ])
    expect(days).toHaveLength(31)
    expect(rows.map(r => r.person.surname)).toEqual(['Botha', 'Nkosi'])
    expect(rows[0].cells[0]).toMatchObject({ type: 'Annual Leave', status: 'approved', requestId: '3' })
    expect(rows[1].cells[13]).toMatchObject({ half: true })
    expect(rows[1].cells[14]).toMatchObject({ half: false })
    expect(rows[1].days).toBe(3)
    expect(calendarRows('2026-12', people, [], { everyone: true }).rows).toHaveLength(3)
    expect(monthDays('2028-02')).toHaveLength(29)
    expect(['Annual Leave', 'Parental Leave', 'Maternity Leave', 'Unpaid Leave', 'Compassionate'].map(typeShort)).toEqual(['A', 'P', 'P', 'U', 'Co'])
  })
})

describe('leave reports', () => {
  it('leave taken: requests that touch the period, approved only by default, by type', () => {
    const rows = takenRows([person({})], [
      req({ id: '1' }), req({ id: '2', start_date: '2026-11-28', end_date: '2026-12-02', total_days: 3 }),
      req({ id: '3', status: 'pending' }), req({ id: '4', start_date: '2027-01-05', end_date: '2027-01-05' }),
      req({ id: '5', leave_type: 'Sick Leave' }),
    ], '2026-12-01', '2026-12-31')
    expect(rows.map(r => r.id)).toEqual(['1', '5', '2'])
    expect(takenRows([person({})], [req({ leave_type: 'Sick Leave' }), req({ id: 'x' })], '2026-12-01', '2026-12-31', { types: t => /sick/i.test(t) }).map(r => r.type)).toEqual(['Sick Leave'])
  })
  it('carried days running out within 60 days, soonest first; none left or already gone left out', () => {
    const b = (o: object) => ({ employee_id: 'a', leave_type: 'Annual Leave', entitled: 15, carried: 5, used: 2, remaining: 18, carriedExpiresOn: '2027-01-31', ...o })
    const rows = expiringCarried([person({})], [b({}), b({ leave_type: 'Sick Leave', carriedExpiresOn: '2027-01-10' }), b({ carriedExpiresOn: '2026-12-01' }), b({ carriedExpiresOn: '2027-06-30' }), b({ remaining: 0 })], '2026-12-31')
    expect(rows.map(r => [r.type, r.daysLeft])).toEqual([['Sick Leave', 10], ['Annual Leave', 31]])
  })
})
