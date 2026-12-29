import { describe, expect, it } from 'vitest'
import { annualPayments, bceaRates, completedYears, leavePaidOut, onPayrollForMonth } from './final-pay'

describe('final pay', () => {
  it('leave paid out is an annual payment with the bonus', () => {
    const extra = [{ id: 'fp:leave', label: 'Leave paid out (5 days)', amount: 3000 }, { id: 'fp:notice', label: 'Notice pay', amount: 2000 }, { id: 'x', label: 'Other', amount: 100 }]
    expect(leavePaidOut(extra)).toBe(3000)
    expect(annualPayments(500, extra)).toBe(3500)
    expect(annualPayments(0, null)).toBe(0)
  })
  it('BCEA s35 daily and weekly rates', () => {
    expect(bceaRates({ monthly_salary: 21665, work_days_weekly: 5 })).toMatchObject({ daily: 1000, weekly: 5000, days: 5 })
    expect(bceaRates({ pay_by_hour: true, pay_basis: 'hourly', hourly_rate: 50, daily_hours: 9, work_days_weekly: 6 })).toMatchObject({ daily: 450, weekly: 2700 })
    expect(bceaRates({ pay_by_hour: true, pay_basis: 'daily', daily_rate: 400, work_days_weekly: 5 })).toMatchObject({ daily: 400, weekly: 2000 })
  })
  it('completed years of service', () => {
    expect(completedYears('2020-03-01', '2026-02-28')).toBe(6)
    expect(completedYears('2020-03-01', '2026-02-27')).toBe(5)
    expect(completedYears(null, '2026-02-28')).toBe(0)
  })
  it('someone who left stays on the payroll up to and including their last month', () => {
    expect(onPayrollForMonth({ is_active: true }, '2026-12-01')).toBe(true)
    expect(onPayrollForMonth({ is_active: false, termination_date: '2026-12-20' }, '2026-12-01')).toBe(true)
    expect(onPayrollForMonth({ is_active: false, termination_date: '2026-11-30' }, '2026-12-01')).toBe(false)
    expect(onPayrollForMonth({ is_active: false, termination_date: null }, '2026-12-01')).toBe(false)
  })
})

import { resolveAsOf } from './salary-resolver'
describe('salary history in payroll', () => {
  it('a change back-dated to before the day history started wins over the first row', () => {
    const h = [
      { effective_date: '2026-12-29', monthly_salary: 45300, hourly_rate: 0, daily_rate: 0, created_at: '2026-12-29T21:20:00Z', kind: 'baseline' },
      { effective_date: '2026-12-01', monthly_salary: 47000, hourly_rate: 0, daily_rate: 0, created_at: '2026-12-29T22:00:00Z', kind: 'change' },
    ]
    expect(resolveAsOf(47000, 0, 0, '2026-12-31', h).monthlySalary).toBe(47000)
    expect(resolveAsOf(47000, 0, 0, '2026-11-30', h).monthlySalary).toBe(45300)
  })
})
