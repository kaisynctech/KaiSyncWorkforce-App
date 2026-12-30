import { describe, expect, it } from 'vitest'
import { buildAttentionRows, type AttentionShift } from './NeedsAttention'

const shift: AttentionShift = {
  id: 's1', name: 'Office', start_time: '08:00', end_time: '17:00', break_minutes: 60, ot_start_time: null,
  works_saturday: false, weekend_start_time: null, weekend_end_time: null, weekend_ot_start_time: null,
  works_sunday: false, sunday_start_time: null, sunday_end_time: null, sunday_ot_start_time: null,
}
const person = { id: 'w', name: 'Wandile', surname: 'Test', employee_number: null, shift_template_id: 's1', pay_full_monthly_salary: false }
const sheet = (day: string, status = 'waiting') => ({
  id: `r-${day}`, employee_id: 'w', work_date: day, time_in: `${day}T06:00:00Z`, time_out: `${day}T15:00:00Z`, reason: 'phone was flat', status,
})
function rows(sheets: ReturnType<typeof sheet>[], allWaitingSheets = false, punches: { employee_id: string; type: string; date_time: string }[] = []) {
  return buildAttentionRows({
    people: [person], shifts: new Map([['s1', shift]]),
    punches: punches.map((p, i) => ({ id: `p${i}`, notes: null, address: null, ...p })),
    leaves: [], marks: [], approvals: [], sent: [], reminders: new Map(), remindersReady: true, claims: [], sheets, allWaitingSheets,
    from: '2026-12-14', to: '2026-12-18', today: { date: '2026-12-21', minutes: 600 }, timeZone: 'Africa/Johannesburg',
  })
}

describe('Workers\' timesheets waiting for HR (forgot to clock in)', () => {
  it('replace the missed clock-in day with a timesheet to approve, showing the times and reason', () => {
    const r = rows([sheet('2026-12-15')])
    const day = r.filter(x => x.day === '2026-12-15')
    expect(day).toHaveLength(1)
    expect(day[0].kind).toBe('sheet')
    expect(day[0].detail).toBe('forgot to clock in · says 08:00–17:00: "phone was flat"')
    expect(r.filter(x => x.kind === 'absent')).toHaveLength(4)
  })
  it('decided ones are not shown; the day is a missed clock-in again when declined', () => {
    const r = rows([sheet('2026-12-15', 'declined')])
    expect(r.find(x => x.day === '2026-12-15')?.kind).toBe('absent')
  })
  it('earlier days show on the Needs attention screen only (not in the payroll counts)', () => {
    expect(rows([sheet('2026-12-02')]).some(x => x.kind === 'sheet')).toBe(false)
    const shown = rows([sheet('2026-12-02')], true).filter(x => x.kind === 'sheet')
    expect(shown.map(x => x.day)).toEqual(['2026-12-02'])
  })
  it('a day that has clock records too keeps its own row as well', () => {
    const r = rows([sheet('2026-12-16')], false, [
      { employee_id: 'w', type: 'in', date_time: '2026-12-16T12:00:00Z' }, { employee_id: 'w', type: 'out', date_time: '2026-12-16T14:00:00Z' },
    ])
    expect(r.filter(x => x.day === '2026-12-16').map(x => x.kind).sort()).toEqual(['done', 'sheet'])
    expect(new Set(r.map(x => x.key)).size).toBe(r.length)
  })
})
