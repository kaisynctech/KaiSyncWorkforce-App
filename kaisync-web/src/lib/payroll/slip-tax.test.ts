import { describe, expect, it } from 'vitest'
import { autoUif, taxablePay, uifFor, unpaidLeaveAfterLeaveChange } from '@/lib/payroll/slip-tax'
import { calculateMonthlyPaye, taxTableFor } from '@/lib/payroll/sars-paye'

describe('tax on pay after unpaid leave', () => {
  it('pay after unpaid leave', () => {
    expect(taxablePay(13500, 623.56)).toBe(12876.44)
    expect(taxablePay(1000, 2000)).toBe(0)
  })

  it('Vanessa (Nov 2026): PAYE and UIF on R12 876.44, not R13 500', () => {
    const table = taxTableFor('2026-11-30', null)
    expect(calculateMonthlyPaye(13500, null, null, undefined, { table })).toBe(945)
    const paye = calculateMonthlyPaye(taxablePay(13500, 623.56), null, null, undefined, { table })
    expect(paye).toBeCloseTo(832.76, 0) // 12 876.44 x 12 x 18% - R17 820 rebate, over 12
    expect(autoUif(135, { gross: 13500, taxable: 12876.44, ratePercent: 1, ceiling: 17712, fixed: 0, exempt: false })).toBe(128.76)
  })

  it('UIF keeps the ceiling', () => {
    expect(uifFor(40000, 1, 17712)).toBe(177.12)
    expect(autoUif(177.12, { gross: 40000, taxable: 38000, ratePercent: 1, ceiling: 17712, fixed: 0, exempt: false })).toBe(177.12)
  })

  it('keeps a typed, fixed, exempt or nil UIF', () => {
    const o = { gross: 13500, taxable: 12876.44, ratePercent: 1, ceiling: 17712, fixed: 0, exempt: false }
    expect(autoUif(150, o)).toBe(150)
    expect(autoUif(150, { ...o, fixed: 150 })).toBe(150)
    expect(autoUif(0, { ...o, exempt: true })).toBe(0)
    expect(autoUif(0, o)).toBe(0)
  })
})

describe('fixed UIF copied from a saved payslip', () => {
  it('Vanessa: fixed R135 = 1% of R13 500 is automatic, so unpaid leave lowers it to R128.76', () => {
    expect(autoUif(135, { gross: 13500, taxable: 12876.44, ratePercent: 1, ceiling: 17712, fixed: 135, exempt: false })).toBe(128.76)
  })
  it('a fixed UIF HR set to something else stays', () => {
    expect(autoUif(100, { gross: 13500, taxable: 12876.44, ratePercent: 1, ceiling: 17712, fixed: 100, exempt: false })).toBe(100)
  })
})

describe('unpaid leave changed after tax was worked out', () => {
  it('Katlego: UIF R111.50 on R11 150 goes back to R177.12 when the R11 150 unpaid leave is cancelled', () => {
    expect(autoUif(111.5, { gross: 22300, taxable: 22300, ratePercent: 1, ceiling: 17712, fixed: 0, exempt: false, previousTaxable: 11150 })).toBe(177.12)
  })
  it('a typed UIF stays', () => {
    expect(autoUif(100, { gross: 22300, taxable: 22300, ratePercent: 1, ceiling: 17712, fixed: 0, exempt: false, previousTaxable: 11150 })).toBe(100)
  })
})

describe('unpaid leave line follows approved leave', () => {
  it('leave cancelled: 13 days at R857.69 come off', () => {
    expect(unpaidLeaveAfterLeaveChange(11150, 13, 0, 857.6923076923077)).toBe(0)
  })
  it('HR-added days stay when leave changes', () => {
    expect(unpaidLeaveAfterLeaveChange(11150 + 500, 13, 0, 857.6923076923077)).toBe(500)
  })
  it('no change when days are the same or unknown', () => {
    expect(unpaidLeaveAfterLeaveChange(623.56, 0, 0, 623.56)).toBe(623.56)
    expect(unpaidLeaveAfterLeaveChange(623.56, undefined, 2, 623.56)).toBe(623.56)
  })
  it('leave approved: days added', () => {
    expect(unpaidLeaveAfterLeaveChange(0, 0, 2, 500)).toBe(1000)
  })
})

describe('autoUif after overtime or Sunday / public holiday pay changes (23 Dec 2026)', () => {
  it('a UIF frozen at the pay before overtime went up follows the new pay', () => {
    // Zodwa Cele: R11,000 salary, UIF R110 saved; Sunday / public holiday pay R1,116.92 added.
    expect(autoUif(110, { gross: 12116.92, taxable: 12116.92, ratePercent: 1, ceiling: 17712, fixed: 110, exempt: false, previousTaxables: [11000] })).toBe(121.17)
  })
  it('without the earlier pay it stays (could be a UIF HR set)', () => {
    expect(autoUif(110, { gross: 12116.92, taxable: 12116.92, ratePercent: 1, ceiling: 17712, fixed: 110, exempt: false })).toBe(110)
  })
  it('a UIF HR set to something else stays', () => {
    expect(autoUif(95, { gross: 12116.92, taxable: 12116.92, ratePercent: 1, ceiling: 17712, fixed: 95, exempt: false, previousTaxables: [11000] })).toBe(95)
  })
})

describe('autoUif: a UIF frozen at 1% of the salary line (23 Dec 2026)', () => {
  it('follows the pay once overtime is already saved', () => {
    expect(autoUif(110, { gross: 12116.92, taxable: 12116.92, ratePercent: 1, ceiling: 17712, fixed: 110, exempt: false, previousTaxables: [12116.92, 11000] })).toBe(121.17)
  })
})
