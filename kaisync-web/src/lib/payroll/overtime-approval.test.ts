import { describe, expect, it } from 'vitest'
import { approvedOvertimeHours, bceaOvertimeWarnings, overtimeRuleFor, overtimeStatus, weekOf } from './overtime-approval'

describe('overtime approval', () => {
  it('setting off: the clocked (payable) overtime is paid, as before', () => {
    expect(approvedOvertimeHours('2026-12-03', 2.456, null)).toBe(2.46)
    expect(approvedOvertimeHours('2026-12-03', 2.5, { needed: false, approved: { '2026-12-03': 0 } })).toBe(2.5)
  })
  it('setting on: approved hours cap the payable hours; no decision or declined pays nothing', () => {
    const rule = overtimeRuleFor(true, [
      { employee_id: 'a', day: '2026-12-03', clocked_hours: 2.5, approved_hours: 2.5 },
      { employee_id: 'a', day: '2026-12-04', clocked_hours: 3, approved_hours: 1 },
      { employee_id: 'a', day: '2026-12-05', clocked_hours: 2, approved_hours: 0 },
      { employee_id: 'b', day: '2026-12-06', clocked_hours: 2, approved_hours: 2 },
    ], 'a')
    expect(approvedOvertimeHours('2026-12-03', 2.5, rule)).toBe(2.5)
    expect(approvedOvertimeHours('2026-12-03', 2, rule)).toBe(2) // a late offset took some off: never more than payable
    expect(approvedOvertimeHours('2026-12-04', 3, rule)).toBe(1)
    expect(approvedOvertimeHours('2026-12-05', 2, rule)).toBe(0)
    expect(approvedOvertimeHours('2026-12-06', 2, rule)).toBe(0) // someone else's approval
    expect(approvedOvertimeHours('2026-12-07', 4, rule)).toBe(0) // not decided yet
  })
  it('status of a day', () => {
    expect(overtimeStatus(2)).toBe('waiting')
    expect(overtimeStatus(2, { clocked_hours: 2, approved_hours: 2 })).toBe('approved')
    expect(overtimeStatus(2, { clocked_hours: '2.00', approved_hours: '1.50' })).toBe('part')
    expect(overtimeStatus(2, { clocked_hours: 2, approved_hours: 0 })).toBe('declined')
    expect(overtimeStatus(2.5, { clocked_hours: 2, approved_hours: 2 })).toBe('changed')
  })
  it('BCEA s10 warnings: more than 3 hours a day, more than 10 a week (Monday to Sunday)', () => {
    expect(weekOf('2026-12-06')).toBe('2026-11-30') // Sunday belongs to the week from Monday 30 Nov
    expect(weekOf('2026-12-07')).toBe('2026-12-07')
    const w = bceaOvertimeWarnings([
      { employee_id: 'a', day: '2026-12-01', hours: 3.5 },
      { employee_id: 'a', day: '2026-12-02', hours: 3 },
      { employee_id: 'a', day: '2026-12-03', hours: 3 },
      { employee_id: 'a', day: '2026-12-04', hours: 1 },
      { employee_id: 'b', day: '2026-12-04', hours: 3 },
    ])
    expect(w.get('a|2026-12-01')).toEqual(['More than 3 hours overtime in a day (BCEA s10)', '10.5 hours overtime in the week from 2026-11-30: more than 10 (BCEA s10)'])
    expect(w.get('a|2026-12-02')).toEqual(['10.5 hours overtime in the week from 2026-11-30: more than 10 (BCEA s10)'])
    expect(w.get('b|2026-12-04')).toBeUndefined()
  })
})
