import { describe, expect, it } from 'vitest'
import { buildEasyFile, sarsEmail, sarsPhone, sarsText, type FileCert, type FileEmployer, type FileEtiSlip } from './easyfile-export'
import { parseEasyFile } from './easyfile-import'
import { EMPTY_SARS_DETAILS } from './sars-codes'

const employer: FileEmployer = {
  trading_name: 'Ironvale Construction', paye_reference: '7230767891', sdl_reference: '', uif_reference: 'U230767891', sdlRegistered: false,
  details: { ...EMPTY_SARS_DETAILS, sic7: '41000', contact_first_name: 'Thandi', contact_surname: 'Nkosi', contact_phone: '012 345 6789', street: 'Test Street', suburb: 'Rosslyn', city: 'Pretoria', postal_code: '0200' },
}
const andile: FileCert = {
  employee_id: 'e1', certificate_number: '723076789120270200000000000002', cert_type: 'IRP5', reason_code: null, tax_year: 2027,
  period_from: '2026-03-01', period_to: '2026-11-30',
  codes: { '3601': 293382, '3607': 656, '3699': 294038, '4102': 12831.79, '4141': 708.48, '4149': 13540.27 },
  person: {
    nature: 'A', surname: 'Cele', first_names: 'Andile', initials: 'A', id_type: 'passport', id_number: null, passport_number: 'FN123456', passport_country: 'ZWE',
    date_of_birth: '1990-05-14', tax_number: '0001339050', employee_number: 'IV-0021', email: 'andile.cele@ironvale.test', pay_periods: 12, periods_worked: 9,
    address: { unit: '', complex: '', street_number: '12', street: 'Main Road', suburb: 'Claremont', city: 'Cape Town', postal_code: '7708', country: 'ZA' },
    bank: { type: '1', account: '0004741755', branch: '051001', bank_name: 'Nedbank', holder: 'Andile Cele', relationship: '1' },
  },
}
const base = { taxYear: 2027, today: '2026-12-29', mode: 'TEST' as const, employer, certificates: [andile], contacts: { e1: { phone: '+27 82 555 1234' } }, missing: [] }
const recs = (text: string) => text.split('\r\n')

describe('sarsPhone / sarsEmail / sarsText', () => {
  it('phones: digits only, national 0 + 9 digits, +27 becomes 0, other countries 00', () => {
    expect(sarsPhone('012 345 6789')).toBe('0123456789')
    expect(sarsPhone('+27 82 555 1234')).toBe('0825551234')
    expect(sarsPhone('27825551234')).toBe('0825551234')
    expect(sarsPhone('+263 77 123 4567')).toBe('00263771234567')
    expect(sarsPhone('082 555 12')).toBeNull()
    expect(sarsPhone('')).toBeNull()
  })
  it('e-mail rules (one @, a dot in the domain, no brackets or %, no double special characters)', () => {
    expect(sarsEmail('andile.cele@ironvale.test')).toBe('andile.cele@ironvale.test')
    expect(sarsEmail('a..b@x.co')).toBeNull()
    expect(sarsEmail('a@.x.co')).toBeNull()
    expect(sarsEmail('a(b)@x.co')).toBeNull()
    expect(sarsEmail('ab@xco')).toBeNull()
  })
  it('text: no commas, pipes, quotes or accents; trimmed and cut to length', () => {
    expect(sarsText(' Zoë, "Mo" | Ndlovu ', 40)).toBe('Zoe Mo Ndlovu')
    expect(sarsText('abcdef', 3)).toBe('abc')
  })
})

