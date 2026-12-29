import { describe, expect, it } from 'vitest'
import { looksLikeEasyFile, parseEasyFile } from './easyfile-import'
import { certificatesPayload, matchRow, mergeWithSaved, totalsPerPerson, type KaisyncPerson, type MatchedBy } from './opening-import'

const CERT_A = '7123456789202608000000000001AB'
const CERT_B = '7123456789202608000000000002AB'
const employer = '2010,"Ironvale Construction (Pty) Ltd",2015,"LIVE",2020,7123456789,2022,"L123456789",2024,"U123456789",2025,"Thandi",2036,"Nkosi",2026,"0215550100",2027,"hr@example.co.za",2028,"Old Payroll",2029,"OldPay v9",2030,2027,2031,202608,2082,"41000",2064,"Main Road",2080,"7708",2081,"ZA",9999'
const certA = `3010,"${CERT_A}",3015,"IRP5",3020,"A",3025,2027,3030,"Cele",3040,"Andile",3050,"A",3060,8001015009087,3080,19800101,3100,0123456789,3160,"IV-0021",3170,20260301,3180,20260831,3200,12.0000,3210,6.0000,3601,135900,3607,1968,3713,1500,3696,0,3697,139368,3698,0,3699,139368,4001,8154,4005,5550,4497,13704,4102,28871.54,4141,2125.44,4149,30996.98,3240,0,9999`
const certB = `3010,"${CERT_B}",3015,"IT3(a)",3020,"A",3025,2027,3030,"Visagie",3040,"Pieter Jan",3060,9002025009081,3160,"OLD-77",3170,20260515,3180,20260731,3601,9000,4141,180.00,4150,02,4102,0.00,9999`
const trailer = '6010,3,6020,123,6030,1.00,9999'
const file = [employer, certA, certB, trailer].join('\r\n')

describe('looksLikeEasyFile', () => {
  it('spots the SARS layout and nothing else', () => {
    expect(looksLikeEasyFile(file)).toBe(true)
    expect(looksLikeEasyFile('\uFEFF2010,"X",9999')).toBe(true)
    expect(looksLikeEasyFile('Emp Code,Employee,Salary')).toBe(false)
  })
})

