import { describe, expect, it } from 'vitest'
import { calculatePayslip } from '@/lib/payroll-engine'
import type { PayrollSettings } from '@/types/database'
import { PAYROLL_SETTINGS_DEFAULTS } from '@/lib/payroll-settings'
import { countDaysInPeriod, isEmployeeWorkDay } from '@/lib/payroll/leave-days'

// Payroll counts leave on the employee's own work days, without public holidays (same rule as leave requests).

const settings: PayrollSettings = {
  id: 'co',
  company_id: 'co',
  ...PAYROLL_SETTINGS_DEFAULTS,
  uif_enabled: true,
  uif_rate_percent: 1,
  uif_ceiling_monthly: 17712,
  paye_enabled: true,
  default_paye_rate_percent: 18,
}

const base = {
  id: 'e1',
  name: 'Test',
  surname: 'Worker',
  monthly_salary: 0,
  hourly_rate: 0,
  daily_rate: 0,
  daily_hours: 8,
  pay_by_hour: false,
  pay_basis: 'monthly',
  uif_exempt: false,
  paye_rate_percent: null,
  medical_aid_deduction: 0,
  pension_deduction: 0,
  union_deduction: 0,
  department: 'Ops',
  branch: 'CPT',
  worker_type: 'employee',
}

// December 2026 South African public holidays (from sa_public_holidays).
const DEC_2026 = ['2026-12-16', '2026-12-25', '2026-12-26']

function leave(leaveType: string, startDate: string, endDate: string, totalDays: number) {
  return { leaveType, startDate, endDate, halfDayStart: false, halfDayEnd: false, totalDays, isApproved: true }
}

describe('work days', () => {
  it('5-day week is Monday to Friday; 6-day adds Saturday; 4-day is Monday to Thursday', () => {
    expect(isEmployeeWorkDay('2026-12-19', 5)).toBe(false) // Saturday
    expect(isEmployeeWorkDay('2026-12-19', 6)).toBe(true)
    expect(isEmployeeWorkDay('2026-12-20', 6)).toBe(false) // Sunday
    expect(isEmployeeWorkDay('2026-12-18', 4)).toBe(false) // Friday
    expect(isEmployeeWorkDay('2026-12-17', 4)).toBe(true)
    expect(isEmployeeWorkDay('2026-12-20', 7)).toBe(true)
    expect(isEmployeeWorkDay('2026-12-19', 0)).toBe(false) // bad value -> 5-day week
  })

  it('countDaysInPeriod without a rule still counts every day (old callers unchanged)', () => {
    expect(countDaysInPeriod('2026-12-14', '2026-12-20', '2026-12-01', '2026-12-31', false, false, 7)).toBe(7)
  })
})

describe('unpaid leave deduction (monthly salary)', () => {
  it('14-31 Dec 2026 on a 5-day week is 12 days, not 18', () => {
    const slip = calculatePayslip({
      employee: { ...base, monthly_salary: 21670, work_days_weekly: 5 },
      settings,
      punches: [],
      periodStart: '2026-12-01',
      periodEnd: '2026-12-31',
      leaveRecords: [leave('Unpaid Leave', '2026-12-14', '2026-12-31', 12)],
      publicHolidays: DEC_2026,
    })
    expect(slip!.unpaid_leave_days).toBe(12)
    const line = slip!.deductions_breakdown.find(d => d.label.startsWith('Unpaid leave'))
    expect(line?.label).toBe('Unpaid leave (12.0 day(s))')
  })

  it('a 6-day worker loses Saturdays too, but not Saturday 26 Dec (public holiday)', () => {
    const slip = calculatePayslip({
      employee: { ...base, monthly_salary: 21670, work_days_weekly: 6 },
      settings,
      punches: [],
      periodStart: '2026-12-01',
      periodEnd: '2026-12-31',
      leaveRecords: [leave('Unpaid Leave', '2026-12-14', '2026-12-31', 13)],
      publicHolidays: DEC_2026,
    })
    expect(slip!.unpaid_leave_days).toBe(13) // 14-19 less 16th = 5, 21-24 = 4, 28-31 = 4
  })

  it('a weekend-only request deducts nothing', () => {
    const slip = calculatePayslip({
      employee: { ...base, monthly_salary: 21670, work_days_weekly: 5 },
      settings,
      punches: [],
      periodStart: '2026-12-01',
      periodEnd: '2026-12-31',
      leaveRecords: [leave('Unpaid Leave', '2026-12-19', '2026-12-20', 0)],
      publicHolidays: DEC_2026,
    })
    expect(slip!.unpaid_leave_days).toBe(0)
    expect(slip!.deductions_breakdown.some(d => d.label.startsWith('Unpaid leave'))).toBe(false)
  })

  it('leave across two months only counts the days in this month', () => {
    const slip = calculatePayslip({
      employee: { ...base, monthly_salary: 21670, work_days_weekly: 5 },
      settings,
      punches: [],
      periodStart: '2026-12-01',
      periodEnd: '2026-12-31',
      leaveRecords: [leave('Unpaid Leave', '2026-12-28', '2027-01-08', 9)],
      publicHolidays: DEC_2026,
    })
    expect(slip!.unpaid_leave_days).toBe(4) // 28, 29, 30, 31 Dec
  })
})

