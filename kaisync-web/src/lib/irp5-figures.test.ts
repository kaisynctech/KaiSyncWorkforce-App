import { describe, expect, it } from 'vitest'
import { slipFigures } from './irp5-figures'
import { DEFAULT_SARS_CODES } from './sars-codes'

describe('slipFigures: final pay', () => {
  it('puts leave paid out on 3605 and notice pay on 3601', () => {
    // Ironvale test payslip, 30 Dec 2026: last day 29 Dec, 14.92 days leave and 4 weeks notice paid out.
    const f = slipFigures({
      id: 'x', employee_id: 'e', status: 'approved', period_start: '2026-12-01',
      gross_pay: 46360.79, paye_amount: 9656.59, uif_employee: 165.69, uif_employer: 165.69, sdl_amount: 0, eti_amount: 0,
      earnings_breakdown: [
        { label: 'Regular Earnings', amount: 17025.81 },
        { label: 'Leave paid out (14.92 days)', amount: 12533.7 },
        { label: 'Notice pay (4 weeks)', amount: 16801.28 },
      ],
      deductions_breakdown: [{ label: 'UIF', amount: 165.69 }, { label: 'PAYE', amount: 9656.59 }],
    }, DEFAULT_SARS_CODES)
    expect(f.codes['3601']).toBe(33827.09)
    expect(f.codes['3605']).toBe(12533.7)
    expect(f.codes['4102']).toBe(9656.59)
    expect(f.unconfirmed).toEqual([])
    expect(f.problems).toEqual([])
  })
})