describe('buildEasyFile', () => {
  it('builds employer, certificate and trailer records that KaiSync\'s own e@syFile reader reads back the same', () => {
    const r = buildEasyFile(base)
    expect(r.problems).toEqual([])
    const [emp, cert, trailer] = recs(r.text!)
    expect(emp).toBe('2010,"Ironvale Construction",2015,"TEST",2020,7230767891,2024,"U230767891",2025,"Thandi",2036,"Nkosi",2026,"0123456789",2028,"KaiSync",2029,"KaiSync Workforce",2030,2027,2031,202702,2082,"41000",2037,"N",2064,"Test Street",2065,"Rosslyn",2066,"Pretoria",2080,"0200",2081,"ZA",9999')
    expect(cert).toBe([
      '3010,"723076789120270200000000000002",3015,"IRP5",3020,"A",3025,2027,3026,"N",3030,"Cele",3040,"Andile",3050,"A"',
      '3070,"FN123456",3075,"ZWE",3080,19900514,3100,0001339050,3263,"41000",3125,"andile.cele@ironvale.test",3136,"0123456789",3138,"0825551234"',
      '3147,"Test Street",3148,"Rosslyn",3149,"Pretoria",3150,"0200",3151,"ZA",3160,"IV-0021",3170,20260301,3180,20261130,3195,"N",3200,12.0000,3210,9.0000,3220,"N"',
      '3213,"12",3214,"Main Road",3215,"Claremont",3216,"Cape Town",3217,"7708",3285,"ZA",3279,"N",3288,1',
      '3240,1,3241,"0004741755",3242,051001,3243,"Nedbank",3245,"Andile Cele",3246,1',
      '3601,293382,3607,656,3699,294038,4102,12831.79,4141,708.48,4149,13540.27,9999',
    ].join(','))
    expect(trailer).toBe('6010,2,6030,615156.54,9999')
    const back = parseEasyFile(r.text!, 2027)
    expect(back.problems).toEqual([])
    expect(back.test).toBe(true)
    expect(back.rows).toHaveLength(1)
    expect(back.rows[0]).toMatchObject({ certificate: '723076789120270200000000000002', taxNumber: '0001339050', employeeNumber: 'IV-0021', periodFrom: '2026-03-01', periodTo: '2026-11-30' })
    expect(back.rows[0].amounts).toEqual({ '3601': 293382, '3607': 656, '4102': 12831.79, '4141': 708.48 })
  })

  it('UIF and SDL references: 4141 / 4142 always written (0.00 when nothing), 4149 is their total with PAYE', () => {
    const r = buildEasyFile({ ...base, employer: { ...employer, sdl_reference: 'L230767891', sdlRegistered: true } })
    expect(r.problems).toEqual([])
    const [emp, cert] = recs(r.text!)
    expect(emp).toContain('2020,7230767891,2022,"L230767891",2024,"U230767891",2025')
    expect(cert).toContain('4102,12831.79,4141,708.48,4142,0.00,4149,13540.27,9999')
  })

  it('UIF on certificates without a UIF reference stops the file', () => {
    const r = buildEasyFile({ ...base, employer: { ...employer, uif_reference: '' } })
    expect(r.text).toBeNull()
    expect(r.problems.map(p => p.text)).toEqual(['Certificates have UIF (4141) but the UIF reference is missing (Payroll settings)'])
  })

  it('IT3(a): reason code, no 3195 / 3220, no PAYE; SDL 0.00 and 4149 0.00', () => {
    const it3a: FileCert = { ...andile, certificate_number: '723076789120270200000000000003', cert_type: 'IT3(a)', reason_code: 2, codes: { '3601': 40000, '3699': 40000, '4141': 400 }, employee_id: 'e2', person: { ...andile.person, employee_number: 'IV-0022' } }
    const r = buildEasyFile({ ...base, certificates: [it3a], employer: { ...employer, sdl_reference: 'L230767891', sdlRegistered: true } })
    expect(r.problems).toEqual([])
    const cert = recs(r.text!)[1]
    expect(cert).toContain('3015,"IT3(a)"')
    expect(cert).not.toContain('3195')
    expect(cert).not.toContain('3220')
    expect(cert).toContain('3601,40000,3699,40000,4141,400.00,4142,0.00,4149,400.00,4150,02,9999')
  })

  it('medical aid: 4116 written; people 65+ also get 4120 0.00', () => {
    const old = { ...andile, codes: { ...andile.codes, '4005': 24000, '4116': 4512 }, person: { ...andile.person, date_of_birth: '1961-02-01' } }
    const cert = recs(buildEasyFile({ ...base, certificates: [old] }).text!)[1]
    expect(cert).toContain('4005,24000,4497,24000,4102,12831.79,4116,4512.00,4120,0.00,4141,708.48,4149,13540.27')
    const young = { ...andile, codes: { ...andile.codes, '4005': 24000 } }
    const c2 = recs(buildEasyFile({ ...base, certificates: [young] }).text!)[1]
    expect(c2).toContain('4116,0.00')
    expect(c2).not.toContain('4120')
  })

  it('SA ID: written as 3060, must match the date of birth', () => {
    const sa = { ...andile, person: { ...andile.person, id_type: 'sa_id', id_number: '8001015009087', passport_number: null, passport_country: null, date_of_birth: '1980-01-01' } }
    expect(recs(buildEasyFile({ ...base, certificates: [sa] }).text!)[1]).toContain('3060,8001015009087,3080,19800101')
    const wrong = { ...sa, person: { ...sa.person, date_of_birth: '1980-01-02' } }
    expect(buildEasyFile({ ...base, certificates: [wrong] }).problems.map(p => p.text)).toContain('ID number and date of birth do not match')
  })

  it('no ETI indicator when the industry may not claim ETI (Appendix D)', () => {
    const r = buildEasyFile({ ...base, employer: { ...employer, details: { ...employer.details, sic7: '84111' } } })
    expect(recs(r.text!)[1]).not.toContain('3026')
  })

  it('stops the file and says why', () => {
    const texts = (o: Parameters<typeof buildEasyFile>[0]) => buildEasyFile(o).problems.map(p => `${p.who}: ${p.text}`)
    expect(texts({ ...base, employer: { ...employer, details: { ...employer.details, contact_phone: '12345' } } })[0]).toMatch(/contact phone/)
    expect(texts({ ...base, certificates: [{ ...andile, codes: { ...andile.codes, '4118': 1500 } }] })[0]).toMatch(/ETI/)
    expect(texts({ ...base, mode: 'LIVE' })[0]).toMatch(/LIVE file is for after/)
    expect(texts({ ...base, today: '2027-03-10', mode: 'LIVE', missing: ['Sipho Dube'] })).toEqual(['Company: No issued certificate yet for Sipho Dube'])
    expect(buildEasyFile({ ...base, missing: ['Sipho Dube'] }).notes.map(n => n.text)).toContain('No issued certificate yet for Sipho Dube')
    expect(buildEasyFile({ ...base, missing: 'ABCDEFGHIJ'.split('') }).notes.map(n => n.text)).toContain('No issued certificate yet for 10 people: A, B, C, D, E, F, G, H and 2 more')
    const twin = { ...andile, employee_id: 'e9', certificate_number: '723076789120270200000000000009' }
    expect(texts({ ...base, certificates: [andile, twin] })).toContain('Andile Cele: Employee number IV-0021 is used by another person in this file')
    const noStreet = { ...andile, person: { ...andile.person, address: { ...(andile.person.address as object), street: '' } } }
    expect(texts({ ...base, certificates: [noStreet] })).toContain('Andile Cele: Home address: street is missing')
    expect(texts({ ...base, certificates: [{ ...andile, certificate_number: '723076789920270200000000000002' }] })[0]).toMatch(/does not start with the PAYE reference/)
    expect(texts({ ...base, employer: { ...employer, uif_reference: 'U123456789' } })[0]).toMatch(/UIF reference/)
    expect(buildEasyFile({ ...base, employer: { ...employer, details: { ...employer.details, contact_phone: '12345' } } }).text).toBeNull()
  })
})

