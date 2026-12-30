import { describe, expect, it } from 'vitest'
import { allowancesWithBenefits, benefitCodes, benefitsForPeriod, parseBenefits, type BenefitRow } from './benefits'
import { calculateMonthlyPaye, taxTableFor } from './sars-paye'

const row = (o: Partial<BenefitRow>): BenefitRow => ({ id: 'b', kind: 'other', label: 'x', amount: null, percent: null, car_value: null, car_maintenance_plan: false, business_use_80: false, employee_pays: 0, starts_on: '2026-01-01', ends_on: null, ...o })

describe('benefitsForPeriod', () => {
  it('company pension as a % of the salary line, medical aid, car, other', () => {
    const b = benefitsForPeriod([
      row({ id: 'p', kind: 'pension', label: 'Pension', percent: 7.5 }),
      row({ id: 'm', kind: 'medical_aid', label: 'Medical aid', amount: 2500 }),
      row({ id: 'c', kind: 'company_car', label: 'Hilux', car_value: 450000, car_maintenance_plan: true, employee_pays: 500 }),
      row({ id: 'o', kind: 'other', label: 'Meals', amount: 300 }),
    ], '2026-12-01', '2026-12-31', 30000)
    expect(b.items.map(i => [i.id, i.value, i.taxable, i.irp5])).toEqual([
      ['p', 2250, 2250, '3817'], ['m', 2500, 2500, '3810'], ['c', 14125, 11300, '3802'], ['o', 300, 300, '3801'],
    ])
    expect(b.totals).toEqual({ value: 19175, taxable: 16350, retirement: 2250, medical: 2500 })
  })
  it('a car used at least 80% for business: PAYE on 20%', () => {
    const b = benefitsForPeriod([row({ kind: 'company_car', car_value: 300000, business_use_80: true })], '2026-12-01', '2026-12-31', 0)
    expect(b.items[0]).toMatchObject({ value: 10500, taxable: 2100 })
  })
  it('only benefits running in the month', () => {
    const rows = [row({ id: 'a', amount: 100, starts_on: '2027-01-01' }), row({ id: 'b', amount: 100, ends_on: '2026-11-30' }), row({ id: 'c', amount: 100, starts_on: '2026-12-31' }), row({ id: 'd', amount: 100, ends_on: '2026-12-01' })]
    expect(benefitsForPeriod(rows, '2026-12-01', '2026-12-31', 0).items.map(i => i.id)).toEqual(['c', 'd'])
  })
})

describe('PAYE with benefits', () => {
  it('taxes the benefit, and company retirement and medical aid count for the deduction and credits', () => {
    const table = taxTableFor('2026-12-31')
    const b = benefitsForPeriod([row({ kind: 'pension', amount: 2000 }), row({ kind: 'medical_aid', amount: 2500 })], '2026-12-01', '2026-12-31', 30000)
    const al = allowancesWithBenefits({ retirementFundMonthly: 0, medicalAidMonthly: 0, medicalAidDependants: 1 }, b)
    expect(al).toEqual({ retirementFundMonthly: 2000, medicalAidMonthly: 2500, medicalAidDependants: 1 })
    const paye = calculateMonthlyPaye(30000 + b.totals.taxable, null, null, al, { table })
    // Same as SARS: tax on (30 000 + 4 500 - 2 000 retirement) less medical credits for 2 people.
    const plain = calculateMonthlyPaye(32500, null, null, undefined, { table })
    expect(paye).toBeCloseTo(plain - 376 * 2, 2)
  })
})

describe('IRP5 and saved benefits', () => {
  it('codes', () => {
    const b = benefitsForPeriod([row({ kind: 'provident', amount: 1000 }), row({ kind: 'medical_aid', amount: 2500 }), row({ kind: 'company_car', car_value: 300000 })], '2026-12-01', '2026-12-31', 0)
    expect(benefitCodes(b)).toEqual({ '3825': 1000, '4003': 1000, '4473': 1000, '3810': 2500, '4474': 2500, '4005': 2500, '3802': 10500, '4582': 8400 })
  })
  it('parses what the payroll function saved, and ignores junk', () => {
    const b = benefitsForPeriod([row({ kind: 'medical_aid', amount: 2500 })], '2026-12-01', '2026-12-31', 0)
    expect(parseBenefits(JSON.parse(JSON.stringify(b)))).toEqual(b)
    expect(parseBenefits(null).items).toEqual([])
    expect(parseBenefits({ items: [{ kind: 'bogus', value: 5 }, { kind: 'other', value: -1 }] }).items).toEqual([])
  })
})
