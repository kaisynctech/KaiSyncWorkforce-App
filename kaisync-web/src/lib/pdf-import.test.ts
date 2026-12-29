import { describe, expect, it } from 'vitest'
import { looksLikeCertificates, pdfLines, pdfToGrid, readCertificates, validSaId, type PdfPage } from './pdf-import'
import { findHeaderRow, guessRole, readRows, type ColumnRole } from './opening-import'

/** Builds a page: each line is [y, [x, text][]]; text is 5 units per character wide, font size 10. */
const page = (lines: [number, [number, string][]][]): PdfPage => ({ items: lines.flatMap(([y, cells]) => cells.map(([x, str]) => ({ str, x, y, w: str.length * 5, size: 10 }))) })

const CERT1 = '712345678920260400000000000001'
const CERT2 = '712345678920260400000000000002'
const irp5 = (cert: string, surname: string, names: string, id: string, empNo: string, from: string, to: string, extra: [number, [number, string][]][]) => page([
  [800, [[40, 'IRP5 Employee Tax Certificate'], [400, 'Year of assessment 2027']]],
  [780, [[40, 'Certificate number (3010)'], [250, cert]]],
  [770, [[40, 'PAYE reference no: 7123456789']]],
  [760, [[40, 'Surname (3030)'], [250, surname]]],
  [750, [[40, 'First two names (3040)'], [250, names]]],
  [740, [[40, 'ID number (3060)'], [250, id]]],
  [730, [[40, 'Employee number (3160)'], [250, empNo]]],
  [720, [[40, 'Period (3170)'], [250, from], [330, '(3180)'], [400, to]]],
  [700, [[40, 'Code'], [80, 'Description'], [250, 'Amount'], [320, 'Code'], [360, 'Description'], [500, 'Amount']]],
  ...extra,
  [400, [[40, '3696'], [80, 'Gross non-taxable income'], [250, '0'], [320, '4149'], [360, 'Total tax'], [500, '13 776.43']]],
])

describe('validSaId', () => {
  it('checks the Luhn digit', () => {
    expect(validSaId('8001015009087')).toBe(true)
    expect(validSaId('8001015009088')).toBe(false)
    expect(validSaId('123')).toBe(false)
  })
})

describe('IRP5 certificates in a PDF', () => {
  const pages = [
    irp5(CERT1, 'Cele', 'Andile', '8001015009087', 'IV-0021', '2026-03-01', '2026-04-30', [
      [680, [[40, '3601'], [80, 'Income'], [250, '60 400'], [320, '4001'], [360, 'Pension fund'], [500, '3 624']]],
      [670, [[40, '3607'], [80, 'Overtime'], [250, '875'], [320, '4005'], [360, 'Medical scheme'], [500, '2 466']]],
      [660, [[40, '3713'], [80, 'Other allowances'], [250, '1 000'], [320, '4102'], [360, 'PAYE'], [500, '12 831.79']]],
      [650, [[320, '4141'], [360, 'UIF'], [500, '944.64']]],
    ]),
    // A second page of the same certificate (no own number / ID).
    page([[800, [[40, 'IRP5 Employee Tax Certificate (continued)']]], [700, [[40, '4116'], [80, 'Medical tax credit'], [250, '728.00']]]]),
    irp5(CERT2, 'Dlamini', 'Ayanda', '9612125111081', 'OLD-314', '15/03/2026', '30/04/2026', [
      [680, [[40, '3601'], [80, 'Income: taxable'], [250, 'R 14,500.00'], [320, '4102'], [360, 'PAYE'], [500, '1,125.00']]],
    ]),
  ]
  const lines = pdfLines(pages)
  it('is recognised as certificates', () => {
    expect(looksLikeCertificates(lines)).toBe(true)
  })
  const f = readCertificates(lines, 2027)
  it('reads one row per certificate with ID, number, names and period', () => {
    expect(f.problems).toEqual([])
    expect(f.payeReference).toBe('7123456789')
    expect(f.rows).toHaveLength(2)
    expect(f.rows[0]).toMatchObject({ certificate: CERT1, idNumber: '8001015009087', employeeNumber: 'IV-0021', sourceName: 'Andile Cele', periodFrom: '2026-03-01', periodTo: '2026-04-30' })
    expect(f.rows[1]).toMatchObject({ certificate: CERT2, idNumber: '9612125111081', employeeNumber: 'OLD-314', sourceName: 'Ayanda Dlamini', periodFrom: '2026-03-15', periodTo: '2026-04-30' })
  })
  it('reads codes and amounts in two columns, leaves out SARS totals, joins the continued page', () => {
    expect(f.rows[0].amounts).toEqual({ '3601': 60400, '3607': 875, '3713': 1000, '4001': 3624, '4005': 2466, '4102': 12831.79, '4141': 944.64, '4116': 728 })
    expect(f.rows[1].amounts).toEqual({ '3601': 14500, '4102': 1125 })
    expect(f.rows.flatMap(r => r.problems)).toEqual([])
  })
  it('flags another tax year and a certificate with no income', () => {
    const other = readCertificates(pdfLines([irp5(CERT1, 'Cele', 'Andile', '8001015009087', 'IV-0021', '2025-03-01', '2025-04-30', [[680, [[320, '4102'], [360, 'PAYE'], [500, '10.00']]]]).items ? { items: irp5(CERT1, 'Cele', 'Andile', '8001015009087', 'IV-0021', '2025-03-01', '2025-04-30', [[680, [[320, '4102'], [360, 'PAYE'], [500, '10.00']]]]).items.map(i => i.str === 'Year of assessment 2027' ? { ...i, str: 'Year of assessment 2026' } : i) } : page([])]), 2027)
    expect(other.rows[0].problems.join(' ')).toMatch(/tax year 2026, not 2027/)
    expect(other.rows[0].problems.join(' ')).toMatch(/No income codes/)
  })
  it('says so when there is nothing to read (e.g. a scanned PDF)', () => {
    expect(readCertificates(pdfLines([page([])]), 2027).problems.join(' ')).toMatch(/No certificates/)
    expect(looksLikeCertificates(pdfLines([page([])]))).toBe(false)
  })
})

