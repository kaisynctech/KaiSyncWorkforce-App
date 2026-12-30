import { describe, expect, it } from 'vitest'
import { bonusForTakeHome, salaryForTakeHome, solveForTakeHome, takeHomeFromSalary, type SalaryContext } from './net-to-gross'
import { calculateMonthlyPaye, taxTableFor } from './sars-paye'
import type { BenefitRow } from './benefits'

const table = taxTableFor('2026-12-31')
const base: SalaryContext = {
  table, dateOfBirth: null, ownPension: 0, ownMedicalAid: 0, medicalAidDependants: 0, union: 0, other: 0,
  benefitRows: [], periodStart: '2026-12-01', periodEnd: '2026-12-31',
  uifRatePercent: 1, uifCeiling: 17712, uifExempt: false, uifFixed: 0,
}
const row = (o: Partial<BenefitRow>): BenefitRow => ({
  id: 'x', kind: 'pension', label: 'Pension fund', amount: null, percent: null, car_value: null,
  car_maintenance_plan: null, business_use_80: null, employee_pays: null, starts_on: '2026-01-01', ends_on: null, ...o,
})

describe('net to gross', () => {
  it('finds the salary for a take-home, to the cent, and it checks out forwards', () => {
    for (const want of [5000, 18000, 25000, 40000, 123456.78]) {
      const r = salaryForTakeHome(want, base)!
      expect(r.takeHome).toBeGreaterThanOrEqual(want)
      expect(r.takeHome - want).toBeLessThan(0.02)
      // One cent less would not be enough.
      expect(takeHomeFromSalary(r.gross - 0.01, base).takeHome).toBeLessThan(want)
      expect(r.paye).toBe(calculateMonthlyPaye(r.gross, null, null, { retirementFundMonthly: 0, medicalAidMonthly: 0, medicalAidDependants: 0 }, { table }))
    }
  })
  it('below the tax threshold only UIF comes off', () => {
    const r = salaryForTakeHome(6930, base)!
    expect(r.paye).toBe(0)
    expect(r.gross).toBe(7000)
    expect(r.uif).toBe(70)
  })
  it('allows for own deductions, medical credits, company benefits and other deductions', () => {
    const c: SalaryContext = {
      ...base, ownPension: 1500, ownMedicalAid: 2000, medicalAidDependants: 2, union: 120, other: 800,
      benefitRows: [row({ kind: 'pension', percent: 7.5 }), row({ id: 'm', kind: 'medical_aid', label: 'Medical aid', amount: 2500 })],
    }
    const r = salaryForTakeHome(25000, c)!
    expect(r.takeHome - 25000).toBeLessThan(0.02)
    expect(r.takeHome).toBeGreaterThanOrEqual(25000)
    // Company pension is 7.5% of the salary found, and is taxed.
    expect(r.benefitsTaxable).toBeCloseTo(r.gross * 0.075 + 2500, 2)
    expect(r.ownDeductions).toBe(3620)
    expect(r.uif).toBe(177.12)
  })
  it('a fixed UIF or an exempt person', () => {
    expect(salaryForTakeHome(10000, { ...base, uifExempt: true })!.uif).toBe(0)
    expect(salaryForTakeHome(10000, { ...base, uifFixed: 50 })!.uif).toBe(50)
  })
  it('works out a bonus paid in hand: taxed as a bonus, as SARS does', () => {
    const allowances = { retirementFundMonthly: 0, medicalAidMonthly: 0, medicalAidDependants: 0 }
    const tax = (bonus: number) => ({
      paye: calculateMonthlyPaye(30000, null, null, allowances, { table, bonus }),
      uif: Math.min(30000 + bonus, 17712) * 0.01,
    })
    const r = bonusForTakeHome(5000, tax)!
    expect(r.takeHome).toBeGreaterThanOrEqual(5000)
    expect(r.takeHome - 5000).toBeLessThan(0.02)
    // R30 000 a month is R360 000 a year: the bonus falls in the 26% band.
    expect(r.bonus).toBeCloseTo(5000 / 0.74, 1)
    expect(r.uif).toBe(0)
  })
  it('gives up when the take-home cannot be reached', () => {
    expect(solveForTakeHome(100, () => 0, 1000)).toBeNull()
  })
})
