/**
 * IRP5 / IT3(a) certificate as a PDF (29 Dec 2026). SARS: electronic certificates may only be printed in black ink
 * (Guide PAYE-AE-06-G08 2027, 3.3(b)(v)), so everything is black on white. Sections follow the 2027 layout: header,
 * employee information, employer information, tax certificate information. ETI (4118) is never printed (BRS rule o).
 * A certificate that is not in the register yet is marked DRAFT and has no number.
 */
import { jsPDF } from 'jspdf'
import { IMPORT_CODES } from '@/lib/opening-import'
import { passportCountryName } from '@/lib/sars-countries'
import { IT3A_REASONS } from '@/lib/irp5-certificate'

export type CertificateForPdf = {
  certificate_number: string | null
  cert_type: 'IRP5' | 'IT3(a)'
  reason_code: number | null
  tax_year: number
  period_from: string
  period_to: string
  codes: Record<string, number>
  person: Record<string, unknown>
  employer: { trading_name: string; paye_reference: string; sdl_reference?: string; uif_reference?: string; details?: Record<string, unknown> }
  status?: 'issued' | 'cancelled' | 'draft'
}

const NAMES = new Map<string, string>([...IMPORT_CODES,
  ['3696', 'Gross non-taxable income'], ['3699', 'Gross employment income (taxable)'], ['4497', 'Total deductions / contributions'],
  ['4149', 'Total tax, SDL and UIF'], ['4116', 'Medical scheme fees tax credit'], ['4582', 'Remuneration: taxed portion of 3701 / 3802 / 3816'],
  ['3605', 'Annual payment'], ['4141', 'UIF contribution'], ['4142', 'SDL contribution'], ['4102', 'PAYE']])
const ascii = (s: unknown) => String(s ?? '').normalize('NFKD').replace(/[^\x20-\x7E]/g, '')
const rand = (v: number) => v.toLocaleString('en-ZA', { maximumFractionDigits: 0 }).replace(/[\u00a0\u202f]/g, ' ')
const cents = (v: number) => v.toLocaleString('en-ZA', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).replace(/[\u00a0\u202f]/g, ' ')
const ymd = (d: unknown) => String(d ?? '').replace(/-/g, '')
const TAX = new Set(['4101', '4102', '4115', '4116', '4120', '4141', '4142', '4149'])

