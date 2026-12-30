/**
 * Certificate of service (31 Dec 2026), Basic Conditions of Employment Act s42. On termination an employee is entitled
 * to a certificate stating:
 *   (a) the employee's full name; (b) the name and address of the employer; (c) any council or sectoral employment
 *   standard that covers the employer's business; (d) the dates employment started and ended; (e) the job title or a
 *   brief description of the work at the date of termination; (f) the remuneration at the date of termination; and
 *   (g) only if the employee asks for it, the reason for termination.
 * The Department of Employment and Labour's BCEA 5 is a model, not a prescribed form: any document with the same
 * information complies. Some sectoral determinations also ask for training received, so there is an "other" field.
 */
import { jsPDF } from 'jspdf'
import { drawLetterhead, finishDocument, PAGE, type Letterhead } from '@/lib/letterhead'

export type PayPer = 'hour' | 'day' | 'week' | 'fortnight' | 'month' | 'year'
export type ServiceCertificate = {
  employeeName: string
  idNumber: string | null
  employerName: string
  employerAddress: string | null
  sector: string | null
  started: string
  ended: string
  job: string
  pay: number
  per: PayPer
  reason: string | null
  other: string | null
  signedBy: string
  designation: string | null
  issued: string
}

const ONES = ['', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen']
const TENS = ['', '', 'twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety']

function under1000(n: number): string {
  const h = Math.floor(n / 100), rest = n % 100
  const parts: string[] = []
  if (h) parts.push(`${ONES[h]} hundred`)
  if (rest) {
    const words = rest < 20 ? ONES[rest] : `${TENS[Math.floor(rest / 10)]}${rest % 10 ? `-${ONES[rest % 10]}` : ''}`
    parts.push(h ? `and ${words}` : words)
  }
  return parts.join(' ')
}

/** Whole number in English words (South African style: "one hundred and five"). */
export function numberInWords(n: number): string {
  let v = Math.floor(Math.abs(n))
  if (v === 0) return 'zero'
  const scales = ['', 'thousand', 'million', 'billion']
  const groups: string[] = []
  for (let i = 0; v > 0 && i < scales.length; i++) {
    const g = v % 1000
    if (g) groups.unshift(`${under1000(g)}${scales[i] ? ` ${scales[i]}` : ''}`)
    v = Math.floor(v / 1000)
  }
  // "one thousand and five": a last group below 100 joins with "and".
  const last = Math.floor(Math.abs(n)) % 1000
  if (groups.length > 1 && last > 0 && last < 100) groups[groups.length - 1] = `and ${groups[groups.length - 1]}`
  return groups.join(' ')
}

/** Rand amount in words, e.g. "thirty-four thousand nine hundred rand and fifty cents". */
export function randInWords(amount: number): string {
  const cents = Math.round(Math.abs(amount) * 100)
  const rand = Math.floor(cents / 100), c = cents % 100
  const text = `${numberInWords(rand)} rand${c ? ` and ${numberInWords(c)} cent${c === 1 ? '' : 's'}` : ''}`
  return text.charAt(0).toUpperCase() + text.slice(1)
}

const PER_LABEL: Record<PayPer, string> = { hour: 'an hour', day: 'a day', week: 'a week', fortnight: 'a fortnight', month: 'a month', year: 'a year' }
const day = (d: string) => new Date(`${d.slice(0, 10)}T00:00:00`).toLocaleDateString('en-ZA', { day: 'numeric', month: 'long', year: 'numeric' })
const R = (v: number) => `R ${v.toLocaleString('en-ZA', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).replace(/[\u00a0\u202f]/g, ' ')}`

/** The rows of the certificate, in the order of s42. */
export function certificateRows(c: ServiceCertificate): [string, string][] {
  return [
    ['Employee', `${c.employeeName}${c.idNumber ? ` (ID / passport ${c.idNumber})` : ''}`],
    ['Employer', c.employerName],
    ['Employer address', c.employerAddress || '—'],
    ['Bargaining council or sectoral determination', c.sector || 'None'],
    ['Employed from', day(c.started)],
    ['Employed until', day(c.ended)],
    ['Job title / work done', c.job],
    ['Pay on the last day', `${R(c.pay)} ${PER_LABEL[c.per]} (${randInWords(c.pay)})`],
    ...(c.reason ? [['Reason for leaving (asked for by the employee)', c.reason] as [string, string]] : []),
    ...(c.other ? [['Other information', c.other] as [string, string]] : []),
  ]
}

export function buildCertificateOfServicePdf(letterhead: Letterhead, c: ServiceCertificate): jsPDF {
  const lh: Letterhead = { ...letterhead, footer: null }
  const doc = new jsPDF({ unit: 'mm', format: 'a4' })
  const { left, right } = PAGE
  let y = drawLetterhead(doc, lh, { title: 'Certificate of service', meta: [['Issued', day(c.issued)]] })
  doc.setFont('helvetica', 'normal'); doc.setFontSize(9); doc.setTextColor(71, 85, 105)
  doc.text('Basic Conditions of Employment Act, 1997, section 42', left, y); y += 8
  doc.setFontSize(10.5); doc.setTextColor(15, 23, 42)
  const intro = doc.splitTextToSize(`This certifies that ${c.employeeName} was employed by ${c.employerName} as set out below.`, right - left) as string[]
  doc.text(intro, left, y); y += intro.length * 5 + 4
  const labelW = 62
  for (const [label, value] of certificateRows(c)) {
    const lines = doc.splitTextToSize(value, right - left - labelW) as string[]
    const labLines = doc.splitTextToSize(label, labelW - 4) as string[]
    const h = Math.max(lines.length, labLines.length) * 4.8 + 3
    if (y + h > 250) { doc.addPage(); y = 20 }
    doc.setFont('helvetica', 'normal'); doc.setFontSize(9); doc.setTextColor(100, 116, 139)
    doc.text(labLines, left, y)
    doc.setFont('helvetica', 'bold'); doc.setFontSize(10); doc.setTextColor(15, 23, 42)
    doc.text(lines, left + labelW, y)
    y += h
    doc.setDrawColor(226, 232, 240); doc.setLineWidth(0.2); doc.line(left, y - 2.2, right, y - 2.2)
  }
  y += 12
  if (y > 240) { doc.addPage(); y = 30 }
  doc.setDrawColor(15, 23, 42); doc.setLineWidth(0.3)
  doc.line(left, y, left + 70, y); doc.line(left + 95, y, left + 140, y)
  doc.setFont('helvetica', 'normal'); doc.setFontSize(9); doc.setTextColor(71, 85, 105)
  doc.text(`Signed: ${c.signedBy}${c.designation ? `, ${c.designation}` : ''}`, left, y + 5)
  doc.text(`Date: ${day(c.issued)}`, left + 95, y + 5)
  doc.text(`For ${c.employerName}`, left, y + 10)
  finishDocument(doc, lh, { y: y + 16, bank: false })
  return doc
}
