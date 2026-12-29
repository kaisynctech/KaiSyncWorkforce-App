import { describe, expect, it } from 'vitest'
import { certificatesPayload, findHeaderRow, guessRole, matchRow, parseAmount, parseMonth, readRows, taxYearMonthList, totalsPerPerson, type ColumnRole, type KaisyncPerson } from './opening-import'

describe('amounts in any format', () => {
  it.each([
    ['R 1 234,56', 1234.56], ['1,234.56', 1234.56], ['1.234,56', 1234.56], ['1234.5', 1234.5], ['1 234', 1234],
    ['1,234', 1234], ['1234,5', 1234.5], ['R12 000.00', 12000], ['', 0], ['-', 0], [2500.456, 2500.46], ['1.234.567', 1234567],
    ['(150.00)', -150], ['-80', -80], ['abc', null], ['12a', null],
  ])('%s → %s', (raw, want) => expect(parseAmount(raw)).toBe(want))
})

describe('months', () => {
  it.each([['2026-03', '2026-03'], ['Mar 2026', '2026-03'], ['September 2026', '2026-09'], ['03/2026', '2026-03'], ['31/08/2026', '2026-08'], ['2026/07/31', '2026-07'], [46112, '2026-03'], ['nonsense', null]])('%s → %s', (raw, want) => expect(parseMonth(raw)).toBe(want))
  it('tax year months', () => {
    expect(taxYearMonthList(2027)[0]).toBe('2026-03')
    expect(taxYearMonthList(2027)[11]).toBe('2027-02')
  })
})

describe('column guesses', () => {
  it.each([
    ['Emp No', 'employee_number'], ['ID Number', 'id_number'], ['Income Tax Number', 'tax_number'], ['Employee Name', 'full_name'],
    ['Surname', 'surname'], ['First Names', 'first_name'], ['Period', 'month'], ['Basic Salary', 'code:3601'], ['Overtime', 'code:3607'],
    ['PAYE', 'code:4102'], ['UIF', 'uif_employee'], ['UIF Total', 'code:4141'], ['UIF (employer + employee)', 'code:4141'], ['4141 UIF', 'code:4141'], ['SDL', 'code:4142'], ['Medical Aid', 'code:4005'], ['Pension Fund', 'code:4001'],
    ['Provident Fund', 'code:4003'], ['Annual Bonus', 'code:3605'], ['Cell Allowance', 'code:3713'], ['Net Pay', 'ignore'],
    ['Gross Pay', 'ignore'], ['3601 Income', 'code:3601'], ['4102', 'code:4102'], ['IRP5 Certificate Number', 'interim_certificate'],
  ])('%s → %s', (h, want) => expect(guessRole(h)).toBe(want))
})

const people: KaisyncPerson[] = [
  { id: 'p1', name: 'Anna', surname: 'Magaya', id_number: '8501015800087', tax_number: '0123456789', employee_number: 'W-001' },
  { id: 'p2', name: 'Thabo', surname: 'Nkosi', id_number: '9002025800081', tax_number: null, employee_number: 'W-002' },
  { id: 'p3', name: 'John', surname: 'Smith', employee_number: 'W-003' },
  { id: 'p4', name: 'John', surname: 'Smith', employee_number: 'W-004' },
]

