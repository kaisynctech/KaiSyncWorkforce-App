import { describe, expect, it } from 'vitest'
import { codeForCustomLine, DEFAULT_SARS_CODES, lineKey, parseSarsCodes, parseSarsDetails, sarsDetailsIssues, standardLines, suggestCode } from './sars-codes'
import { SIC7_CODES, SIC7_NOT_ETI, sic7Description } from './sars-sic7'
import { payrollSettingsToPrefs, prefsToPayrollSettings } from './payroll-settings'

describe('SIC7 list (SARS BRS v25.3.0 Appendix C)', () => {
  it('has all 521 codes, 5 digits, no duplicates', () => {
    expect(SIC7_CODES).toHaveLength(521)
    expect(new Set(SIC7_CODES.map(([c]) => c)).size).toBe(521)
    expect(SIC7_CODES.every(([c, d]) => /^\d{5}$/.test(c) && d.length > 3)).toBe(true)
    expect(sic7Description('99013')).toBe('Not economically active people, beggars, people living from handouts and charity, etc.')
    expect(sic7Description('10101')).toBe('Slaughtering, dressing, and packing of livestock, including poultry and small game for meat')
    expect(SIC7_NOT_ETI).toContain('84300')
  })
})

describe('SARS codes for payslip lines', () => {
  it('suggests codes from real line names', () => {
    expect(suggestCode('deduction', 'PAYE - Nov 2026')).toBe('4102')
    expect(suggestCode('deduction', 'MIEBC')).toBe('none')
    expect(suggestCode('deduction', 'Staff loan')).toBe('none')
    expect(suggestCode('deduction', 'Provident fund')).toBe('4003')
    expect(suggestCode('deduction', 'Medical Aid top-up')).toBe('4005')
    expect(suggestCode('earning', 'Christmas bonus')).toBe('3605')
    expect(suggestCode('earning', 'Leave pay')).toBe('3605')
    expect(suggestCode('earning', 'Cellphone allowance')).toBe('3713')
    expect(suggestCode('earning', 'Fuel reimbursement')).toBe('none')
    expect(suggestCode('earning', 'Backpay October')).toBe('3601')
  })
  it('a company choice for a line name wins over the suggestion, whatever the spelling', () => {
    const codes = parseSarsCodes({ deductions: { 'PAYE - Nov 2026': '4102', miebc: 'none' }, earnings: { 'Site Bonus!': '3601' } })
    expect(lineKey('PAYE - Nov 2026')).toBe('paye nov 2026')
    expect(codeForCustomLine('deduction', 'paye nov 2026', codes)).toEqual({ code: '4102', confirmed: true })
    expect(codeForCustomLine('earning', 'site bonus', codes)).toEqual({ code: '3601', confirmed: true })
    expect(codeForCustomLine('earning', 'Night shift', codes)).toEqual({ code: '3601', confirmed: false })
  })
  it('ignores codes that are not allowed for that side', () => {
    const codes = parseSarsCodes({ pension: '3601', refund: '4102', deductions: { x: '3601' }, earnings: { y: '9999' } })
    expect(codes).toEqual(DEFAULT_SARS_CODES)
  })
  it('standard lines: fixed codes and the company choices', () => {
    const lines = standardLines({ ...DEFAULT_SARS_CODES, pension: '4003', refund: 'none' })
    const by = Object.fromEntries(lines.map(l => [l.key, l.code]))
    expect(by).toMatchObject({ regular: '3601', overtime: '3607', bonus: '3605', paye: '4102', uif: '4141', sdl: '4142', eti: '4118', emp_medical_aid: '4005', emp_pension: '4003', refund: 'none', emp_union: 'none', meibc: 'none' })
  })
})

describe('company SARS details', () => {
  const full = parseSarsDetails({ trading_name: 'Winters', sic7: '43210', contact_first_name: 'Anna', contact_surname: 'M', contact_phone: '012 345 6789', street: 'Main Rd', city: 'Pretoria', postal_code: '0181' })
  it('complete details have no issues', () => {
    expect(sarsDetailsIssues(full, 'Winters')).toEqual([])
  })
  it('lists what is missing in plain words', () => {
    expect(sarsDetailsIssues(parseSarsDetails({ sic7: '12345', postal_code: '0000' }), 'Co')).toEqual([
      'Industry (SIC7 code)', 'Contact first name', 'Contact surname', 'Contact phone number', 'Street / farm name', 'Suburb or city', 'Postal code (4 digits)',
    ])
  })
  it('survives a Payroll settings save (the save keeps only known keys)', () => {
    const settings = prefsToPayrollSettings('c1', { paye_reference: '7000000000', sars_details: full, sars_codes: { pension: '4006', deductions: { miebc: 'none' } } })
    const prefs = payrollSettingsToPrefs(settings) as Record<string, unknown>
    const again = prefsToPayrollSettings('c1', prefs)
    expect(again.sars_details).toEqual(full)
    expect(again.sars_codes.pension).toBe('4006')
    expect(again.sars_codes.deductions).toEqual({ miebc: 'none' })
    expect(again.paye_reference).toBe('7000000000')
  })
})
