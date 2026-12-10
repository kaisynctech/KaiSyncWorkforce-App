import { describe, expect, it } from 'vitest'
import { BUILTIN_TAX_YEARS, calculateMonthlyPaye, taxTableFor, taxYearFromRow } from './sars-paye'

// Worked by hand from SARS's published brackets and rebates (sars.gov.za, checked 10 Dec 2026).
describe('SARS figures by tax year', () => {
  it('picks the tax year from the payslip date', () => {
    expect(taxTableFor('2026-02-28').taxYear).toBe(2026)
    expect(taxTableFor('2026-03-01').taxYear).toBe(2027)
    expect(taxTableFor('2026-12-31').taxYear).toBe(2027)
  })

  it('keeps using the latest year until SARS publishes the next one', () => {
    expect(taxTableFor('2027-03-31').taxYear).toBe(2027)
  })

  it('R30,000 a month in February 2026 (2025/26 tables): R4,783.08', () => {
    // 42 678 + (360 000 − 237 100) × 26% = 74 632 − 17 235 rebate = 57 397 ÷ 12
    expect(calculateMonthlyPaye(30_000, null, null, undefined, { table: taxTableFor('2026-02-28') })).toBeCloseTo(4783.08, 2)
  })

  it('R30,000 a month in December 2026 (2026/27 tables): R4,681.00', () => {
    // 44 118 + (360 000 − 245 100) × 26% = 73 992 − 17 820 rebate = 56 172 ÷ 12
    expect(calculateMonthlyPaye(30_000, null, null, undefined, { table: taxTableFor('2026-12-31') })).toBeCloseTo(4681.0, 2)
  })

  it('reads a database row the same as the built-in copy', () => {
    const row = {
      tax_year: 2027, starts_on: '2026-03-01', ends_on: '2027-02-28',
      brackets: BUILTIN_TAX_YEARS[1].brackets.map(b => ({ up_to: b.upTo, base: b.base, rate: b.rate })),
      rebate_primary: 17820, rebate_secondary: 9765, rebate_tertiary: 3249,
      medical_credit_main: 376, medical_credit_first_dependant: 376, medical_credit_other_dependant: 254,
      retirement_rate: 0.275, retirement_cap_annual: 430000,
    }
    expect(taxYearFromRow(row)).toEqual(BUILTIN_TAX_YEARS[1])
  })
})

describe('Bonus taxed as an annual payment (fix, 10 Dec 2026)', () => {
  const table = taxTableFor('2026-12-31')

  it('R20,000 salary + R10,000 bonus: R2,115 on the salary + R2,192 on the bonus = R4,307', () => {
    // Salary: 240 000 × 18% = 43 200 − 17 820 = 25 380 ÷ 12 = 2 115.00
    // With bonus: 44 118 + (250 000 − 245 100) × 26% = 45 392 − 17 820 = 27 572; 27 572 − 25 380 = 2 192.00
    expect(calculateMonthlyPaye(20_000, null, null, undefined, { table, bonus: 10_000 })).toBeCloseTo(4307.0, 2)
  })

  it('is less than the old way, which taxed the bonus as if paid every month (R4,681)', () => {
    const old = calculateMonthlyPaye(30_000, null, null, undefined, { table })
    const now = calculateMonthlyPaye(20_000, null, null, undefined, { table, bonus: 10_000 })
    expect(old).toBeCloseTo(4681.0, 2)
    expect(now).toBeLessThan(old)
  })

  it('a bonus alone, under the tax threshold for the year, pays no PAYE', () => {
    expect(calculateMonthlyPaye(5_000, null, null, undefined, { table, bonus: 3_000 })).toBe(0)
  })

  it('a tax directive applies the rate to salary and bonus together', () => {
    expect(calculateMonthlyPaye(20_000, null, 25, undefined, { table, bonus: 10_000 })).toBeCloseTo(7500, 2)
  })
})

describe('Age rebates use the age at the end of the tax year (fix, 10 Dec 2026)', () => {
  const table = taxTableFor('2026-12-31')

  it('turns 65 in January 2027: secondary rebate for all of 2026/27 (R3,867.25 on R30,000)', () => {
    // 73 992 − (17 820 + 9 765) = 46 407 ÷ 12
    expect(calculateMonthlyPaye(30_000, '1962-01-15', null, undefined, { table })).toBeCloseTo(3867.25, 2)
  })

  it('turns 65 in March 2027 (next tax year): primary rebate only', () => {
    expect(calculateMonthlyPaye(30_000, '1962-03-15', null, undefined, { table })).toBeCloseTo(4681.0, 2)
  })

  it('turns 75 in February 2027: all three rebates', () => {
    // 73 992 − (17 820 + 9 765 + 3 249) = 43 158 ÷ 12 = 3 596.50
    expect(calculateMonthlyPaye(30_000, '1952-02-10', null, undefined, { table })).toBeCloseTo(3596.5, 2)
  })
})