describe('payroll register table in a PDF', () => {
  const head: [number, string][] = [[40, 'Emp Code'], [110, 'Employee'], [230, 'Basic Salary'], [320, 'Overtime'], [400, 'PAYE'], [470, 'UIF']]
  const pages = [
    page([[800, [[40, 'Ironvale Construction - Payroll register March 2026']]], [770, head],
      [750, [[40, 'IV-0021'], [110, 'Andile Cele'], [240, '30 200.00'], [325, '656.25'], [400, '6 415.90'], [470, '177.12']]],
      // No overtime: the PAYE must not slide into the Overtime column.
      [740, [[40, 'IV-0062'], [110, 'Andile Baloyi'], [240, '27 600.00'], [400, '4 057.00'], [470, '177.12']]],
    ]),
    page([[800, [[40, 'Page 2']]], [770, head],
      [750, [[40, 'IV-0314'], [110, 'Ayanda Dlamini'], [240, '7 250.00'], [325, '360.00'], [400, '562.50'], [470, '72.50']]],
      [730, [[40, 'Total'], [240, '65 050.00'], [400, '11 035.40']]],
    ]),
  ]
  const lines = pdfLines(pages)
  it('is not taken for certificates', () => {
    expect(looksLikeCertificates(lines)).toBe(false)
  })
  const grid = pdfToGrid(lines)
  it('puts every value under its own header', () => {
    const h = findHeaderRow(grid)
    expect(grid[h]).toEqual(['Emp Code', 'Employee', 'Basic Salary', 'Overtime', 'PAYE', 'UIF'])
    expect(grid[h + 2]).toEqual(['IV-0062', 'Andile Baloyi', '27 600.00', '', '4 057.00', '177.12'])
  })
  it('reads like an Excel file: repeated header, page lines and totals are left out', () => {
    const h = findHeaderRow(grid)
    const roles = (grid[h] as string[]).map(guessRole) as ColumnRole[]
    const rows = readRows(grid, h, roles)
    expect(rows.map(r => r.employeeNumber)).toEqual(['IV-0021', 'IV-0062', 'IV-0314'])
    expect(rows[1].amounts).toEqual({ '3601': 27600, '4102': 4057, '4141': 354.24 })
    expect(rows[0].amounts['3607']).toBe(656.25)
  })
})
