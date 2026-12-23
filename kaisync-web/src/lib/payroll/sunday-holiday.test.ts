import { describe, expect, it } from 'vitest'
import {
  annualEarningsOf,
  bceaThresholdOn,
  DEFAULT_SUNDAY_HOLIDAY_SETTINGS,
  storeSundayHoliday,
  sundayHolidayRows,
  sundayHolidaySettingsFrom,
  sundayHolidayTotals,
  type SundayHolidayEmployee,
} from './sunday-holiday'

// Katlego Ngcobo: R10,400 a month, 5-day week, 9-hour day. Daily R480, hourly R53.33.
const D = 10400 / ((5 * 52) / 12)
const R = D / 9
const katlego: SundayHolidayEmployee = {
  payBasis: 'monthly_salary',
  dailyRate: D,
  hourlyRate: R,
  dailyHours: 9,
  overtimeHourlyRate: R * 1.5,
  workDaysWeekly: 5,
  worksSundays: false,
  annualEarnings: 10400 * 12,
  rule: 'company',
}
const holidays = new Map([
  ['2026-12-16', 'Day of Reconciliation'],
  ['2026-12-25', 'Christmas Day'],
  ['2026-12-26', 'Day of Goodwill'],
  ['2027-03-21', 'Human Rights Day'],
  ['2027-03-22', 'Human Rights Day (Monday)'],
])
const law = DEFAULT_SUNDAY_HOLIDAY_SETTINGS
const one = (rows: ReturnType<typeof sundayHolidayRows>) => {
  expect(rows).toHaveLength(1)
  return rows[0]
}

describe('BCEA earnings threshold', () => {
  it('uses the figure in force on the day', () => {
    expect(bceaThresholdOn('2026-12-16')).toBe(269600.9)
    expect(bceaThresholdOn('2026-04-30')).toBe(261748.45)
    expect(bceaThresholdOn('2026-05-01')).toBe(269600.9)
  })
  it('annual earnings by pay basis', () => {
    expect(annualEarningsOf({ payBasis: 'monthly_salary', monthlySalary: 10400, dailyRate: 0, hourlyRate: 0, dailyHours: 9, workDaysWeekly: 5 })).toBe(124800)
    expect(annualEarningsOf({ payBasis: 'daily', monthlySalary: 0, dailyRate: 320, hourlyRate: 0, dailyHours: 8, workDaysWeekly: 5 })).toBe(83200)
    expect(annualEarningsOf({ payBasis: 'hourly', monthlySalary: 0, dailyRate: 0, hourlyRate: 50, dailyHours: 8, workDaysWeekly: 6 })).toBe(124800)
  })
})

describe('public holidays (s18)', () => {
  it('s18(2): normal work day, monthly salary – double; the salary already holds one day', () => {
    const r = one(sundayHolidayRows([{ date: '2026-12-16', regularHours: 9, overtimeHours: 0 }], katlego, law, holidays))
    expect(r.kind).toBe('public_holiday')
    expect(r.holidayName).toBe('Day of Reconciliation')
    expect(r.rule).toBe('BCEA s18(2)')
    expect(r.alreadyPaid).toBeCloseTo(480, 2)
    expect(r.legalExtra).toBeCloseTo(480, 2)
    expect(r.paid).toBeCloseTo(480, 2)
    expect(r.status).toBe('legal')
  })

  it('s18(2): a long day pays daily pay + what was earned (with overtime), already-paid overtime is not paid twice', () => {
    // 9 normal hours + 2 overtime hours at 1.5×: earned R480 + R160 = R640; total max(R960, R1,120) = R1,120.
    const r = one(sundayHolidayRows([{ date: '2026-12-16', regularHours: 9, overtimeHours: 2 }], katlego, law, holidays))
    expect(r.alreadyPaid).toBeCloseTo(640, 2)
    expect(r.legalExtra).toBeCloseTo(480, 2)
  })

  it('s18(2) applies above the threshold too', () => {
    const rich = { ...katlego, dailyRate: 2312.31, hourlyRate: 2312.31 / 9, overtimeHourlyRate: (2312.31 / 9) * 1.5, annualEarnings: 50100 * 12 }
    const r = one(sundayHolidayRows([{ date: '2026-12-16', regularHours: 9, overtimeHours: 0 }], rich, law, holidays))
    expect(r.legalExtra).toBeCloseTo(2312.31, 2)
  })

  it('s18(3): holiday on a day off (Saturday for a 5-day week) – daily pay + pay for the work, nothing in the salary for it', () => {
    const r = one(sundayHolidayRows([{ date: '2026-12-26', regularHours: 9, overtimeHours: 0 }], katlego, law, holidays))
    expect(r.normalWorkDay).toBe(false)
    expect(r.rule).toBe('BCEA s18(3)')
    expect(r.alreadyPaid).toBe(0)
    expect(r.legalExtra).toBeCloseTo(960, 2)
  })

  it('s18(3) does not apply above the threshold', () => {
    const rich = { ...katlego, annualEarnings: 300000 }
    const r = one(sundayHolidayRows([{ date: '2026-12-26', regularHours: 9, overtimeHours: 0 }], rich, law, holidays))
    expect(r.legalExtra).toBe(0)
    expect(r.rule).toBe('Above threshold')
  })

  it('hourly-paid: the worked hours are already paid, the top-up makes it double', () => {
    const hourly: SundayHolidayEmployee = { ...katlego, payBasis: 'hourly', hourlyRate: 50, dailyRate: 400, dailyHours: 8, overtimeHourlyRate: 75, annualEarnings: 104000 }
    const r = one(sundayHolidayRows([{ date: '2026-12-16', regularHours: 8, overtimeHours: 0 }], hourly, law, holidays))
    expect(r.alreadyPaid).toBe(400)
    expect(r.legalExtra).toBe(400)
  })

  it('daily-paid: the day is already paid once, the top-up makes it double', () => {
    const daily: SundayHolidayEmployee = { ...katlego, payBasis: 'daily', dailyRate: 320, hourlyRate: 40, dailyHours: 8, overtimeHourlyRate: 60, annualEarnings: 83200 }
    const r = one(sundayHolidayRows([{ date: '2026-12-16', regularHours: 8, overtimeHours: 0 }], daily, law, holidays))
    expect(r.alreadyPaid).toBe(320)
    expect(r.legalExtra).toBe(320)
  })
})

