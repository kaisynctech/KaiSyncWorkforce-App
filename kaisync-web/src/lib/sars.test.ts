import { describe, expect, it } from 'vitest'
import { emp201DueDate, emp201Totals, filingStatus, sarsReadiness, sarsTaxYear, slipPaye, taxYearMonths, typedPayeLines, type SarsSlip } from './sars'

const slip = (o: Partial<SarsSlip>): SarsSlip => ({ id: 'x', employee_id: 'e', status: 'approved', period_start: '2026-12-01', period_end: '2026-12-31',
  gross_pay: 0, paye_amount: 0, uif_employee: 0, uif_employer: 0, sdl_amount: 0, eti_amount: 0, ...o })

describe('EMP201 totals', () => {
  it('adds approved and paid payslips, counts pending, leaves out rejected', () => {
    const t = emp201Totals([
      slip({ paye_amount: '1299.07', uif_employee: '158.58', uif_employer: '158.58', sdl_amount: 158.58, gross_pay: 15858.2 }),
      slip({ status: 'paid', paye_amount: 700, uif_employee: 100, uif_employer: 100, eti_amount: 50, gross_pay: 10000 }),
      slip({ status: 'pending', paye_amount: 999 }),
      slip({ status: 'rejected', paye_amount: 999 }),
    ])
    expect(t).toMatchObject({ paye: 1999.07, uif: 517.16, sdl: 158.58, eti: 50, count: 2, pending: 1, gross: 25858.2 })
    expect(t.due).toBe(2624.81)
  })
  it('never goes below zero when ETI is bigger', () => {
    expect(emp201Totals([slip({ paye_amount: 10, eti_amount: 500 })]).due).toBe(0)
  })
})

describe('EMP201 due date', () => {
  it('is the 7th of the next month', () => { expect(emp201DueDate('2026-12-31')).toBe('2027-01-07') })
  it('moves to Friday when the 7th is a Saturday or Sunday', () => {
    expect(emp201DueDate('2027-01-31')).toBe('2027-02-05') // 7 Feb 2027 is a Sunday
    expect(emp201DueDate('2026-10-31')).toBe('2026-11-06') // 7 Nov 2026 is a Saturday
  })
})

describe('tax year', () => {
  it('March to February', () => {
    expect(sarsTaxYear('2026-12-01')).toEqual({ year: 2027, start: '2026-03-01', end: '2027-02-28' })
    expect(sarsTaxYear('2027-02-10').year).toBe(2027)
    expect(sarsTaxYear('2027-03-01').year).toBe(2028)
    expect(sarsTaxYear('2028-01-01').end).toBe('2028-02-29')
  })
  it('lists the months from March', () => {
    const m = taxYearMonths(2027)
    expect(m[0]).toBe('2026-03-01'); expect(m[9]).toBe('2026-12-01'); expect(m[11]).toBe('2027-02-01')
  })
})

describe('before you file', () => {
  const base = { sdlRegistered: false, payeReference: '7123', uifReference: 'U123', sdlReference: '', averageMonthlyGross: 30000, people: [] }
  it('flags SDL when pay is over R500 000 a year and SDL is off', () => {
    expect(sarsReadiness({ ...base, averageMonthlyGross: 227000 }).map(i => i.key)).toContain('sdl')
    expect(sarsReadiness({ ...base, averageMonthlyGross: 41000 }).map(i => i.key)).not.toContain('sdl')
    expect(sarsReadiness({ ...base, sdlRegistered: true, sdlReference: 'L1', averageMonthlyGross: 227000 }).map(i => i.key)).not.toContain('sdl')
  })
  it('lists missing reference numbers', () => {
    expect(sarsReadiness({ ...base, payeReference: '', uifReference: '' }).find(i => i.key === 'refs')?.title).toBe('No PAYE or UIF reference number')
    expect(sarsReadiness({ ...base, sdlRegistered: true }).find(i => i.key === 'refs')?.title).toBe('No SDL reference number')
  })
  it('lists people missing tax number, ID or address, but not contractors', () => {
    const issues = sarsReadiness({ ...base, people: [
      { id: '1', name: 'A', tax_number: '', id_number: '9001015009087', address: 'x' },
      { id: '2', name: 'B', tax_number: '0123456789', id_number: '', address: '' },
      { id: '3', name: 'C', worker_type: 'contractor' },
    ] })
    expect(issues.find(i => i.key === 'tax')?.people).toEqual(['A'])
    expect(issues.find(i => i.key === 'id')?.title).toBe('1 person has no ID number · 1 has no address')
  })
})