describe('buildEasyFile: lump sums with a directive (31 Dec 2026)', () => {
  const sev: FileCert = {
    ...andile, codes: { '3601': 20000, '3901': 80000, '3699': 100000, '4102': 3000, '4115': 15000, '4141': 354.24, '4149': 18354.24 },
    person: { ...andile.person, directives: [{ number: 'ABC123', issued: '2026-12-15', code: '3901', amount: 80000.75 }] },
  }
  it('writes 3230, 3231, 3232, 3233 for each directive; 4115 with the severance; 6030 counts 3233', () => {
    const r = buildEasyFile({ ...base, certificates: [sev] })
    expect(r.problems).toEqual([])
    const [, cert, trailer] = recs(r.text!)
    expect(cert).toContain('3230,"ABC123",3231,20261215,3232,3901,3233,80000')
    expect(cert).toContain('3601,20000,3901,80000,3699,100000,4102,3000.00,4115,15000.00,4141,354.24,4149,18354.24,9999')
    expect(trailer).toBe(`6010,2,6030,${(20000 + 80000 + 100000 + 3000 + 15000 + 354.24 + 18354.24 + 80000).toFixed(2)},9999`)
  })
  it('stops the file when a lump sum has no directive, or 4115 has no severance', () => {
    const r = buildEasyFile({ ...base, certificates: [{ ...sev, person: andile.person }] })
    expect(r.text).toBeNull()
    expect(r.problems.map(p => p.text)).toContain('Code 3901 needs its SARS tax directive (3230)')
    const r2 = buildEasyFile({ ...base, certificates: [{ ...andile, codes: { ...andile.codes, '4115': 10 } }] })
    expect(r2.problems.map(p => p.text)).toContain('Tax on a severance benefit (4115) without the severance benefit (3901)')
  })
})

