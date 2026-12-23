import { describe, expect, it } from 'vitest'
import { buildAttentionRows, type AttentionShift } from './NeedsAttention'

const shift: AttentionShift = {
  id: 's1', name: 'Office', start_time: '08:00', end_time: '17:00', break_minutes: 60, ot_start_time: null,
  works_saturday: false, weekend_start_time: null, weekend_end_time: null, weekend_ot_start_time: null,
  works_sunday: false, sunday_start_time: null, sunday_end_time: null, sunday_ot_start_time: null,
}
const person = (id: string, payFull: boolean) => ({ id, name: id, surname: 'Test', employee_number: null, shift_template_id: 's1', pay_full_monthly_salary: payFull })
const ATTENTION = ['not_in', 'absent', 'still_in', 'no_out', 'approve', 'claim_in']

function rows(punches: { employee_id: string; type: string; date_time: string }[] = []) {
  return buildAttentionRows({
    people: [person('clocks', false), person('payfull', true)],
    shifts: new Map([['s1', shift]]),
    punches: punches.map((p, i) => ({ id: `p${i}`, notes: null, address: null, ...p })),
    leaves: [], marks: [], approvals: [], sent: [], reminders: new Map(), remindersReady: true, claims: [],
    from: '2026-12-14', to: '2026-12-18', today: { date: '2026-12-21', minutes: 600 }, timeZone: 'Africa/Johannesburg',
  })
}

describe('To fix: people not required to clock in (Pay full monthly salary)', () => {
  it('no missed clock-in days for them, but still for people who must clock in', () => {
    const r = rows()
    expect(r.filter(x => x.person.id === 'clocks' && ATTENTION.includes(x.kind)).length).toBe(5)
    expect(r.filter(x => x.person.id === 'payfull' && ATTENTION.includes(x.kind)).length).toBe(0)
  })
  it('a missing clock-out is nothing to fix for them', () => {
    const r = rows([
      { employee_id: 'payfull', type: 'in', date_time: '2026-12-15T06:00:00Z' },
      { employee_id: 'clocks', type: 'in', date_time: '2026-12-15T06:00:00Z' },
    ])
    expect(r.find(x => x.person.id === 'payfull' && x.day === '2026-12-15')?.kind).toBe('done')
    expect(r.find(x => x.person.id === 'clocks' && x.day === '2026-12-15')?.kind).toBe('no_out')
  })
})
