/** EMP501 summary as a PDF on the company letterhead and as an Excel workbook (29 Dec 2026). */
import { jsPDF } from 'jspdf'
import { drawLetterhead, finishDocument, PAGE, type Letterhead } from '@/lib/letterhead'
import type { Emp501 } from '@/lib/emp501'

const money = (v: number) => v.toLocaleString('en-ZA', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).replace(/[\u00a0\u202f]/g, ' ')
const monthName = (m: string) => new Date(`${m}-01T00:00:00`).toLocaleDateString('en-ZA', { month: 'short', year: 'numeric' })
const ascii = (s: string) => s.normalize('NFKD').replace(/[^\x20-\x7E]/g, '')

export function buildEmp501Pdf(e: Emp501, o: { letterhead: Letterhead; payeReference: string; sdlReference: string; uifReference: string }): jsPDF {
  const doc = new jsPDF({ unit: 'mm', format: 'a4' })
  const { left, right, bottom } = PAGE
  let y = drawLetterhead(doc, o.letterhead, { title: 'EMP501 summary', meta: [['Tax year', `${e.taxYear} (Mar ${e.taxYear - 1} - Feb ${e.taxYear})`], ['PAYE ref', o.payeReference || '-'], ['Period', `${e.taxYear}02`]] })
  const line = () => { doc.setDrawColor(203, 213, 225); doc.line(left, y - 3.5, right, y - 3.5) }
  const page = () => { if (y > bottom - 10) { doc.addPage(); y = 20 } }
  doc.setTextColor(15, 23, 42)
  doc.setFont('helvetica', 'normal'); doc.setFontSize(8.5)
  doc.text(ascii(`SDL ref ${o.sdlReference || '-'}  -  UIF ref ${o.uifReference || '-'}  -  Made with KaiSync Workforce. Type these figures into the EMP501 on e@syFile or eFiling.`), left, y); y += 7

  doc.setFont('helvetica', 'bold'); doc.setFontSize(11); doc.text('1. Monthly declarations (EMP201) and payments', left, y); y += 6
  // x positions: text columns are left-aligned at x, money columns right-aligned at x.
  const X = { month: left, from: left + 18, paye: left + 62, sdl: left + 78, uif: left + 96, eti: left + 110, due: left + 130, paid: left + 150, prn: left + 153 }
  const rowOut = (v: string[]) => {
    doc.text(ascii(v[0]), X.month, y); doc.text(ascii(v[1]), X.from, y)
    ;[X.paye, X.sdl, X.uif, X.eti, X.due, X.paid].forEach((x, i) => doc.text(ascii(v[i + 2]), x, y, { align: 'right' }))
    doc.text(ascii(v[8]).slice(0, 18), X.prn, y)
    y += 4.6
  }
  doc.setFontSize(7.5); doc.setFont('helvetica', 'bold')
  rowOut(['Month', 'From', 'PAYE', 'SDL', 'UIF', 'ETI', 'Liability', 'Paid', 'PRN'])
  doc.setFont('helvetica', 'normal')
  const SRC: Record<string, string> = { KaiSync: 'KaiSync', 'Before KaiSync': 'Before KaiSync', 'Not declared': 'Not declared' }
  for (const m of e.months) {
    page()
    rowOut([monthName(m.month), SRC[m.source], money(m.paye), money(m.sdl), money(m.uif), money(m.eti), money(m.due), m.paid === null ? '-' : money(m.paid), m.prn || '-'])
  }
  line(); doc.setFont('helvetica', 'bold')
  rowOut(['Total', '', money(e.declared.paye), money(e.declared.sdl), money(e.declared.uif), money(e.declared.eti), money(e.declared.due), money(e.declared.paid), ''])
  y += 5

  page(); doc.setFontSize(11); doc.text('2. Certificates (IRP5 / IT3(a))', left, y); y += 6
  doc.setFontSize(8.5); doc.setFont('helvetica', 'normal')
  const c = e.certificates
  const rows: [string, string][] = [
    ['Certificates', `${c.count} (${c.irp5} IRP5, ${c.it3a} IT3(a)) - ${c.issued} issued`],
    ['Gross taxable employment income (3699)', money(c.taxable)], ['Gross non-taxable income (3696)', money(c.nonTaxable)],
    ['PAYE (4102)', money(c.paye)], ['UIF (4141)', money(c.uif)], ['SDL (4142)', money(c.sdl)], ['ETI (4118)', money(c.eti)],
  ]
  for (const [a, b] of rows) { page(); doc.text(ascii(a), left, y); doc.text(ascii(b), left + 120, y, { align: 'right' }); y += 5 }
  y += 4

  page(); doc.setFont('helvetica', 'bold'); doc.setFontSize(11); doc.text('3. Reconciliation', left, y); y += 6
  doc.setFontSize(8.5)
  ;['', 'EMP201s', 'Certificates', 'Difference'].forEach((h, i) => doc.text(h, i === 0 ? left : left + 50 + i * 30, y, { align: i === 0 ? 'left' : 'right' })); y += 5
  doc.setFont('helvetica', 'normal')
  const rec: [string, number, number, number][] = [['PAYE', e.declared.paye, c.paye, e.differences.paye], ['UIF', e.declared.uif, c.uif, e.differences.uif], ['SDL', e.declared.sdl, c.sdl, e.differences.sdl], ['ETI', e.declared.eti, c.eti, e.differences.eti]]
  for (const [a, d, k, diff] of rec) { doc.text(a, left, y); [d, k, diff].forEach((v, i) => doc.text(money(v), left + 80 + i * 30, y, { align: 'right' })); y += 5 }
  doc.text('Payments less liability', left, y); doc.text(money(e.differences.payments), left + 140, y, { align: 'right' }); y += 7
  const problems = [
    !e.complete ? 'Some months have no EMP201 figures yet.' : '',
    rec.some(r => Math.abs(r[3]) >= 0.01) ? 'The EMP201s and the certificates differ: SARS will not accept the EMP501 until they match (or the EMP201s are corrected).' : '',
    Math.abs(e.differences.payments) >= 0.01 ? (e.differences.payments < 0 ? 'Less was paid than declared.' : 'More was paid than declared.') : '',
    c.issued < c.count ? `${c.count - c.issued} certificate${c.count - c.issued === 1 ? ' is' : 's are'} not issued yet.` : '',
  ].filter(Boolean)
  doc.setFont('helvetica', 'bold'); doc.text(problems.length ? 'To fix before submitting:' : 'Ready: declarations, certificates and payments agree.', left, y); y += 5
  doc.setFont('helvetica', 'normal')
  for (const p of problems) { page(); doc.text(ascii(`- ${p}`), left, y); y += 4.6 }
  finishDocument(doc, { ...o.letterhead, footer: null }, { y: y + 4, bank: false })
  return doc
}

