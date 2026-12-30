import { describe, expect, it } from 'vitest'
import { earningsChanged, fixedLinesChanged, retaxForEarnings, type RetaxInput } from './retax-extras'
import { calculateMonthlyPaye, taxTableFor } from './sars-paye'

const table = taxTableFor('2026-12-31')
const leave = { id: 'fp:leave', label: 'Leave paid out (14.92 days)', amount: 12533.7 }
const notice = { id: 'fp:notice', label: 'Notice pay (4 weeks)', amount: 16801.28 }
const regular = 17025.81
const payeRegular = calculateMonthlyPaye(regular, null, null, undefined, { table })

function input(over: Partial<RetaxInput>): RetaxInput {
  return {
    regular, overtime: 0, bonus: 0, incentive: 0, refund: 0, unpaidLeave: 0,
    paye: payeRegular, uif: 170.26,
    oldEarnings: [], newEarnings: [leave, notice],
    payItems: null, table, dateOfBirth: null,
    uifRatePercent: 1, uifCeiling: 17712, uifFixed: 0, uifExempt: false,
    ...over,
  }
}

describe('retaxForEarnings', () => {
  it('taxes leave paid out like a bonus and notice pay as normal pay', () => {
    const r = retaxForEarnings(input({}))
    const monthly = regular + notice.amount
    expect(r.paye).toBe(calculateMonthlyPaye(monthly, null, null, undefined, { table, bonus: leave.amount }))
    expect(r.paye).toBeGreaterThan(payeRegular + 5000)
    expect(r.uif).toBe(177.12)
  })
  it('keeps PAYE a person typed', () => {
    const r = retaxForEarnings(input({ paye: 1234.56 }))
    expect(r.paye).toBe(1234.56)
  })
  it('goes back to the plain figure when the lines are removed', () => {
    const withLines = retaxForEarnings(input({}))
    const r = retaxForEarnings(input({ paye: withLines.paye, uif: withLines.uif, oldEarnings: [leave, notice], newEarnings: [] }))
    expect(r.paye).toBe(payeRegular)
    expect(r.uif).toBe(170.26)
  })
  it('keeps a fixed UIF amount', () => {
    expect(retaxForEarnings(input({ uif: 150, uifFixed: 150 })).uif).toBe(150)
  })
  it('taxes a bonus typed on the payslip as a bonus (31 Dec 2026)', () => {
    const fixed = { regular, overtime: 0, bonus: 0, incentive: 0, refund: 0, unpaidLeave: 0 }
    const r = retaxForEarnings(input({ bonus: 10000, oldEarnings: [], newEarnings: [], before: fixed }))
    expect(r.paye).toBe(calculateMonthlyPaye(regular, null, null, undefined, { table, bonus: 10000 }))
    expect(r.uif).toBe(177.12)
    // PAYE a person typed stays.
    expect(retaxForEarnings(input({ bonus: 10000, paye: 999, oldEarnings: [], newEarnings: [], before: fixed })).paye).toBe(999)
    // A salary line changed by hand: PAYE follows.
    const up = retaxForEarnings(input({ regular: 20000, oldEarnings: [], newEarnings: [], before: fixed }))
    expect(up.paye).toBe(calculateMonthlyPaye(20000, null, null, undefined, { table }))
  })
  it('spots a change in the lines', () => {
    expect(earningsChanged([leave], [leave])).toBe(false)
    expect(earningsChanged([leave], [{ ...leave, amount: 1 }])).toBe(true)
    expect(earningsChanged([], [notice])).toBe(true)
    const f = { regular: 1, overtime: 0, bonus: 0, incentive: 0, refund: 0, unpaidLeave: 0 }
    expect(fixedLinesChanged(f, { ...f })).toBe(false)
    expect(fixedLinesChanged(f, { ...f, bonus: 5 })).toBe(true)
  })
})

describe('lump sums with a directive on the payslip (31 Dec 2026)', () => {
  it('PAYE = the monthly PAYE + exactly the tax on the directive; severance is not UIF pay', () => {
    const sev = { id: 'ls:3901:t2000000:ABC123:20261215', label: 'Severance benefit (directive ABC123)', amount: 80000 }
    const r = retaxForEarnings(input({ regular: 10000, paye: calculateMonthlyPaye(10000, null, null, undefined, { table }), uif: 100, oldEarnings: [], newEarnings: [sev] }))
    expect(r.paye).toBe(Math.round((calculateMonthlyPaye(10000, null, null, undefined, { table }) + 20000) * 100) / 100)
    expect(r.uif).toBe(100)
  })
})
