import { describe, expect, it } from 'vitest'
import { exactOvertimeRate, overtimePayForHours, payableOvertimeHours } from '@/lib/payroll/overtime-late-offset'

describe('overtime less late arrival', () => {
  it('subtracts one late hour from two overtime hours when the row is ticked', () => {
    expect(payableOvertimeHours(2, 60, true)).toBe(1)
  })

  it('leaves the overtime unchanged when the row is not ticked', () => {
    expect(payableOvertimeHours(2, 60, false)).toBe(2)
  })

  it('does not pay a negative overtime when lateness is longer than the overtime', () => {
    expect(payableOvertimeHours(1, 120, true)).toBe(0)
  })
})

describe('overtimePayForHours', () => {
  it('rounds once, so the table total equals the payslip Overtime line', () => {
    // 0.67h at R30.01 is R20.11 a day (20.1067): 3 days added up R60.33, but 2.01h × R30.01 = R60.32 (what the payslip pays)
    expect(overtimePayForHours([0.67, 0.67, 0.67], 30.01)).toBe(60.32)
    expect(overtimePayForHours([1.5, 2, 0.25], 112.5)).toBe(421.88)
  })
  it('is R0 with no hours or no rate', () => {
    expect(overtimePayForHours([], 100)).toBe(0)
    expect(overtimePayForHours([0, 0], 100)).toBe(0)
    expect(overtimePayForHours([2], 0)).toBe(0)
  })
})

describe('exactOvertimeRate', () => {
  it('uses the full hourly rate × factor when the shown rate is that figure rounded', () => {
    const rate = exactOvertimeRate({ shownRate: 326.69, hourlyRate: 217.79, factor: 1.5, personHasOwnRate: false })
    expect(rate).toBeCloseTo(326.685, 6)
    expect(overtimePayForHours([2.68], rate)).toBe(875.52) // what payroll saved for Andile Cele, Dec 2026
  })
  it('keeps a rate HR typed or saved on the person', () => {
    expect(exactOvertimeRate({ shownRate: 326.69, hourlyRate: 217.79, factor: 1.5, personHasOwnRate: true })).toBe(326.69)
    expect(exactOvertimeRate({ shownRate: 350, hourlyRate: 217.79, factor: 1.5, personHasOwnRate: false })).toBe(350)
  })
  it('no hourly rate: the shown rate', () => {
    expect(exactOvertimeRate({ shownRate: 120, hourlyRate: 0, factor: 1.5, personHasOwnRate: false })).toBe(120)
  })
})