describe('a monthly payroll register from another payroll', () => {
  const sheet: unknown[][] = [
    ['Winters Business Enterprise'], ['Payroll register March – September 2026'], [],
    ['Emp No', 'Employee Name', 'ID Number', 'Period', 'Basic Salary', 'Overtime', 'PAYE', 'UIF', 'Net Pay'],
    ['W-001', 'Anna Magaya', '850101 5800 087', 'Mar 2026', 'R 15 000,00', '658,20', '1 299,07', '300,00', '14 059,13'],
    ['W-001', 'Anna Magaya', '8501015800087', 'Apr 2026', '15000', '', '1299.07', '300', '13400.93'],
    ['', 'Thabo Nkosi', '', '2026-03', '9 000', '0', '0', '180', '8820'],
    ['', 'John Smith', '', '2026-03', '8000', '0', '0', '160', '7840'],
    ['W-009', 'Someone Gone', '', '2026-03', '5000', 'abc', '0', '100', '4900'],
    ['Total', '', '', '', '62000', '658.20', '2598.14', '1040', ''],
  ]
  const header = findHeaderRow(sheet)
  const roles = (sheet[header] as string[]).map(guessRole) as ColumnRole[]
  const rows = readRows(sheet, header, roles)
  it('finds the header and reads every person line, skipping the totals line', () => {
    expect(header).toBe(3)
    expect(roles).toEqual(['employee_number', 'full_name', 'id_number', 'month', 'code:3601', 'code:3607', 'code:4102', 'uif_employee', 'ignore'])
    expect(rows.map(r => r.sourceName)).toEqual(['Anna Magaya', 'Anna Magaya', 'Thabo Nkosi', 'John Smith', 'Someone Gone'])
    expect(rows[0].amounts).toEqual({ 3601: 15000, 3607: 658.2, 4102: 1299.07, 4141: 600 })
    expect(rows[4].problems).toEqual(['3607: "abc" is not an amount'])
  })
  it('matches by ID (spaces ignored), name; never guesses between two John Smiths; leaves unknown people unmatched', () => {
    const picks = new Map(rows.map(r => [r.rowNumber, matchRow(r, people)] as const))
    expect(picks.get(5)).toMatchObject({ person: { id: 'p1' }, by: 'id_number' })
    expect(picks.get(7)).toMatchObject({ person: { id: 'p2' }, by: 'name' })
    expect(picks.get(8)).toBeNull()
    expect(picks.get(9)).toBeNull()
    const totals = totalsPerPerson(rows, picks)
    expect(totals).toHaveLength(2)
    const anna = totals.find(t => t.employeeId === 'p1')!
    expect(anna.amounts).toEqual({ 3601: 30000, 3607: 658.2, 4102: 2598.14, 4141: 1200 })
    expect(anna.months).toEqual(['2026-03', '2026-04'])
    const payload = certificatesPayload(totals, { from: '2026-03', to: '2026-09' })
    expect(payload.find(p => p.employee_id === 'p1')).toMatchObject({ period_from: '2026-03-01', period_to: '2026-04-30', matched_by: 'id_number', codes: { 3601: '30000.00', 3607: '658.20', 4102: '2598.14', 4141: '1200.00' } })
    expect(payload.find(p => p.employee_id === 'p2')).toMatchObject({ period_from: '2026-03-01', period_to: '2026-03-31', codes: { 3601: '9000.00', 4141: '360.00' } })
  })
  it('a file without months uses the chosen months; a manual pick works for the unmatched John Smith', () => {
    const noMonth = roles.map(r => (r === 'month' ? 'ignore' : r)) as ColumnRole[]
    const r2 = readRows(sheet, header, noMonth)
    const picks = new Map(r2.map(r => [r.rowNumber, matchRow(r, people)] as const))
    picks.set(8, { person: people[3], by: 'manual' })
    const p = certificatesPayload(totalsPerPerson(r2, picks), { from: '2026-03', to: '2026-09' })
    expect(p.find(x => x.employee_id === 'p4')).toMatchObject({ period_from: '2026-03-01', period_to: '2026-09-30', matched_by: 'manual' })
  })
  it('flags a bad interim certificate number and two different numbers for one person', () => {
    const s: unknown[][] = [['ID Number', 'Name', 'Certificate', 'Salary'], ['8501015800087', 'Anna', 'ABC', '1'], ['8501015800087', 'Anna', '7000000000202708000000000000A1', '1'], ['8501015800087', 'Anna', '7000000000202708000000000000B2', '1']]
    const rr = readRows(s, 0, (s[0] as string[]).map(guessRole) as ColumnRole[])
    expect(rr[0].problems).toContain('Interim certificate number must be 30 letters / digits')
    const t = totalsPerPerson(rr, new Map(rr.map(r => [r.rowNumber, matchRow(r, people)] as const)))
    expect(t[0].problems.some(p => p.includes('Two different interim certificate numbers'))).toBe(true)
  })
})

describe('row numbers match Excel (blank rows kept)', () => {
  it('a blank row above the header and between people does not shift the numbers', () => {
    const sheet: unknown[][] = [['Company'], [], ['Emp No', 'Name', 'Salary', 'PAYE'], ['W-001', 'Anna Magaya', '100', '10'], [], ['W-999', 'Nobody Here', '50', '0']]
    const h = findHeaderRow(sheet)
    expect(h).toBe(2)
    const rows = readRows(sheet, h, (sheet[h] as string[]).map(guessRole) as ColumnRole[])
    expect(rows.map(r => r.rowNumber)).toEqual([4, 6])
  })
})
