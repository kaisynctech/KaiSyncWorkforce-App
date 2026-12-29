import { describe, expect, it } from 'vitest'
import { slipFigures } from './irp5-figures'
import { DEFAULT_SARS_CODES } from './sars-codes'
import { bankTypeCode, birthFromId, validSarsReference, validTaxNumber, yearChecks, type CheckPerson, type CheckSlip } from './sars-checks'

const codes = { ...DEFAULT_SARS_CODES, pension: '4003', deductions: { 'paye nov 2026': '4102', miebc: 'none' }, earnings: { 'christmas bonus': '3605' } }
const slip = (o: Partial<CheckSlip>): CheckSlip => ({ id: Math.random().toString(), employee_id: 'p1', status: 'approved', period_start: '2026-12-01', period_end: '2026-12-31', gross_pay: 0, paye_amount: 0, uif_employee: 0, uif_employer: 0, sdl_amount: 0, eti_amount: 0, ...o })

describe('slipFigures', () => {
  it('maps a new-style payslip: salary, overtime with Sunday pay, bonus, typed lines, PAYE catch-up, UIF both parts', () => {
    const f = slipFigures(slip({
      gross_pay: 47175.52, paye_amount: 9698.77, uif_employee: 177.12, uif_employer: 177.12,
      earnings_breakdown: [{ label: 'Regular Earnings', amount: 45300 }, { label: 'Overtime', amount: 875.52 }, { label: 'Christmas bonus', amount: 500 }, { label: 'Leave pay out', amount: 500 }],
      deductions_breakdown: [{ label: 'UIF', amount: 177.12 }, { label: 'PAYE', amount: 9698.77 }, { label: 'PAYE - Nov 2026', amount: 250 }, { label: 'MIEBC', amount: 1149.76 }, { label: 'Medical aid', amount: 1200 }, { label: 'Pension', amount: 900 }, { label: 'Union', amount: 50 }, { label: 'Unpaid Leave', amount: 1000 }],
      sunday_holiday: { total: 300 },
    }), codes)
    expect(f.problems).toEqual([])
    expect(f.codes).toEqual({ '3601': 45300 + 300 - 1000, '3607': 575.52, '3605': 1000, '4102': 9948.77, '4141': 354.24, '4005': 1200, '4003': 900 })
    expect(f.unconfirmed).toEqual([{ side: 'earning', label: 'Leave pay out', amount: 500, suggested: '3605' }])
  })
  it('uses pay item codes: travel allowance with its PAYE portion (4582), claims, commission, subsistence', () => {
    const f = slipFigures(slip({
      gross_pay: 17190,
      earnings_breakdown: [{ label: 'Regular Earnings', amount: 11000 }, { label: 'Travel allowance', amount: 3000 }, { label: 'TEST trip to Durban', amount: 1190 }, { label: 'Claim: travel 80 km', amount: 440 }, { label: 'Claim: parking', amount: 60 }, { label: 'TEST December sales target', amount: 1500 }],
      pay_items: { allowances: [{ label: 'Travel allowance', amount: 3000, irp5: '3701', kind: 'travel_allowance', taxable: 2400 }, { label: 'TEST trip to Durban', amount: 1190, irp5: '3714', kind: 'subsistence', taxable: 0 }],
        claims: [{ label: 'Claim: travel 80 km', amount: 440, irp5: '3702', taxable: 44 }, { label: 'Claim: parking', amount: 60, irp5: null, taxable: 0 }], commission: [{ label: 'TEST December sales target', amount: 1500, irp5: '3606', taxable: 1500 }] },
    }), codes)
    expect(f.codes).toEqual({ '3601': 11000, '3701': 3000, '4582': 2400, '3714': 1190, '3702': 440, '3606': 1500 })
    expect(f.notOnIrp5).toBe(60)
    expect(f.unconfirmed).toEqual([])
  })
  it('old payslips: base salary less absence; no lines = gross as salary; lines that do not add up are flagged', () => {
    expect(slipFigures(slip({ gross_pay: 36900, earnings_breakdown: [{ label: 'Base salary', amount: 36900 }], deductions_breakdown: [{ label: 'Absent (2 day(s))', amount: 2838.46 }] }), codes).codes['3601']).toBe(34061.54)
    const none = slipFigures(slip({ gross_pay: 1000, earnings_breakdown: null }), codes)
    expect(none).toMatchObject({ noLines: true, codes: { '3601': 1000 } })
    expect(slipFigures(slip({ gross_pay: 1000, earnings_breakdown: [{ label: 'Base salary', amount: 900 }] }), codes).problems[0]).toMatch(/add up to R900.00 but gross pay is R1000.00/)
  })
  it('an unconfirmed PAYE-looking deduction is not counted (same as the EMP201)', () => {
    const f = slipFigures(slip({ paye_amount: 100, earnings_breakdown: [], deductions_breakdown: [{ label: 'PAYE arrears Oct', amount: 50 }] }), codes)
    expect(f.codes['4102']).toBe(100)
    expect(f.unconfirmed[0]).toMatchObject({ side: 'deduction', label: 'PAYE arrears Oct', suggested: '4102' })
  })
})