describe('EMP201 filing status', () => {
  const base = { dueDate: '2026-12-07', today: '2026-12-29' }
  it('filed and still matching', () => {
    expect(filingStatus({ ...base, dueNow: 1515, filedTotal: 1515 })).toEqual({ kind: 'filed' })
    expect(filingStatus({ ...base, dueNow: 1515.004, filedTotal: 1515 })).toEqual({ kind: 'filed' })
  })
  it('changed up or down after filing, to the cent', () => {
    expect(filingStatus({ ...base, dueNow: 1615.5, filedTotal: 1515 })).toEqual({ kind: 'changed', diff: 100.5 })
    expect(filingStatus({ ...base, dueNow: 0, filedTotal: 1515 })).toEqual({ kind: 'changed', diff: -1515 })
    expect(filingStatus({ ...base, dueNow: 1515.01, filedTotal: 1515 })).toEqual({ kind: 'changed', diff: 0.01 })
  })
  it('filed with R0 stays filed even when overdue', () => {
    expect(filingStatus({ ...base, dueNow: 0, filedTotal: 0 })).toEqual({ kind: 'filed' })
  })
  it('not filed: due, due today, or overdue', () => {
    expect(filingStatus({ dueNow: 1515, filedTotal: null, dueDate: '2027-01-07', today: '2026-12-29' })).toEqual({ kind: 'due', dueDate: '2027-01-07' })
    expect(filingStatus({ dueNow: 1515, filedTotal: null, dueDate: '2027-01-07', today: '2027-01-07' })).toEqual({ kind: 'due', dueDate: '2027-01-07' })
    expect(filingStatus({ dueNow: 1515, filedTotal: null, dueDate: '2026-12-07', today: '2026-12-08' })).toEqual({ kind: 'overdue', dueDate: '2026-12-07' })
  })
})

describe('typed PAYE lines (29 Dec 2026)', () => {
  const s = (paye: number, extra: { label: string; amount: number }[], status = 'approved') => slip({ paye_amount: paye, status, payslip_lines: { extraDeductions: extra } })
  const dec = s(183.75, [{ label: 'PAYE - Nov 2026', amount: 183.75 }, { label: 'MIEBC', amount: 1149.76 }])
  it('a PAYE-looking line is not counted until its code is confirmed', () => {
    expect(typedPayeLines(dec, null)).toEqual([{ label: 'PAYE - Nov 2026', amount: 183.75, confirmed: false }])
    expect(emp201Totals([dec], null).paye).toBe(183.75)
    expect(emp201Totals([dec], { deductions: {} }).paye).toBe(183.75)
  })
  it('a line confirmed as 4102 is PAYE on the EMP201', () => {
    const codes = { deductions: { 'paye nov 2026': '4102', miebc: 'none' } }
    expect(slipPaye(dec, codes)).toBe(367.5)
    expect(emp201Totals([dec, s(1263.75, [{ label: 'MIEBC', amount: 1149.76 }])], codes).paye).toBe(1631.25)
    expect(emp201Totals([s(10, [{ label: 'PAYE - Nov 2026', amount: 5 }], 'rejected')], codes).paye).toBe(0)
  })
  it('a line HR coded as something else is never PAYE', () => {
    expect(typedPayeLines(dec, { deductions: { 'paye nov 2026': 'none' } })).toEqual([])
  })
  it('payslips without typed lines are unchanged', () => {
    expect(emp201Totals([slip({ paye_amount: 100 })]).paye).toBe(100)
    expect(typedPayeLines(slip({ payslip_lines: null }), null)).toEqual([])
  })
})
