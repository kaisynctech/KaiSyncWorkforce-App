import { describe, expect, it } from 'vitest'
import { payOf, salaryViews, type SalaryRow } from './salary-history'

const row = (o: Partial<SalaryRow>): SalaryRow => ({ id: 'x', effective_date: '2026-12-29', created_at: '2026-12-29T10:00:00Z', kind: 'change', monthly_salary: 0, hourly_rate: 0, daily_rate: 0, pay_by_hour: false, pay_basis: null, changed_by_name: null, note: null, ...o })

describe('salary history', () => {
  it('pay is monthly, or hourly / daily when paid by the hour or day', () => {
    expect(payOf(row({ monthly_salary: 20000 }))).toEqual({ amount: 20000, unit: 'month' })
    expect(payOf(row({ pay_by_hour: true, pay_basis: 'hourly', hourly_rate: 55 }))).toEqual({ amount: 55, unit: 'hour' })
    expect(payOf(row({ pay_by_hour: true, pay_basis: 'daily', daily_rate: 450 }))).toEqual({ amount: 450, unit: 'day' })
  })
  it('newest first, with the change from the row before (by effective date, then when recorded)', () => {
    const v = salaryViews([
      row({ id: 'b', kind: 'baseline', monthly_salary: 20000, effective_date: '2026-12-29', created_at: '2026-12-29T08:00:00Z' }),
      row({ id: 'c', monthly_salary: 22000, effective_date: '2027-03-01', created_at: '2026-12-29T09:00:00Z' }),
      row({ id: 'd', monthly_salary: 21000, effective_date: '2027-04-01', created_at: '2026-12-29T09:30:00Z' }),
      row({ id: 'e', pay_by_hour: true, pay_basis: 'hourly', hourly_rate: 120, effective_date: '2027-05-01' }),
    ])
    const norm = (s: string | null) => s === null ? null : s.replace(/[\u00a0\u202f]/g, ' ')
    expect(v.map(x => [x.id, norm(x.pay), norm(x.change)])).toEqual([
      ['e', 'R120,00 / hour', 'Now paid per hour (was R21 000,00 / month)'],
      ['d', 'R21 000,00 / month', '−R1 000,00 (−4.5%)'],
      ['c', 'R22 000,00 / month', '+R2 000,00 (+10.0%)'],
      ['b', 'R20 000,00 / month', null],
    ])
  })
  it('a change back-dated to before the day history started still comes after the first row', () => {
    const v = salaryViews([
      row({ id: 'b', kind: 'baseline', monthly_salary: 45300, effective_date: '2026-12-29', created_at: '2026-12-29T08:00:00Z' }),
      row({ id: 'c', monthly_salary: 47000, effective_date: '2026-12-01', created_at: '2026-12-29T09:00:00Z' }),
    ])
    expect(v.map(x => x.id)).toEqual(['c', 'b'])
    expect(v[0].change?.replace(/[\u00a0\u202f]/g, ' ')).toBe('+R1 700,00 (+3.8%)')
  })
})
