/** Payroll › SARS: the EMP201 for a month as a PDF on the company letterhead (23 Dec 2026). */

import { jsPDF } from 'jspdf'
import { drawLetterhead, finishDocument, PAGE, type Letterhead } from '@/lib/letterhead'
import type { Emp201Totals } from '@/lib/sars'

export type Emp201PdfPerson = { name: string; taxNumber: string; status: string; gross: number; paye: number; uifEmployee: number; uifEmployer: number; sdl: number; eti: number }

const money = (v: number) => `R ${v.toLocaleString('en-ZA', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`.replace(/\u00a0/g, ' ')
const plain = (v: number) => v.toLocaleString('en-ZA', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).replace(/\u00a0/g, ' ')
const ascii = (s: string) => s.normalize('NFKD').replace(/[^\x20-\x7E]/g, '')

export function buildEmp201Pdf(o: {
  letterhead: Letterhead
  monthLabel: string
  dueLabel: string
  payeReference: string
  totals: Emp201Totals
  people: Emp201PdfPerson[]
  filing?: { prn: string; paidOn: string; amount: number } | null
}): jsPDF {
  const doc = new jsPDF({ unit: 'mm', format: 'a4' })
  const { left, right, bottom } = PAGE
  let y = drawLetterhead(doc, o.letterhead, {
    title: 'EMP201',
    meta: [['Month', o.monthLabel], ['Due', o.dueLabel], ['PAYE ref', o.payeReference || '-']],
  })
  const t = o.totals
  doc.setFont('helvetica', 'bold'); doc.setFontSize(13); doc.setTextColor(15, 23, 42)
  doc.text(ascii(`Monthly employer declaration - ${o.monthLabel}`), left, y); y += 7
  const rows: [string, number][] = [
    ['PAYE', t.paye], ['SDL', t.sdl],
    [`UIF (employee ${plain(t.uifEmployee)} + company ${plain(t.uifEmployer)})`, t.uif],
    ['Less ETI', t.eti],
  ]
  doc.setFontSize(9.5)
  for (const [label, v] of rows) {
    doc.setFont('helvetica', 'normal'); doc.text(ascii(label), left, y); doc.text(money(v), left + 110, y, { align: 'right' }); y += 5.5
  }
  doc.setDrawColor(203, 213, 225); doc.line(left, y - 3.5, left + 110, y - 3.5)
  doc.setFont('helvetica', 'bold'); doc.text('Pay to SARS', left, y + 1); doc.text(money(t.due), left + 110, y + 1, { align: 'right' }); y += 8
  doc.setFont('helvetica', 'normal'); doc.setFontSize(8.5); doc.setTextColor(100, 116, 139)
  doc.text(ascii(`From ${t.count} approved or paid payslips${t.pending ? `; ${t.pending} still pending and not included` : ''}.`), left, y); y += 4.5
  if (o.filing) { doc.text(ascii(`Filed and paid: PRN ${o.filing.prn}, ${o.filing.paidOn}, ${money(o.filing.amount)}.`), left, y); y += 4.5 }
  y += 4

  const cols = [
    { h: 'Person', x: left, w: 44, a: 'left' as const },
    { h: 'Tax number', x: left + 44, w: 24, a: 'left' as const },
    { h: 'Gross pay', x: left + 90, a: 'right' as const },
    { h: 'PAYE', x: left + 108, a: 'right' as const },
    { h: 'UIF emp.', x: left + 124, a: 'right' as const },
    { h: 'UIF co.', x: left + 140, a: 'right' as const },
    { h: 'SDL', x: left + 156, a: 'right' as const },
    { h: 'ETI', x: right, a: 'right' as const },
  ]
  const head = () => {
    doc.setFillColor(238, 243, 255); doc.rect(left, y - 4, right - left, 6, 'F')
    doc.setFont('helvetica', 'bold'); doc.setFontSize(8); doc.setTextColor(55, 65, 81)
    for (const c of cols) doc.text(c.h, c.x + (c.a === 'left' ? 1 : 0), y, { align: c.a })
    y += 5.5
  }
  head()
  doc.setFont('helvetica', 'normal'); doc.setTextColor(15, 23, 42)
  for (const p of o.people) {
    if (y > bottom - 8) { doc.addPage(); y = 20; head(); doc.setFont('helvetica', 'normal'); doc.setTextColor(15, 23, 42) }
    const name = ascii(p.name + (p.status === 'pending' ? ' (pending)' : ''))
    doc.text(doc.splitTextToSize(name, 43)[0] as string, left + 1, y)
    doc.text(ascii(p.taxNumber || 'missing'), left + 45, y)
    const vals = [p.gross, p.paye, p.uifEmployee, p.uifEmployer, p.sdl, p.eti]
    vals.forEach((v, i) => doc.text(plain(v), cols[i + 2].x, y, { align: 'right' }))
    y += 5
  }
  // Internal / SARS paper: no customer footer (e.g. invoice payment terms); the company name shows instead.
  finishDocument(doc, { ...o.letterhead, footer: null }, { y: y + 4, bank: false })
  return doc
}