describe('Sundays (s16)', () => {
  it('s16(1): not a normal Sunday worker – double each hour', () => {
    const r = one(sundayHolidayRows([{ date: '2026-12-20', regularHours: 5, overtimeHours: 0 }], katlego, law, holidays))
    expect(r.kind).toBe('sunday')
    expect(r.rule).toBe('BCEA s16')
    expect(r.legalExtra).toBeCloseTo(2 * R * 5, 2)
  })

  it('s16(2): a short Sunday pays at least a day', () => {
    const r = one(sundayHolidayRows([{ date: '2026-12-20', regularHours: 3, overtimeHours: 0 }], katlego, law, holidays))
    expect(r.legalExtra).toBeCloseTo(480, 2)
  })

  it('s16(1): a normal Sunday worker gets 1.5×; the salary already holds that day', () => {
    const r = one(sundayHolidayRows([{ date: '2026-12-20', regularHours: 9, overtimeHours: 0 }], { ...katlego, worksSundays: true }, law, holidays))
    expect(r.normalWorkDay).toBe(true)
    expect(r.alreadyPaid).toBeCloseTo(480, 2)
    expect(r.legalExtra).toBeCloseTo(240, 2)
  })

  it('Sunday overtime already paid is not paid twice', () => {
    // 6 normal + 3 overtime hours: law 2 × R × 9 = R960; overtime already paid 3 × 1.5 × R53.33 = R240.
    const r = one(sundayHolidayRows([{ date: '2026-12-20', regularHours: 6, overtimeHours: 3 }], katlego, law, holidays))
    expect(r.alreadyPaid).toBeCloseTo(240, 2)
    expect(r.legalExtra).toBeCloseTo(720, 2)
  })

  it('above the threshold: s16 does not apply', () => {
    const r = one(sundayHolidayRows([{ date: '2026-12-20', regularHours: 5, overtimeHours: 0 }], { ...katlego, annualEarnings: 300000 }, law, holidays))
    expect(r.legalExtra).toBe(0)
    expect(r.rule).toBe('Above threshold')
    expect(r.status).toBe('legal')
  })

  it('senior manager: neither s16 nor s18 applies', () => {
    const rows = sundayHolidayRows(
      [{ date: '2026-12-20', regularHours: 5, overtimeHours: 0 }, { date: '2026-12-16', regularHours: 9, overtimeHours: 0 }],
      { ...katlego, rule: 'senior_manager' }, law, holidays
    )
    expect(rows.map(r => r.legalExtra)).toEqual([0, 0])
  })
})

describe('Sunday that is also a public holiday', () => {
  it('uses the rule that pays more', () => {
    const r = one(sundayHolidayRows([{ date: '2027-03-21', regularHours: 9, overtimeHours: 0 }], katlego, law, holidays))
    expect(r.kind).toBe('both')
    // Sunday double 2 × R × 9 = R960; s18(3) day off: R480 + R480 = R960. Either way R960, nothing in the salary.
    expect(r.legalExtra).toBeCloseTo(960, 2)
  })
})

