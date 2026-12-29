import { describe, expect, it } from 'vitest'
import { annualEarnings, bceaNoticeWeeks, contractWarnings } from './contract-details'

const t = '2026-12-29'
describe('contract details', () => {
  it('BCEA s37 minimum notice', () => {
    expect(bceaNoticeWeeks('2026-08-01', t)).toBe(1)
    expect(bceaNoticeWeeks('2026-06-28', t)).toBe(2)
    expect(bceaNoticeWeeks('2025-12-29', t)).toBe(2)
    expect(bceaNoticeWeeks('2025-12-28', t)).toBe(4)
    expect(bceaNoticeWeeks('2026-06-01', t, true)).toBe(4)
    expect(bceaNoticeWeeks(null, t)).toBe(1)
  })
  it('yearly earnings for the threshold test', () => {
    expect(annualEarnings({ monthly_salary: 20000 })).toBe(240000)
    expect(annualEarnings({ pay_by_hour: true, pay_basis: 'hourly', hourly_rate: 50, daily_hours: 8, work_days_weekly: 5 })).toBe(104000)
    expect(annualEarnings({ pay_by_hour: true, pay_basis: 'daily', daily_rate: 400, work_days_weekly: 6 })).toBe(124800)
  })
  it('warnings', () => {
    const texts = (p: Parameters<typeof contractWarnings>[0]) => contractWarnings(p, t).map(w => w.text)
    expect(texts({ employment_type: 'contract', is_active: true })[0]).toMatch(/no end date/)
    expect(texts({ employment_type: 'contract', is_active: true, contract_end_date: '2026-12-20', employment_date: '2026-11-01', fixed_term_reason: 'x' })[0]).toMatch(/Contract ended on 20 Dec 2026/)
    expect(texts({ employment_type: 'contract', is_active: true, contract_end_date: '2027-01-15', employment_date: '2026-12-01' })[0]).toBe('Contract ends on 15 Jan 2027 (in 17 days). Renew it or plan the end.')
    const s198b = texts({ employment_type: 'contract', is_active: true, contract_end_date: '2027-12-31', employment_date: '2026-03-01', monthly_salary: 15000 })
    expect(s198b[0]).toMatch(/LRA s198B/)
    expect(texts({ employment_type: 'contract', is_active: true, contract_end_date: '2027-12-31', employment_date: '2026-03-01', monthly_salary: 15000, fixed_term_reason: 'Project' })).toEqual([])
    expect(texts({ employment_type: 'contract', is_active: true, contract_end_date: '2027-12-31', employment_date: '2026-03-01', monthly_salary: 30000 })).toEqual([])
    expect(texts({ is_active: true, probation_end_date: '2027-01-05' })[0]).toMatch(/Probation ends on 05 Jan 2027 \(in 7 days\)/)
    expect(texts({ is_active: true, employment_date: '2020-01-01', notice_weeks: 2 })[0]).toMatch(/less than the BCEA minimum of 4 weeks/)
    expect(texts({ employment_type: 'contract', is_active: false })).toEqual([])
    expect(texts({ employment_type: 'contract', is_active: true, termination_date: '2027-01-31' })).toEqual([])
  })
})
