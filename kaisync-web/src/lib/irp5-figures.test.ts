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
  it('puts back pay for this tax year on 3601', () => {
    const f = slipFigures({
      id: 'y', employee_id: 'e', status: 'approved', period_start: '2026-12-01',
      gross_pay: 29800, paye_amount: 4645, uif_employee: 177.12, uif_employer: 177.12, sdl_amount: 0, eti_amount: 0,
      earnings_breakdown: [{ label: 'Regular Earnings', amount: 28300 }, { label: 'Back pay (Jul–Nov 2026)', amount: 1500 }],
      deductions_breakdown: [],
    }, DEFAULT_SARS_CODES)
    expect(f.codes['3601']).toBe(29800)
    expect(f.unconfirmed).toEqual([])
  })
  it('adds company contributions and benefits from the payslip', () => {
    const f = slipFigures({
      id: 'z', employee_id: 'e', status: 'approved', period_start: '2026-12-01',
      gross_pay: 30000, paye_amount: 7000, uif_employee: 177.12, uif_employer: 177.12, sdl_amount: 0, eti_amount: 0,
      earnings_breakdown: [{ label: 'Regular Earnings', amount: 30000 }], deductions_breakdown: [],
      benefits: { items: [
        { id: 'p', kind: 'pension', label: 'Pension', value: 2250, taxable: 2250 },
        { id: 'm', kind: 'medical_aid', label: 'Medical aid', value: 2500, taxable: 2500 },
        { id: 'c', kind: 'company_car', label: 'Car', value: 10500, taxable: 8400 },
      ] },
    }, DEFAULT_SARS_CODES)
    expect(f.codes).toMatchObject({ '3601': 30000, '3817': 2250, '4001': 2250, '4472': 2250, '3810': 2500, '4474': 2500, '4005': 2500, '3802': 10500, '4582': 8400, '4102': 7000 })
  })
})

describe('slipFigures: lump sums with a directive (31 Dec 2026)', () => {
  it('severance on 3901 with its tax on 4115; back pay for earlier years on 3623 with its tax in 4102; directives listed', () => {
    const f = slipFigures({
      id: 'z', employee_id: 'e', status: 'approved', period_start: '2026-12-01',
      gross_pay: 120000, paye_amount: 24000, uif_employee: 177.12, uif_employer: 177.12, sdl_amount: 0, eti_amount: 0,
      earnings_breakdown: [
        { label: 'Regular Earnings', amount: 20000 },
        { label: 'Severance benefit (directive ABC123)', amount: 80000 },
        { label: 'Back pay for earlier tax years (directive X9)', amount: 20000 },
      ],
      deductions_breakdown: [{ label: 'UIF', amount: 177.12 }, { label: 'PAYE', amount: 24000 }],
      payslip_lines: { extraEarnings: [
        { id: 'ls:3901:t1500000:ABC123:20261215', label: 'Severance benefit (directive ABC123)', amount: 80000 },
        { id: 'ls:3623:t300000:X9:20261210', label: 'Back pay for earlier tax years (directive X9)', amount: 20000 },
      ] },
    }, DEFAULT_SARS_CODES)
    expect(f.codes['3601']).toBe(20000)
    expect(f.codes['3901']).toBe(80000)
    expect(f.codes['3623']).toBe(20000)
    expect(f.codes['4115']).toBe(15000)
    expect(f.codes['4102']).toBe(9000)
    expect(f.directives).toEqual([
      { number: 'ABC123', issued: '2026-12-15', code: '3901', amount: 80000 },
      { number: 'X9', issued: '2026-12-10', code: '3623', amount: 20000 },
    ])
    expect(f.problems).toEqual([])
  })
})