describe('buildEasyFile: ETI month records (31 Dec 2026)', () => {
  const slip = (end: string, o: Partial<FileEtiSlip> = {}): FileEtiSlip => ({
    employee_id: 'e1', status: 'approved', period_end: end, eti_amount: 1500, eti_month: 5,
    eti_remuneration: 5000, eti_hours: 160, eti_wage_rate: 28.85, eti_min_wage: 28.79, ...o,
  })
  const young: FileCert = { ...andile, codes: { ...andile.codes, '4118': 3407.81 } }
  const slips = [
    slip('2026-10-31'),
    slip('2026-11-30', { eti_amount: 1907.81, eti_month: 13 }), // second year, too much for one month: caught below
  ]
  it('3026 Y and twelve month groups March to February; zeros for months without ETI; 6030 adds 7002, 7003, 7004, 7008', () => {
    const ok = [slip('2026-10-31'), slip('2026-11-30', { eti_amount: 407.81, eti_month: 14, eti_remuneration: 3600, eti_hours: 100, eti_wage_rate: 36 })]
    const r = buildEasyFile({ ...base, certificates: [{ ...young, codes: { ...young.codes, '4118': 1907.81 } }], eti: { slips: ok, sez: false } })
    expect(r.problems).toEqual([])
    const [, cert, trailer] = recs(r.text!)
    expect(cert).toContain('3026,"Y",3030')
    expect(cert).toContain('4118,1907.81,4141')
    expect(cert.match(/7006,/g)).toHaveLength(12)
    expect(cert).toContain('4149,13540.27,7006,"03",7005,0,7007,0.0000,7002,0.00,7003,0.00,7008,0.00,7004,0.00,7006,"04"')
    expect(cert).toContain('7006,"10",7005,1,7007,160.0000,7002,5000.00,7003,28.79,7008,28.85,7004,1500.00')
    expect(cert).toContain('7006,"11",7005,2,7007,100.0000,7002,3600.00,7003,28.79,7008,36.00,7004,407.81,7006,"12"')
    expect(cert.endsWith('7006,"02",7005,0,7007,0.0000,7002,0.00,7003,0.00,7008,0.00,7004,0.00,9999')).toBe(true)
    const before = 293382 + 656 + 294038 + 12831.79 + 1907.81 + 708.48 + 13540.27
    expect(trailer).toBe(`6010,2,6030,${(before + 5000 + 28.79 + 28.85 + 1500 + 3600 + 28.79 + 36 + 407.81).toFixed(2)},9999`)
    expect(parseEasyFile(r.text!, 2027).problems).toEqual([])
  })
  it('stops the file: monthly maximum, 4118 not the months\' total, rejected payslips not counted, zone businesses', () => {
    const t = (o: Partial<Parameters<typeof buildEasyFile>[0]>) => buildEasyFile({ ...base, certificates: [young], eti: { slips, sez: false }, ...o }).problems.map(p => p.text)
    expect(t({})).toContain('November 2026: ETI of R1907.81 is more than SARS allows for the month')
    expect(t({ eti: { slips: [slip('2026-10-31')], sez: false } })).toContain('ETI on the certificate (4118, R3407.81) is not the total of the months (R1500.00). Re-issue the certificate.')
    expect(t({ eti: { slips: [slip('2026-10-31', { status: 'rejected' })], sez: false } })).toContain('ETI on the certificate (4118, R3407.81) is not the total of the months (R0.00). Re-issue the certificate.')
    expect(t({ eti: { slips: [slip('2026-10-31', { eti_hours: null })], sez: false } })).toContain('October 2026: the payslip has ETI but not its ETI figures. Open the payslip and save it again.')
    expect(t({ eti: { slips, sez: true } })).toContain('Special Economic Zone ETI is not in the file yet (code 7009). Contact KaiSync before filing.')
  })
  it('ETI on an IT3(a) too (people below the tax threshold): only ITREG certificates may not have it', () => {
    const it3a: FileCert = { ...andile, period_to: '2026-11-29', cert_type: 'IT3(a)', reason_code: 2, codes: { '3601': 559, '3699': 559, '4118': 142.62, '4141': 5.6 } }
    const r = buildEasyFile({ ...base, certificates: [it3a], eti: { slips: [slip('2026-11-30', { eti_amount: 142.62, eti_remuneration: 559.84, eti_hours: 16, eti_wage_rate: 34.99, eti_min_wage: 30.23 })], sez: false } })
    expect(r.problems).toEqual([])
    const cert = recs(r.text!)[1]
    expect(cert).toContain('3026,"Y"')
    expect(cert).toContain('4118,142.62')
    expect(cert).toContain('7006,"11",7005,1,7007,16.0000,7002,559.84,7003,30.23,7008,34.99,7004,142.62')
  })
  it('no ETI anywhere: 3026 N and no month groups, as before', () => {
    const r = buildEasyFile({ ...base, eti: { slips: [slip('2026-10-31', { eti_amount: 0, eti_month: null })], sez: false } })
    expect(r.problems).toEqual([])
    expect(recs(r.text!)[1]).toContain('3026,"N"')
    expect(recs(r.text!)[1]).not.toContain('7006')
  })
})