/** Draws one certificate on the current page. */
function drawCertificate(doc: jsPDF, c: CertificateForPdf) {
  const L = 14, R = 196, W = R - L
  let y = 16
  doc.setTextColor(0, 0, 0); doc.setDrawColor(0, 0, 0); doc.setLineWidth(0.3)
  doc.setFont('helvetica', 'bold'); doc.setFontSize(15)
  doc.text(`${c.cert_type}  Employee Tax Certificate`, L, y)
  doc.setFontSize(9); doc.setFont('helvetica', 'normal')
  doc.text(`Tax year ${c.tax_year} (1 March ${c.tax_year - 1} - ${c.tax_year % 4 === 0 ? 29 : 28} February ${c.tax_year})`, R, y, { align: 'right' })
  y += 5
  if (c.status !== 'issued') {
    doc.setFont('helvetica', 'bold'); doc.setFontSize(11)
    doc.text(c.status === 'cancelled' ? 'CANCELLED - NOT VALID' : 'DRAFT - NOT ISSUED, NOT FOR SARS OR THE EMPLOYEE', L, y + 1); y += 5
  }
  doc.line(L, y, R, y); y += 5

  const p = c.person as Record<string, unknown>
  const addr = (p.address ?? {}) as Record<string, string>
  const section = (title: string) => { doc.setFont('helvetica', 'bold'); doc.setFontSize(9.5); doc.text(title, L, y); y += 1.5; doc.line(L, y, R, y); y += 4; doc.setFontSize(8.5) }
  const pairs = (rows: [string, string, unknown][]) => {
    const half = W / 2
    rows.forEach(([code, label, value], i) => {
      const x = L + (i % 2) * half
      doc.setFont('helvetica', 'normal'); doc.text(ascii(`${label}${code ? ` (${code})` : ''}`), x, y)
      doc.setFont('helvetica', 'bold'); doc.text(ascii(value === null || value === undefined || value === '' ? '-' : String(value)), x + 46, y)
      if (i % 2 === 1 || i === rows.length - 1) y += 4.6
    })
    y += 1.5
  }

  section('Certificate')
  doc.setFont('helvetica', 'normal'); doc.text('Certificate number (3010)', L, y)
  doc.setFont('helvetica', 'bold'); doc.text(ascii(c.certificate_number ?? 'Given when issued'), L + 46, y); y += 4.6
  pairs([
    ['3015', 'Type of certificate', c.cert_type],
    ['3025', 'Year of assessment', c.tax_year], ['3170 / 3180', 'Period', `${ymd(c.period_from)} - ${ymd(c.period_to)}`],
    ['3200', 'Pay periods in the year', p.pay_periods], ['3210', 'Pay periods worked', p.periods_worked],
    ...(c.cert_type === 'IT3(a)' ? [['4150', 'Reason for no tax', (IT3A_REASONS.find(r => r[0] === c.reason_code)?.[1] ?? c.reason_code)] as [string, string, unknown]] : []),
  ])
  section('Employee information')
  pairs([
    ['3020', 'Nature of person', p.nature], ['3030', 'Surname', p.surname],
    ['3040', 'First two names', p.first_names], ['3050', 'Initials', p.initials],
    ...(p.id_number ? [['3060', 'Identity number', p.id_number] as [string, string, unknown]] : []),
    ...(p.passport_number ? [['3070', 'Passport number', p.passport_number] as [string, string, unknown], ['3075', 'Country of issue', `${p.passport_country} ${passportCountryName(String(p.passport_country ?? ''))}`] as [string, string, unknown]] : []),
    ...(p.other_id ? [['', p.nature === 'M' ? 'Asylum seeker permit' : 'Refugee ID', p.other_id] as [string, string, unknown]] : []),
    ['3080', 'Date of birth', ymd(p.date_of_birth)], ['3100', 'Income tax number', p.tax_number],
    ['3160', 'Employee number', p.employee_number],
  ])
  doc.setFont('helvetica', 'normal')
  const line = [addr.unit && `Unit ${addr.unit}`, addr.complex, [addr.street_number, addr.street].filter(Boolean).join(' '), addr.suburb, addr.city, addr.postal_code, addr.country].filter(Boolean).join(', ')
  doc.text(ascii(`Residential address (3211 - 3217): ${line || '-'}`), L, y); y += 6

  section('Employer information')
  const d = (c.employer.details ?? {}) as Record<string, string>
  pairs([
    ['2010', 'Trading or other name', c.employer.trading_name], ['2020', 'PAYE reference number', c.employer.paye_reference],
    ['2022', 'SDL reference number', c.employer.sdl_reference], ['2024', 'UIF reference number', c.employer.uif_reference],
  ])
  doc.setFont('helvetica', 'normal')
  doc.text(ascii(`Business address: ${[d.unit_number, d.complex, [d.street_number, d.street].filter(Boolean).join(' '), d.suburb, d.city, d.postal_code].filter(Boolean).join(', ') || '-'}`), L, y); y += 6

  section('Tax certificate information')
  const codes = Object.entries(c.codes).filter(([k]) => k !== '4118')
  const table = (title: string, rows: [string, number][], money: (v: number) => string) => {
    if (!rows.length) return
    doc.setFont('helvetica', 'bold'); doc.text(title, L, y); doc.text('Code', L + 120, y); doc.text('Amount (R)', R, y, { align: 'right' }); y += 4
    doc.setFont('helvetica', 'normal')
    for (const [k, v] of rows) {
      if (y > 280) { doc.addPage(); y = 16 }
      const total = ['3696', '3699', '4497', '4149'].includes(k)
      doc.setFont('helvetica', total ? 'bold' : 'normal')
      doc.text(ascii(NAMES.get(k) ?? k), L + 2, y); doc.text(k, L + 120, y); doc.text(money(v), R, y, { align: 'right' }); y += 4.4
    }
    y += 2
  }
  const income = codes.filter(([k]) => k >= '3601' && k <= '3999' && !['3696', '3699'].includes(k)).sort()
  table('Income', [...income, ...codes.filter(([k]) => k === '3696'), ...codes.filter(([k]) => k === '3699')] as [string, number][], rand)
  const ded = codes.filter(([k]) => /^4(0|4|5)\d\d$/.test(k) && k !== '4497').sort()
  table('Deductions, contributions and information', [...ded, ...codes.filter(([k]) => k === '4497')] as [string, number][], rand)
  const tax = codes.filter(([k]) => TAX.has(k) && k !== '4149').sort()
  table('Employees tax, SDL and UIF', [...tax, ...codes.filter(([k]) => k === '4149')] as [string, number][], cents)

  // Tax directives for lump sums (31 Dec 2026): number, date issued, income code, amount (BRS 3230-3233).
  const dirs = Array.isArray(p.directives) ? p.directives as { number?: string; issued?: string; code?: string; amount?: number }[] : []
  if (dirs.length) {
    if (y > 260) { doc.addPage(); y = 16 }
    doc.setFont('helvetica', 'bold'); doc.text('Tax directives', L, y); y += 4
    doc.setFont('helvetica', 'normal')
    for (const d of dirs) {
      doc.text(ascii(`3230 Directive ${d.number ?? ''} ; 3231 issued ${ymd(d.issued)} ; 3232 code ${d.code ?? ''} ; 3233 amount ${rand(Number(d.amount ?? 0))}`), L + 2, y); y += 4.4
    }
    y += 2
  }

  doc.setFont('helvetica', 'normal'); doc.setFontSize(7.5)
  doc.text(ascii(`Made with KaiSync Workforce on ${new Date().toISOString().slice(0, 10)}. ${c.certificate_number ? '' : 'Draft for checking only.'}`), L, 290)
}

export function buildCertificatesPdf(certs: CertificateForPdf[]): jsPDF {
  const doc = new jsPDF({ unit: 'mm', format: 'a4' })
  certs.forEach((c, i) => { if (i > 0) doc.addPage(); drawCertificate(doc, c) })
  return doc
}