describe('parseEasyFile', () => {
  const f = parseEasyFile(file, 2027)
  it('reads the employer record', () => {
    expect(f.problems).toEqual([])
    expect(f).toMatchObject({ employer: 'Ironvale Construction (Pty) Ltd', payeReference: '7123456789', transactionYear: 2027, period: '2026-08', test: false, software: 'OldPay v9' })
  })
  it('reads each certificate with amounts, leaves out totals and reason codes', () => {
    expect(f.rows).toHaveLength(2)
    const a = f.rows[0]
    expect(a).toMatchObject({ rowNumber: 2, sourceName: 'Andile Cele', idNumber: '8001015009087', taxNumber: '0123456789', employeeNumber: 'IV-0021', certificate: CERT_A, periodFrom: '2026-03-01', periodTo: '2026-08-31' })
    expect(a.amounts).toEqual({ '3601': 135900, '3607': 1968, '3713': 1500, '4001': 8154, '4005': 5550, '4102': 28871.54, '4141': 2125.44 })
    expect(a.periodMonths).toEqual(['2026-03', '2026-04', '2026-05', '2026-06', '2026-07', '2026-08'])
    expect(f.rows[1].amounts).toEqual({ '3601': 9000, '4141': 180 })
    expect(f.rows[1].problems).toEqual([])
  })
  it('keeps the exact start and end dates for the payload', () => {
    const people: KaisyncPerson[] = [{ id: 'p1', name: 'Andile', surname: 'Cele', id_number: '8001015009087' }, { id: 'p2', name: 'Pieter', surname: 'Visagie', id_number: '9002025009081' }]
    const picks = new Map<number, { person: KaisyncPerson; by: MatchedBy } | null>(f.rows.map(r => [r.rowNumber, matchRow(r, people)]))
    expect(picks.get(2)?.by).toBe('id_number')
    expect(picks.get(3)?.by).toBe('id_number')
    // Never guesses: "Pieter Jan Visagie" is not matched to "Pieter Visagie" on name alone.
    expect(matchRow({ ...f.rows[1], idNumber: '' }, people)).toBeNull()
    const pay = certificatesPayload(totalsPerPerson(f.rows, picks), { from: '2026-03', to: '2026-03' })
    expect(pay.find(p => p.employee_id === 'p2')).toMatchObject({ period_from: '2026-05-15', period_to: '2026-07-31', codes: { '3601': '9000.00', '4141': '180.00' } })
    expect(pay.find(p => p.employee_id === 'p1')).toMatchObject({ period_from: '2026-03-01', period_to: '2026-08-31', interim_certificate: CERT_A })
  })
  it('refuses a file for another tax year', () => {
    expect(parseEasyFile(file, 2026).problems.join(' ')).toMatch(/tax year 2027, not 2026/)
  })
  it('refuses a cut-off file (record count or missing end)', () => {
    expect(parseEasyFile([employer, certA, trailer].join('\n'), 2027).problems.join(' ')).toMatch(/says it has 3 records but 2/)
    expect(parseEasyFile([employer, certA, certB].join('\n'), 2027).problems.join(' ')).toMatch(/closing record/)
    expect(parseEasyFile([employer, certA.replace(/,9999$/, '')].join('\n'), 2027).problems.join(' ')).toMatch(/no end \(9999\)/)
  })
  it('refuses ITREG files and bad values', () => {
    const itreg = parseEasyFile([employer, certB.replace('"IT3(a)"', '"ITREG"'), '6010,2,9999'].join('\n'), 2027)
    expect(itreg.problems.join(' ')).toMatch(/ITREG/)
    const bad = parseEasyFile([employer, certA.replace('3601,135900', '3601,135 900'), trailer.replace('6010,3', '6010,2')].join('\n'), 2027)
    expect(bad.rows[0].problems.join(' ')).toMatch(/3601: "135 900" is not an amount/)
  })
  it('notes TEST files and tax directives without stopping', () => {
    const t = parseEasyFile([employer.replace('"LIVE"', '"TEST"'), certA.replace(',3240,0', ',3230,"DIR123",3240,0'), '6010,2,9999'].join('\n'), 2027)
    expect(t.problems).toEqual([])
    expect(t.notes.join(' ')).toMatch(/TEST/)
    expect(t.rows[0].notes?.join(' ')).toMatch(/DIR123/)
  })
  it('accepts one record spread over several lines and curly quotes', () => {
    const wrapped = parseEasyFile([employer, `3010,“${CERT_A}”,3015,"IRP5",3025,2027,3030,"Cele",3040,"Andile",`, '3060,8001015009087,3170,20260301,3180,20260831,3601,100,9999', '6010,2,9999'].join('\n'), 2027)
    expect(wrapped.problems).toEqual([])
    expect(wrapped.rows[0]).toMatchObject({ certificate: CERT_A, amounts: { '3601': 100 } })
  })
})

describe('mergeWithSaved', () => {
  const saved = [{ employee_id: 'p1', period_from: '2026-03-01', period_to: '2026-08-31', interim_certificate: CERT_A, source_name: 'Andile Cele', matched_by: 'id_number' as MatchedBy, codes: { '3601': '135900.00', '4102': '28871.54' } }]
  it('adds later months to the saved months', () => {
    const r = mergeWithSaved(saved, [{ employee_id: 'p1', period_from: '2026-09-01', period_to: '2026-10-31', interim_certificate: null, source_name: 'CELE A', matched_by: 'employee_number', codes: { '3601': '45300.00', '4102': '9623.85', '3605': '1000.00' } },
      { employee_id: 'p3', period_from: '2026-09-01', period_to: '2026-10-31', interim_certificate: null, source_name: 'New Person', matched_by: 'name', codes: { '3601': '10.00' } }])
    expect(r.overlaps).toEqual([])
    expect(r.people).toHaveLength(2)
    expect(r.people[0]).toMatchObject({ period_from: '2026-03-01', period_to: '2026-10-31', interim_certificate: CERT_A, source_name: 'Andile Cele / CELE A', codes: { '3601': '181200.00', '4102': '38495.39', '3605': '1000.00' } })
  })
  it('refuses months that are in both', () => {
    const r = mergeWithSaved(saved, [{ employee_id: 'p1', period_from: '2026-08-01', period_to: '2026-09-30', interim_certificate: null, source_name: '', matched_by: 'name', codes: { '3601': '1.00' } }])
    expect(r.overlaps).toEqual(['p1'])
    expect(r.people[0].codes['3601']).toBe('135900.00')
  })
  it('refuses two different interim certificate numbers', () => {
    const r = mergeWithSaved(saved, [{ employee_id: 'p1', period_from: '2026-09-01', period_to: '2026-09-30', interim_certificate: CERT_B, source_name: '', matched_by: 'name', codes: {} }])
    expect(r.certificateClash).toEqual(['p1'])
  })
})
