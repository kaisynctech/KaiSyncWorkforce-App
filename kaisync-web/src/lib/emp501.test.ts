import { describe, expect, it } from 'vitest'
import { buildEmp501 } from './emp501'

const cert = (paye: number, uif: number, n: string | null = 'X') => ({ name: 'A', number: n, type: paye ? 'IRP5' : 'IT3(a)', taxable: 1000, nonTaxable: 0, paye, uif, sdl: 0, eti: 0 })

describe('buildEmp501', () => {
  const opening = ['03', '04'].map(m => ({ month: `2026-${m}-01`, paye: 100, sdl: 0, uif: 20, eti: 0, paid_amount: 120, prn: `P${m}`, paid_on: '2026-04-07' }))
  const filings = [{ period_start: '2026-05-01', paye: 100, sdl: 0, uif: 20, eti: 0, total_due: 120, amount_paid: 120, prn: 'P05', paid_on: '2026-06-05' }]
  it('adds the months, certificates and differences', () => {
    const e = buildEmp501({ taxYear: 2027, today: '2026-05-31', firstKaisyncMonth: '2026-05', filings, opening, certificates: [cert(200, 40), cert(100, 20, null)] })
    expect(e.months.map(m => `${m.month} ${m.source} ${m.prn}`)).toEqual(['2026-03 Before KaiSync P03', '2026-04 Before KaiSync P04', '2026-05 KaiSync P05'])
    expect(e.declared).toEqual({ paye: 300, sdl: 0, uif: 60, eti: 0, due: 360, paid: 360 })
    expect(e.certificates).toMatchObject({ count: 2, issued: 1, irp5: 2, paye: 300, uif: 60 })
    expect(e.differences).toEqual({ paye: 0, uif: 0, sdl: 0, eti: 0, payments: 0 })
    expect(e.complete).toBe(true)
  })
  it('shows months without figures and differences', () => {
    const e = buildEmp501({ taxYear: 2027, today: '2026-06-30', firstKaisyncMonth: '2026-05', filings, opening, certificates: [cert(150, 40)] })
    expect(e.months[3]).toMatchObject({ month: '2026-06', source: 'Not declared' })
    expect(e.complete).toBe(false)
    expect(e.differences.paye).toBe(150)
  })
})
