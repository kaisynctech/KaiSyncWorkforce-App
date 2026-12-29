import { describe, expect, it } from 'vitest'
import { buildCertificate, medicalCredit, sarsAmounts, type CertPerson } from './irp5-certificate'

const person: CertPerson = { id: 'p1', name: 'Andile Sipho Thabo', surname: 'Cele', id_number: '8001015009087', tax_number: '0001339050', employee_number: 'IV-0021',
  res_street_number: '12', res_street: 'Main Road', res_suburb: 'Claremont', res_city: 'Cape Town', res_postal_code: '7708', bank_account: '1234 567', bank_branch_code: '250655', account_type: 'Savings', medical_aid_dependants: 1 }
const base = { taxYear: 2027, today: '2027-03-05', payeReference: '7230767891', from: '2026-03-01', to: '2027-02-28', slips: [] }

describe('sarsAmounts', () => {
  it('drops cents except on tax codes, leaves out zeros and old totals, adds 3696 / 3699 / 4497 / 4149', () => {
    expect(sarsAmounts({ '3601': 293382.65, '3607': 656.25, '3714': 1190.9, '4005': 2466.5, '4003': 0.4, '4102': 12831.79, '4141': 708.48, '4142': 0, '3699': 1, '4497': 5 })).toEqual({
      '3601': 293382, '3607': 656, '3714': 1190, '4005': 2466, '4102': 12831.79, '4141': 708.48,
      '3696': 1190, '3699': 294038, '4497': 2466, '4149': 13540.27,
    })
  })
})

describe('medicalCredit', () => {
  it('counts the full monthly credit in months with PAYE; lists months with medical aid but no PAYE', () => {
    const r = medicalCredit([
      { period_start: '2026-10-01', period_end: '2026-10-31', paye: 1200, medicalAid: 1500 },
      { period_start: '2026-11-01', period_end: '2026-11-30', paye: 0, medicalAid: 1500 },
      { period_start: '2026-12-01', period_end: '2026-12-31', paye: 900, medicalAid: 0 },
    ], 1, null)
    expect(r.credit).toBe(752) // 376 main + 376 first dependant (2027 figures), October only
    expect(r.unknown).toEqual(['2026-11'])
    expect(medicalCredit([{ period_start: '2026-10-01', period_end: '2026-10-31', paye: 1200, medicalAid: 1500 }], 0, 25).credit).toBe(0)
  })
})

describe('buildCertificate', () => {
  it('IRP5 with PAYE: person details, periods, medical credit, no problems', () => {
    const c = buildCertificate({ ...base, person, codes: { '3601': 294038.9, '4005': 1500, '4102': 12831.79, '4141': 708.48 },
      slips: [{ period_start: '2026-12-01', period_end: '2026-12-31', paye: 9000, medicalAid: 1500 }] })
    expect(c.problems).toEqual([])
    expect(c).toMatchObject({ cert_type: 'IRP5', reason_code: null, keep_number: null })
    expect(c.codes).toMatchObject({ '3601': 294038, '4005': 1500, '4116': 752, '4102': 12831.79, '3699': 294038, '4497': 1500, '4149': 13540.27 })
    expect(c.person).toMatchObject({ nature: 'A', surname: 'Cele', first_names: 'Andile Sipho', initials: 'AST', id_number: '8001015009087', date_of_birth: '1980-01-01', periods_worked: 12,
      bank: { type: '2', account: '1234567', branch: '250655', relationship: '1' } })
  })
  it('IT3(a) without PAYE: reason 02, or 08 with a medical credit; tax number optional for 02', () => {
    const c = buildCertificate({ ...base, person: { ...person, tax_number: '' }, codes: { '3601': 50000 }, from: '2026-05-15', to: '2027-02-28' })
    expect(c).toMatchObject({ cert_type: 'IT3(a)', reason_code: 2 })
    expect(c.problems).toEqual([])
    expect(c.person).toMatchObject({ periods_worked: 10 })
    const m = buildCertificate({ ...base, person: { ...person, tax_number: '' }, codes: { '3601': 90000, '4116': 3000 } })
    expect(m).toMatchObject({ cert_type: 'IT3(a)', reason_code: 8 })
    expect(m.problems).toContain('Income tax number is required for this IT3(a) reason')
  })
  it('flags what SARS rejects', () => {
    const c = buildCertificate({ ...base, payeReference: '', person: { ...person, tax_number: '', id_number: 'FN12', id_type: 'passport', date_of_birth: null },
      codes: { '3701': 3000, '4582': 300, '3703': 100, '4102': 50 } })
    expect(c.problems).toEqual(expect.arrayContaining([
      'Income tax number is required (PAYE was deducted)', 'Passport number must be at least 6 characters', 'Passport country missing', 'Date of birth is missing',
      'Taxed part of the travel allowance (4582: R300) must be 20% to 80% of R3000', '3703 (non-taxable travel) may not be on the same certificate as 3701, 3702 or 3722',
      'Company PAYE reference missing (Payroll settings)',
    ]))
  })
  it('keeps an old payroll final certificate number (period 02) but not an interim one (08)', () => {
    expect(buildCertificate({ ...base, person, codes: { '3601': 1, '4102': 1 }, interimCertificate: '723076789120270200000000000777' }).keep_number).toBe('723076789120270200000000000777')
    expect(buildCertificate({ ...base, person, codes: { '3601': 1, '4102': 1 }, interimCertificate: '723076789120270800000000000777' }).keep_number).toBeNull()
    const other = buildCertificate({ ...base, person, codes: { '3601': 1, '4102': 1 }, interimCertificate: '799999999920270200000000000777' })
    expect(other.keep_number).toBeNull(); expect(other.notes[0]).toMatch(/does not start with this PAYE reference/)
  })
})