describe('agreements, company rates and HR changes', () => {
  it('bargaining council / sectoral agreement rates replace the law', () => {
    const r = one(sundayHolidayRows(
      [{ date: '2026-12-20', regularHours: 8, overtimeHours: 0 }],
      { ...katlego, rule: 'agreement', agreementName: 'MEIBC', agreementSundayRate: 2, agreementHolidayRate: 2 },
      law, holidays
    ))
    expect(r.rule).toBe('MEIBC')
    expect(r.legalExtra).toBeCloseTo(2 * R * 8, 2)
  })

  it('company "more than the law" pays its own rate and is marked as the company rule', () => {
    const more = { ...law, mode: 'more' as const, sundayOther: 2.5 }
    const r = one(sundayHolidayRows([{ date: '2026-12-20', regularHours: 5, overtimeHours: 0 }], katlego, more, holidays))
    expect(r.legalExtra).toBeCloseTo(2 * R * 5, 2)
    expect(r.companyExtra).toBeCloseTo(2.5 * R * 5, 2)
    expect(r.paid).toBeCloseTo(2.5 * R * 5, 2)
    expect(r.status).toBe('company')
  })

  it('company rates can be paid to people above the threshold when switched on', () => {
    const more = { ...law, mode: 'more' as const, aboveThreshold: true }
    const r = one(sundayHolidayRows([{ date: '2026-12-20', regularHours: 4, overtimeHours: 0 }], { ...katlego, annualEarnings: 600000 }, more, holidays))
    expect(r.legalExtra).toBe(0)
    expect(r.paid).toBeCloseTo(2 * R * 4, 2)
  })

  it('company rates can never go below the law', () => {
    const s = sundayHolidaySettingsFrom({ sunday_holiday_mode: 'more', sunday_ordinary_rate: 1, sunday_other_rate: 1.2, holiday_worked_rate: 1 })
    expect(s).toEqual({ mode: 'more', sundayOrdinary: 1.5, sundayOther: 2, holiday: 2, aboveThreshold: false })
    expect(sundayHolidaySettingsFrom(null)).toEqual(DEFAULT_SUNDAY_HOLIDAY_SETTINGS)
  })

  it('HR paying less: below the law without a reason, then with a reason', () => {
    const day = [{ date: '2026-12-20' as const, regularHours: 5, overtimeHours: 0 }]
    const below = one(sundayHolidayRows(day, katlego, law, holidays, [{ date: '2026-12-20', amount: 300 }]))
    expect(below.paid).toBe(300)
    expect(below.overridden).toBe(true)
    expect(below.status).toBe('below')
    const withReason = one(sundayHolidayRows(day, katlego, law, holidays, [{ date: '2026-12-20', amount: 300, reason: 'Paid time off given instead (written agreement)', detail: '2.5h off on 29 Dec' }]))
    expect(withReason.status).toBe('reason')
    expect(withReason.detail).toBe('2.5h off on 29 Dec')
  })

  it('HR paying more is fine; an override equal to KaiSync’s amount is not an override', () => {
    const day = [{ date: '2026-12-16' as const, regularHours: 9, overtimeHours: 0 }]
    expect(one(sundayHolidayRows(day, katlego, law, holidays, [{ date: '2026-12-16', amount: 600 }])).status).toBe('legal')
    expect(one(sundayHolidayRows(day, katlego, law, holidays, [{ date: '2026-12-16', amount: 480 }])).overridden).toBe(false)
  })

  it('ordinary days are left out; several sessions on one day are one day; totals and stored form', () => {
    const rows = sundayHolidayRows(
      [
        { date: '2026-12-15', regularHours: 9, overtimeHours: 0 },
        { date: '2026-12-16', regularHours: 4, overtimeHours: 0 },
        { date: '2026-12-16', regularHours: 5, overtimeHours: 0 },
        { date: '2026-12-20', regularHours: 5, overtimeHours: 0 },
      ],
      katlego, law, holidays, [{ date: '2026-12-20', amount: 300 }]
    )
    expect(rows.map(r => r.date)).toEqual(['2026-12-16', '2026-12-20'])
    expect(rows[0].hours).toBe(9)
    const t = sundayHolidayTotals(rows)
    expect(t.hours).toBe(14)
    expect(t.total).toBeCloseTo(780, 2)
    expect(t.belowWithoutReason).toBe(1)
    const stored = storeSundayHoliday(rows)
    expect(stored.days[1]).toMatchObject({ date: '2026-12-20', paid: 300, overridden: true, reason: null })
  })
})