describe('person checks helpers', () => {
  it('tax number check digit', () => {
    expect(validTaxNumber('0001339050')).toBe(true)
    expect(validTaxNumber('0001339051')).toBe(false)
    expect(validTaxNumber('4001339050')).toBe(false)
    expect(validTaxNumber('0667056642')).toBe(true) // SARS BRS Appendix B example 2
    expect(validSarsReference('7230767891')).toBe(true) // BRS Appendix B 8.2 example
    expect(validSarsReference('U230767891')).toBe(true)
    expect(validSarsReference('L230767891')).toBe(true)
    expect(validSarsReference('7123456789')).toBe(false)
    expect(validSarsReference('0001339050')).toBe(true)
  })
  it('date of birth from ID, bank account type', () => {
    expect(birthFromId('8001015009087', '2026-12-29')).toBe('1980-01-01')
    expect(birthFromId('0501015009084', '2026-12-29')).toBe('2005-01-01')
    expect(bankTypeCode('Cheque')).toBe('1'); expect(bankTypeCode('savings')).toBe('2'); expect(bankTypeCode(null)).toBeNull()
  })
})

describe('yearChecks', () => {
  const person: CheckPerson = { id: 'p1', name: 'Baleseng', surname: 'Matonya', employee_number: 'W-1', id_number: '8001015009087', tax_number: '', address: '1 Main Rd', bank_account: '123456', bank_branch_code: '250655', account_type: 'Savings', employment_date: '2020-01-01' }
  const base = { taxYear: 2027, today: '2027-01-10', people: [person], codes, filings: [], refs: { paye: '7123456789', uif: 'U123456789', sdl: '', sdlRegistered: false }, detailsIssues: [] }
  const dec = slip({ gross_pay: 9554.27, paye_amount: 183.75, uif_employee: 90, uif_employer: 90, earnings_breakdown: [{ label: 'Regular Earnings', amount: 9000 }, { label: 'Overtime', amount: 554.27 }], deductions_breakdown: [{ label: 'PAYE - Nov 2026', amount: 183.75 }], payslip_lines: { extraDeductions: [{ label: 'PAYE - Nov 2026', amount: 183.75 }] } })
  it('flags missing imports, unfiled months, missing tax number with PAYE', () => {
    const r = yearChecks({ ...base, slips: [dec], opening: { people: [], amounts: [], emp201: [] } })
    expect(r.company.map(i => i.title).join(' | ')).toMatch(/No pay imported for March 2026 – November 2026/)
    const decRow = r.months.find(m => m.month === '2026-12-01')!
    expect(decRow).toMatchObject({ source: 'kaisync', level: 'bad', certificates: { paye: 367.5, uif: 180, sdl: 0, eti: 0 } })
    expect(decRow.status).toMatch(/Not recorded as filed/)
    expect(r.months.find(m => m.month === '2026-03-01')!.status).toMatch(/not entered/)
    expect(r.people[0].problems.map(p => p.text)).toContain('No income tax number (required: PAYE was deducted)')
    expect(r.people[0].codes).toMatchObject({ '3601': 9000, '3607': 554.27, '4102': 367.5, '4141': 180 })
  })
  it('reconciles certificates with EMP201s when every month is declared', () => {
    const opening = {
      people: [{ employee_id: 'p1', period_from: '2026-03-01', period_to: '2026-11-30', interim_certificate: null }],
      amounts: [{ employee_id: 'p1', code: '3601', amount: 81000 }, { employee_id: 'p1', code: '4102', amount: 1470 }, { employee_id: 'p1', code: '4141', amount: 1620 }],
      emp201: ['03', '04', '05', '06', '07', '08', '09', '10', '11'].map(m => ({ month: `2026-${m}-01`, paye: m === '11' ? 0 : 183.75, sdl: 0, uif: 180, eti: 0, paid_amount: m === '11' ? 180 : 363.75 })),
    }
    const filings = [{ period_start: '2026-12-01', paye: 367.5, sdl: 0, uif: 180, eti: 0, total_due: 547.5, amount_paid: 547.5 }]
    const r = yearChecks({ ...base, slips: [dec], opening, filings })
    expect(r.reconComplete).toBe(true)
    expect(r.recon.find(x => x.code === '4102')).toMatchObject({ certificates: 1837.5, declared: 1837.5, diff: 0 })
    expect(r.recon.find(x => x.code === '4141')).toMatchObject({ certificates: 1800, declared: 1800, diff: 0 })
    expect(r.company.some(i => /do not match/.test(i.title))).toBe(false)
    expect(r.people[0].problems.map(p => p.text)).toContain('No interim certificate number from the old payroll (needed if it filed the interim EMP501)')
    const off = yearChecks({ ...base, slips: [dec], opening: { ...opening, emp201: opening.emp201.map(e => e.month === '2026-03-01' ? { ...e, paye: 0 } : e) }, filings })
    expect(off.company.find(i => /do not match/.test(i.title))?.items?.[0]).toMatch(/PAYE: certificates R1837.50, EMP201s R1653.75, difference R183.75/)
  })
  it('contractors without PAYE are left out; people with bad IDs are flagged', () => {
    const r = yearChecks({ ...base, people: [{ ...person, worker_type: 'contractor' }, { ...person, id: 'p2', id_number: '8001015009088' }], slips: [slip({ gross_pay: 100, earnings_breakdown: [{ label: 'Base salary', amount: 100 }] }), slip({ employee_id: 'p2', gross_pay: 100, earnings_breakdown: [{ label: 'Base salary', amount: 100 }] })], opening: { people: [], amounts: [], emp201: [] } })
    expect(r.people.map(p => p.id)).toEqual(['p2'])
    expect(r.people[0].problems.map(p => p.text).join(' ')).toMatch(/not a valid SA ID number/)
  })
  it('people with no pay and no tax get no certificate', () => {
    const r = yearChecks({ ...base, slips: [slip({ gross_pay: 0, earnings_breakdown: [{ label: 'Base salary', amount: 0 }] })], opening: { people: [], amounts: [], emp201: [] } })
    expect(r.people).toEqual([])
  })
})
