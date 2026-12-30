import { describe, expect, it } from 'vitest'
import { backPayLabel, backPayLineId, backPayOf, backPayTax, payeWithBackPay, taxYearOf, workOutBackPay, type HistoryRow, type PastSlip } from './back-pay'
import { calculateMonthlyPaye, taxTableFor } from './sars-paye'

const table = taxTableFor('2026-12-31')
const calc = (pay: number, bonus = 0) => calculateMonthlyPaye(pay, null, null, undefined, { table, bonus })

const row = (over: Partial<HistoryRow>): HistoryRow => ({ effective_date: '2026-12-29', created_at: '2026-12-29T10:00:00Z', kind: 'baseline', monthly_salary: 28000, hourly_rate: 0, daily_rate: 0, pay_by_hour: false, pay_basis: 'monthly', ...over })
const slip = (month: string, over: Partial<PastSlip> = {}): PastSlip => ({
  id: month, period_start: `${month}-01`, period_end: `${month}-28`, status: 'paid', approved_at: `${month}-25T10:00:00Z`, created_at: `${month}-01T08:00:00Z`,
  regular_pay: 28000, overtime_pay: 0, gross_pay: 28000, deductions_breakdown: [{ label: 'PAYE', amount: 4000 }], payslip_lines: null, ...over,
})
// SARS example: R28 000 a month, R300 increase back-dated to 1 July, entered and paid in December.
const history = [row({}), row({ kind: 'change', effective_date: '2026-07-01', created_at: '2026-12-10T09:00:00Z', monthly_salary: 28300 })]
const slips = ['2026-06', '2026-07', '2026-08', '2026-09', '2026-10', '2026-11'].map(m => slip(m))

describe('workOutBackPay', () => {
  it('finds the five months paid at the old rate (SARS example)', () => {
    const months = workOutBackPay({ history, slips, beforePeriodStart: '2026-12-01', includeOvertime: true })
    expect(months.map(m => m.month)).toEqual(['2026-07', '2026-08', '2026-09', '2026-10', '2026-11'])
    expect(months.every(m => m.backPay === 300 && m.oldRate === 28000 && m.newRate === 28300)).toBe(true)
  })
  it('taxes it the SARS way: this month plus the extra monthly tax for each month', () => {
    const months = workOutBackPay({ history, slips, beforePeriodStart: '2026-12-01', includeOvertime: true })
    const tax = backPayTax(months, p => calc(p))
    expect(tax).toBeCloseTo((calc(28300) - calc(28000)) * 5, 2)
    const bp = backPayOf([{ id: backPayLineId(tax, months.map(m => m.month)), label: 'Back pay', amount: 1500 }])
    expect(bp).toEqual({ amount: 1500, tax, months: ['2026-07', '2026-08', '2026-09', '2026-10', '2026-11'] })
    expect(payeWithBackPay(28300 + 1500, 0, bp, calc)).toBeCloseTo(calc(28300) + tax, 2)
  })
  it('works on what was paid: part months and unpaid leave', () => {
    const part = slip('2026-09', { regular_pay: 14000, gross_pay: 14000, deductions_breakdown: [{ label: 'Unpaid Leave', amount: 1000 }] })
    const [m] = workOutBackPay({ history, slips: [part], beforePeriodStart: '2026-12-01', includeOvertime: true })
    expect(m.counted).toBe(13000)
    expect(m.backPay).toBe(139.29)
    expect(m.taxable).toBe(13000)
  })
  it('scales overtime unless it was a typed total', () => {
    const ot = slip('2026-09', { overtime_pay: 1000, gross_pay: 29000 })
    expect(workOutBackPay({ history, slips: [ot], beforePeriodStart: '2026-12-01', includeOvertime: true })[0].backPay).toBe(310.71)
    expect(workOutBackPay({ history, slips: [ot], beforePeriodStart: '2026-12-01', includeOvertime: false })[0].backPay).toBe(300)
    const own = slip('2026-09', { overtime_pay: 1000, gross_pay: 29000, payslip_lines: { overtimeOwn: 1000 } })
    const [m] = workOutBackPay({ history, slips: [own], beforePeriodStart: '2026-12-01', includeOvertime: true })
    expect(m.backPay).toBe(300)
    expect(m.note).toMatch(/typed total/)
  })
  it('hourly pay', () => {
    const h = [row({ pay_by_hour: true, pay_basis: 'hourly', hourly_rate: 100, monthly_salary: 0 }), row({ kind: 'change', effective_date: '2026-10-01', created_at: '2026-12-10T09:00:00Z', pay_by_hour: true, pay_basis: 'hourly', hourly_rate: 110, monthly_salary: 0 })]
    const months = workOutBackPay({ history: h, slips: [slip('2026-09', { regular_pay: 16000, gross_pay: 16000 }), slip('2026-10', { regular_pay: 17600, gross_pay: 17600 })], beforePeriodStart: '2026-12-01', includeOvertime: true })
    expect(months).toHaveLength(1)
    expect(months[0]).toMatchObject({ month: '2026-10', unit: 'hour', backPay: 1760 })
  })
  it('leaves out months approved after the change was entered, pending ones and the payslip being paid', () => {
    const later = slip('2026-07', { approved_at: '2026-12-11T10:00:00Z' })
    const pending = slip('2026-08', { status: 'pending' })
    const current = slip('2026-12')
    expect(workOutBackPay({ history, slips: [later, pending, current], beforePeriodStart: '2026-12-01', includeOvertime: true })).toEqual([])
  })
  it('does not pay back a pay cut, and flags a change of pay type', () => {
    const cut = [row({}), row({ kind: 'change', effective_date: '2026-09-01', created_at: '2026-12-10T09:00:00Z', monthly_salary: 27000 })]
    const [m] = workOutBackPay({ history: cut, slips: [slip('2026-09')], beforePeriodStart: '2026-12-01', includeOvertime: true })
    expect(m.backPay).toBeLessThan(0)
    expect(backPayTax([m], p => calc(p))).toBe(0)
    const typeChange = [row({}), row({ kind: 'change', effective_date: '2026-09-01', created_at: '2026-12-10T09:00:00Z', pay_by_hour: true, hourly_rate: 170 })]
    expect(workOutBackPay({ history: typeChange, slips: [slip('2026-09')], beforePeriodStart: '2026-12-01', includeOvertime: true })[0].note).toMatch(/Pay type changed/)
  })
})