describe('daily-rate worker on paid leave', () => {
  it('is paid for leave work days and public holidays, not weekends', () => {
    const slip = calculatePayslip({
      employee: { ...base, pay_by_hour: true, pay_basis: 'daily', daily_rate: 500, work_days_weekly: 5 },
      settings,
      punches: [],
      periodStart: '2026-12-01',
      periodEnd: '2026-12-31',
      leaveRecords: [leave('Annual Leave', '2026-12-14', '2026-12-20', 4)],
      publicHolidays: DEC_2026,
    })
    expect(slip!.leave_days).toBe(4) // 14, 15, 17, 18 (16 is a holiday, 19-20 weekend)
    const paidLeave = slip!.earnings_breakdown.find(e => e.label === 'Paid leave (daily)')
    expect(paidLeave?.amount).toBe(2000)
    // 16 Dec and Friday 25 Dec are work days and paid as public holidays; Saturday 26 Dec is not a work day.
    const holidays = slip!.earnings_breakdown.find(e => e.label.startsWith('Public holidays'))
    expect(holidays?.label).toBe('Public holidays (2)')
    expect(holidays?.amount).toBe(1000)
  })

  it('a 6-day daily worker gets Saturday 26 Dec paid as a public holiday', () => {
    const slip = calculatePayslip({
      employee: { ...base, pay_by_hour: true, pay_basis: 'daily', daily_rate: 500, work_days_weekly: 6 },
      settings,
      punches: [],
      periodStart: '2026-12-01',
      periodEnd: '2026-12-31',
      publicHolidays: DEC_2026,
    })
    expect(slip!.earnings_breakdown.find(e => e.label.startsWith('Public holidays'))?.label).toBe('Public holidays (3)')
  })
})

describe('without a holiday list', () => {
  it('falls back to Payroll settings dates only (old behaviour)', () => {
    const slip = calculatePayslip({
      employee: { ...base, pay_by_hour: true, pay_basis: 'daily', daily_rate: 500, work_days_weekly: 5 },
      settings,
      punches: [],
      periodStart: '2026-12-01',
      periodEnd: '2026-12-31',
      leaveRecords: [leave('Annual Leave', '2026-12-14', '2026-12-20', 5)],
    })
    expect(slip!.leave_days).toBe(5) // weekend still skipped; 16 Dec counted because no holiday list
    expect(slip!.earnings_breakdown.some(e => e.label.startsWith('Public holidays'))).toBe(false)
  })
})

describe('fixed UIF equal to the normal UIF on full pay', () => {
  it('is worked out on pay after unpaid leave (engine)', () => {
    const slip = calculatePayslip({
      employee: { ...base, monthly_salary: 13500, work_days_weekly: 5, uif_fixed_amount: 135, daily_rate: 623.56 },
      settings,
      punches: [],
      periodStart: '2026-11-01',
      periodEnd: '2026-11-30',
      leaveRecords: [leave('Unpaid Leave', '2026-11-02', '2026-11-02', 1)],
      publicHolidays: [],
    })
    expect(slip!.deductions_breakdown.find(d => d.label === 'UIF')?.amount).toBe(128.76)
  })
  it('a different fixed UIF set by HR is kept', () => {
    const slip = calculatePayslip({
      employee: { ...base, monthly_salary: 13500, work_days_weekly: 5, uif_fixed_amount: 100, daily_rate: 623.56 },
      settings,
      punches: [],
      periodStart: '2026-11-01',
      periodEnd: '2026-11-30',
      leaveRecords: [leave('Unpaid Leave', '2026-11-02', '2026-11-02', 1)],
      publicHolidays: [],
    })
    expect(slip!.deductions_breakdown.find(d => d.label === 'UIF')?.amount).toBe(100)
  })
})