export async function downloadEmp501Excel(e: Emp501, fileName: string) {
  const XLSX = await import('xlsx')
  const wb = XLSX.utils.book_new()
  const months = [['Month', 'From', 'PAYE', 'SDL', 'UIF', 'ETI', 'Liability', 'Paid', 'PRN', 'Paid on'],
    ...e.months.map(m => [monthName(m.month), m.source, m.paye, m.sdl, m.uif, m.eti, m.due, m.paid ?? '', m.prn, m.paidOn]),
    ['Total', '', e.declared.paye, e.declared.sdl, e.declared.uif, e.declared.eti, e.declared.due, e.declared.paid, '', '']]
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(months), 'EMP201 months')
  const certs = [['Person', 'Certificate number', 'Type', 'Taxable income (3699)', 'Non-taxable (3696)', 'PAYE (4102)', 'UIF (4141)', 'SDL (4142)', 'ETI (4118)'],
    ...e.rows.map(r => [r.name, r.number ?? 'Not issued', r.type, r.taxable, r.nonTaxable, r.paye, r.uif, r.sdl, r.eti])]
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(certs), 'Certificates')
  const c = e.certificates
  const rec = [['', 'EMP201s', 'Certificates', 'Difference'], ['PAYE', e.declared.paye, c.paye, e.differences.paye], ['UIF', e.declared.uif, c.uif, e.differences.uif],
    ['SDL', e.declared.sdl, c.sdl, e.differences.sdl], ['ETI', e.declared.eti, c.eti, e.differences.eti], [], ['Payments', e.declared.paid], ['Liability', e.declared.due], ['Payments less liability', e.differences.payments]]
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(rec), 'Reconciliation')
  XLSX.writeFile(wb, fileName)
}