describe('labels and tax years', () => {
  it('names the months', () => {
    expect(backPayLabel(['2026-09', '2026-10', '2026-11'])).toBe('Back pay (Sep–Nov 2026)')
    expect(backPayLabel(['2026-11'])).toBe('Back pay (Nov 2026)')
    expect(backPayLabel(['2026-12', '2027-01'])).toBe('Back pay (Dec 2026–Jan 2027)')
    expect(backPayLabel(['2026-07', '2026-09'])).toBe('Back pay (2 months)')
  })
  it('SARS year of assessment runs March to February', () => {
    expect(taxYearOf('2026-02-28')).toBe(2026)
    expect(taxYearOf('2026-03-31')).toBe(2027)
    expect(taxYearOf('2027-02-28')).toBe(2027)
  })
  it('a payslip without back pay', () => {
    expect(backPayOf([{ id: 'fp:leave', label: 'x', amount: 5 }])).toEqual({ amount: 0, tax: 0, months: [] })
    expect(payeWithBackPay(20000, 0, backPayOf([]), calc)).toBe(Math.round(calc(20000) * 100) / 100)
  })
})

describe('withoutOneMonthLines', () => {
  it('drops back pay and final pay lines, keeps the rest', async () => {
    const { withoutOneMonthLines } = await import('./back-pay')
    const lines = [{ id: 'bp:t100:2026-09', label: 'Back pay', amount: 1 }, { id: 'fp:leave', label: 'Leave', amount: 2 }, { id: 'abc', label: 'Travel', amount: 3 }]
    expect(withoutOneMonthLines(lines).map(l => l.id)).toEqual(['abc'])
  })
})

describe('rate paid = salary history when the pay lines were last worked out', () => {
  it('a payslip approved after the raise was entered but worked out before it gets back pay', async () => {
    const { workOutBackPay } = await import('./back-pay')
    const late = slip('2026-11', { approved_at: '2026-12-20T10:00:00Z', audit_log: [{ action: 'refreshed', at: '2026-11-25T10:00:00Z' }, { action: 'approved', at: '2026-12-20T10:00:00Z' }] })
    const [m] = workOutBackPay({ history, slips: [late], beforePeriodStart: '2026-12-01', includeOvertime: true })
    expect(m.backPay).toBe(300)
  })
  it('a payslip worked out again after the raise was entered gets none', async () => {
    const { workOutBackPay } = await import('./back-pay')
    const redone = slip('2026-11', { audit_log: [{ action: 'refreshed', at: '2026-12-15T10:00:00Z' }] })
    expect(workOutBackPay({ history, slips: [redone], beforePeriodStart: '2026-12-01', includeOvertime: true })).toEqual([])
  })
})

describe('staleSalaryLine', () => {
  const h = [
    { effective_date: '2026-12-29', created_at: '2026-12-29T21:00:00Z', kind: 'baseline', monthly_salary: 52600, hourly_rate: 0, daily_rate: 0 },
    { effective_date: '2026-02-01', created_at: '2026-12-30T13:00:00Z', kind: 'change', monthly_salary: 55000, hourly_rate: 0, daily_rate: 0 },
  ]
  it('a full month at the old rate moves to the new one', async () => {
    const { staleSalaryLine } = await import('./back-pay')
    expect(staleSalaryLine({ savedRegular: 52600, engineRegular: 55000, basis: 'monthly', history: h, periodEnd: '2026-12-31', currentFallback: 55000 })).toEqual({ oldRate: 52600, newRate: 55000 })
  })
  it('a part month at the old rate too', async () => {
    const { staleSalaryLine } = await import('./back-pay')
    expect(staleSalaryLine({ savedRegular: 26300, engineRegular: 27500, basis: 'monthly', history: h, periodEnd: '2026-12-31', currentFallback: 55000 })).not.toBeNull()
  })
  it('a salary line a person typed is kept', async () => {
    const { staleSalaryLine } = await import('./back-pay')
    expect(staleSalaryLine({ savedRegular: 50000, engineRegular: 55000, basis: 'monthly', history: h, periodEnd: '2026-12-31', currentFallback: 55000 })).toBeNull()
    expect(staleSalaryLine({ savedRegular: 55000, engineRegular: 55000, basis: 'monthly', history: h, periodEnd: '2026-12-31', currentFallback: 55000 })).toBeNull()
  })
  it('hourly pay uses the hourly rate', async () => {
    const { staleSalaryLine } = await import('./back-pay')
    const hh = [{ effective_date: '2026-01-01', created_at: '2026-12-29T21:00:00Z', kind: 'baseline', monthly_salary: 0, hourly_rate: 100, daily_rate: 0 },
      { effective_date: '2026-12-01', created_at: '2026-12-30T13:00:00Z', kind: 'change', monthly_salary: 0, hourly_rate: 110, daily_rate: 0 }]
    expect(staleSalaryLine({ savedRegular: 16000, engineRegular: 17600, basis: 'hourly', history: hh, periodEnd: '2026-12-31', currentFallback: 110 })).toEqual({ oldRate: 100, newRate: 110 })
  })
  it('rateChangedSince tells the payslip screen', async () => {
    const { rateChangedSince } = await import('./back-pay')
    expect(rateChangedSince({ history: h, periodEnd: '2026-12-31', basis: 'monthly', linesAt: '2026-12-30T10:00:00Z' })).toEqual({ was: 52600, now: 55000 })
    expect(rateChangedSince({ history: h, periodEnd: '2026-12-31', basis: 'monthly', linesAt: '2026-12-30T14:00:00Z' })).toBeNull()
  })
})

describe('lump sums with a SARS directive (31 Dec 2026)', () => {
  it('the payslip line keeps the code, tax, directive number and date', async () => {
    const { lumpSumLineId, parseLumpSumId, lumpSumsOf, notUifPay, backPayOf, withoutOneMonthLines, cleanDirective } = await import('./back-pay')
    const id = lumpSumLineId({ code: '3901', tax: 12345.67, directive: 'abc-123 456', issued: '2026-12-15' })
    expect(id).toBe('ls:3901:t1234567:ABC123456:20261215')
    expect(parseLumpSumId(id)).toEqual({ code: '3901', tax: 12345.67, directive: 'ABC123456', issued: '2026-12-15' })
    expect(parseLumpSumId('ls:3999:t1:A:20261215')).toBeNull()
    expect(cleanDirective('1234567890123456789')).toHaveLength(15)
    const lines = [
      { id, label: 'Severance benefit (directive ABC123456)', amount: 80000 },
      { id: 'ls:3623:t300000:X9:20261210', label: 'Back pay for earlier tax years (directive X9)', amount: 20000 },
      { id: 'bp:t7900:2026-10.2026-11', label: 'Back pay (Oct–Nov 2026)', amount: 1500 },
      { id: 'other', label: 'Income', amount: 100 },
    ]
    expect(lumpSumsOf(lines).map(l => [l.code, l.amount, l.tax])).toEqual([['3901', 80000, 12345.67], ['3623', 20000, 3000]])
    // PAYE: all three are taxed apart from the monthly pay; their tax is added.
    expect(backPayOf(lines)).toEqual({ amount: 101500, tax: 15424.67, months: ['2026-10', '2026-11'] })
    // UIF and SDL: only severance and lump sums on leaving are left out.
    expect(notUifPay(lines)).toBe(80000)
    expect(withoutOneMonthLines(lines).map(l => l.id)).toEqual(['other'])
  })
})
