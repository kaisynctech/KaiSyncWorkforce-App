/**
 * UI-19, the employer's declaration of employees to the Unemployment Insurance Fund (31 Dec 2026). Unemployment
 * Insurance Act 63 of 2001 s56 and its regulations: every month, by the 7th, the employer declares each employee's
 * gross remuneration for the month, hours worked, start date, and the last day and reason when someone left. A
 * person who leaves needs it to claim UIF benefits.
 *
 * Form UI-19 (Department of Employment and Labour): 1. employer details (UIF and PAYE references, trading name,
 * addresses, registration number, contacts, authorised person); 2. per employee: A surname, B initials, C ID number,
 * D total gross remuneration paid per month, E total hours worked in the month, F start date, G last day,
 * H reason code, I contributor (yes / no), J non-contributor reason code; then the employer's declaration.
 * KaiSync makes the form from the payslips; HR submits it on uFiling (or to the UIF) and signs the paper form.
 */
import { notUifPay } from '@/lib/payroll/back-pay'
import { parseExtraLines } from '@/lib/payslip-extra-lines'
import { jsPDF } from 'jspdf'

export const UI19_TERMINATION_CODES: readonly (readonly [number, string])[] = [
  [2, 'Deceased'], [3, 'Retired'], [4, 'Dismissed'], [5, 'Contract expired'], [6, 'Resigned'], [7, 'Constructive dismissal'],
  [8, 'Insolvency / liquidation'], [9, 'Maternity / adoption'], [10, 'Illness / medically boarded'], [11, 'Retrenched / staff reduction'],
  [12, 'Transfer to another branch'], [13, 'Absconded'], [14, 'Business closed'], [15, 'Death of domestic employer'],
  [16, 'Voluntary severance package'], [17, 'Reduced work time'], [18, 'Commissioning parental'], [19, 'Parental leave'],
]
export const UI19_NON_CONTRIBUTOR: readonly (readonly [number, string])[] = [
  [1, 'Temporary employee (less than 24 hours a month)'], [2, 'Learner (Skills Development Act)'],
  [3, 'National or provincial government employee'], [4, 'Repatriated at the end of the contract'],
  [5, 'Earns commission only'], [6, 'No pay for the month'], [7, 'Receives a state old age pension'],
  [8, 'Receives a pension from the employer'],
]

export type Ui19Employer = {
  uifReference: string; payeReference: string; tradingName: string; physicalAddress: string; postalAddress: string
  registrationNumber: string; email: string; phone: string; authorisedPerson: string
}
export type Ui19Person = {
  id: string; name: string | null; surname: string | null; id_number: string | null; id_type?: string | null
  employment_date: string | null; termination_date: string | null; termination_reason: number | null
  uif_exempt: boolean | null; worker_type: string | null; is_active: boolean | null
  daily_hours: number | null; work_days_weekly: number | null; pay_by_hour: boolean | null
}
export type Ui19Slip = { employee_id: string; status: string; gross_pay: number | string | null; regular_hours: number | string | null; overtime_hours: number | string | null; pay_basis: string | null; payslip_lines?: unknown }
export type Ui19Row = {
  employeeId: string; surname: string; initials: string; idNumber: string; gross: number; hours: number
  started: string | null; ended: string | null; reason: number | null; contributor: boolean; nonContributorReason: number | null
  issues: string[]
}

const r2 = (n: number) => Math.round(n * 100) / 100
const num = (v: unknown) => { const n = Number(v ?? 0); return Number.isFinite(n) ? n : 0 }
export const monthBounds = (month: string) => {
  const [y, m] = month.split('-').map(Number)
  return { start: `${month}-01`, end: `${month}-${String(new Date(Date.UTC(y, m, 0)).getUTCDate()).padStart(2, '0')}` }
}
const initialsOf = (name: string | null) => String(name ?? '').trim().split(/\s+/).filter(Boolean).map(w => w[0]!.toUpperCase()).join('')

/** Contractors are not employees for UIF and are left out. Everyone employed on any day of the month is in. */
export function ui19Rows(people: readonly Ui19Person[], slips: readonly Ui19Slip[], month: string): Ui19Row[] {
  const { start, end } = monthBounds(month)
  const rows: Ui19Row[] = []
  for (const p of people) {
    if (['contractor', 'subcontractor'].includes(String(p.worker_type ?? '').toLowerCase())) continue
    if (p.employment_date && p.employment_date > end) continue
    if (p.termination_date && p.termination_date < start) continue
    if (!p.termination_date && p.is_active === false) continue
    const mine = slips.filter(s => s.employee_id === p.id && s.status !== 'rejected')
    // UIF remuneration: severance and other lump sums on leaving are not remuneration for UIF (same rule as the deduction).
    const gross = r2(mine.reduce((t, s) => t + num(s.gross_pay) - notUifPay(parseExtraLines((s.payslip_lines as { extraEarnings?: unknown } | null)?.extraEarnings)), 0))
    const clocked = mine.reduce((t, s) => t + num(s.regular_hours) + num(s.overtime_hours), 0)
    const salaried = mine.some(s => String(s.pay_basis ?? '').toLowerCase().startsWith('month')) || (!p.pay_by_hour && mine.length > 0)
    // Salaried: the contracted hours for the days employed in the month (a start or last day in the month counts part).
    const dayNo = (d: string) => Date.UTC(Number(d.slice(0, 4)), Number(d.slice(5, 7)) - 1, Number(d.slice(8, 10))) / 864e5
    const from = p.employment_date && p.employment_date > start ? p.employment_date : start
    const to = p.termination_date && p.termination_date < end ? p.termination_date : end
    const share = Math.max(0, dayNo(to) - dayNo(from) + 1) / (dayNo(end) - dayNo(start) + 1)
    const contracted = num(p.daily_hours || 8) * num(p.work_days_weekly || 5) * 52 / 12 * share
    const hours = Math.round(salaried ? Math.max(clocked, contracted) : clocked)
    const issues: string[] = []
    const id = String(p.id_number ?? '').replace(/\s+/g, '')
    if (!id) issues.push('No ID or passport number')
    if (!mine.length) issues.push('No payslip this month')
    const ended = p.termination_date && p.termination_date <= end ? p.termination_date : null
    if (ended && !p.termination_reason) issues.push('Left this month: no reason recorded')
    let contributor = !p.uif_exempt && gross > 0
    let nonContributorReason: number | null = null
    if (!contributor) {
      if (gross <= 0) nonContributorReason = 6
      else if (hours < 24) nonContributorReason = 1
      else issues.push('UIF exempt: choose the reason')
    }
    if (p.uif_exempt === false && gross <= 0) contributor = false
    rows.push({
      employeeId: p.id, surname: String(p.surname ?? '').trim(), initials: initialsOf(p.name), idNumber: id, gross, hours,
      started: p.employment_date, ended, reason: ended ? p.termination_reason : null, contributor, nonContributorReason, issues,
    })
  }
  return rows.sort((a, b) => a.surname.localeCompare(b.surname) || a.initials.localeCompare(b.initials))
}

const ymd = (d: string | null) => d ? `${d.slice(8, 10)}/${d.slice(5, 7)}/${d.slice(0, 4)}` : ''
const money = (v: number) => v.toLocaleString('en-ZA', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).replace(/[\u00a0\u202f]/g, ' ')
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']
export const monthName = (month: string) => `${MONTHS[Number(month.slice(5, 7)) - 1]} ${month.slice(0, 4)}`

export function buildUi19Pdf(employer: Ui19Employer, rows: readonly Ui19Row[], month: string): jsPDF {
  const doc = new jsPDF({ unit: 'mm', format: 'a4', orientation: 'landscape' })
  const L = 12, R = 285
  let y = 14
  doc.setFont('helvetica', 'bold'); doc.setFontSize(13); doc.setTextColor(15, 23, 42)
  doc.text('UI-19  Employer\'s declaration of employees', L, y)
  doc.setFontSize(9); doc.setFont('helvetica', 'normal'); doc.setTextColor(71, 85, 105)
  doc.text(`Unemployment Insurance Act 63 of 2001 · Month: ${monthName(month)}`, R, y, { align: 'right' }); y += 8
  doc.setFont('helvetica', 'bold'); doc.setTextColor(15, 23, 42); doc.setFontSize(10); doc.text('1. Employer details', L, y); y += 5
  doc.setFontSize(8.5)
  const pairs: [string, string][] = [
    ['1.1 UIF reference', employer.uifReference], ['1.2 PAYE reference', employer.payeReference], ['1.3 Trading name', employer.tradingName],
    ['1.4 Physical address', employer.physicalAddress], ['1.6 Postal address', employer.postalAddress || 'Same as physical'],
    ['1.7 Company reg. no.', employer.registrationNumber], ['1.8 E-mail', employer.email], ['1.10 Phone', employer.phone], ['1.11 Authorised person', employer.authorisedPerson],
  ]
  const colW = (R - L) / 3
  pairs.forEach(([k, v], i) => {
    const x = L + (i % 3) * colW, yy = y + Math.floor(i / 3) * 9
    doc.setFont('helvetica', 'normal'); doc.setTextColor(100, 116, 139); doc.text(k, x, yy)
    doc.setFont('helvetica', 'bold'); doc.setTextColor(15, 23, 42); doc.text(doc.splitTextToSize(v || '—', colW - 4)[0] ?? '—', x, yy + 4)
  })
  y += Math.ceil(pairs.length / 3) * 9 + 3
  doc.setFontSize(10); doc.text('2. Employee details', L, y); y += 5
  const cols: [string, number, 'left' | 'right'][] = [
    ['A Surname', 42, 'left'], ['B Initials', 16, 'left'], ['C ID number', 32, 'left'], ['D Gross pay for the month (R)', 34, 'right'],
    ['E Hours worked', 18, 'right'], ['F Start date', 22, 'left'], ['G Last day', 22, 'left'], ['H Reason', 22, 'left'], ['I Contributor', 22, 'left'], ['J Reason', 20, 'left'],
  ]
  const header = () => {
    doc.setFillColor(219, 234, 254); doc.rect(L, y - 4, R - L, 6, 'F')
    doc.setFont('helvetica', 'bold'); doc.setFontSize(7.5); doc.setTextColor(15, 23, 42)
    let x = L + 1
    for (const [h, w, a] of cols) { doc.text(h, a === 'right' ? x + w - 2 : x, y, { align: a }); x += w }
    y += 5
  }
  header()
  doc.setFont('helvetica', 'normal'); doc.setFontSize(8)
  for (const r of rows) {
    if (y > 185) { doc.addPage(); y = 16; header(); doc.setFont('helvetica', 'normal'); doc.setFontSize(8) }
    const vals = [r.surname, r.initials, r.idNumber, money(r.gross), String(r.hours), ymd(r.started), ymd(r.ended), r.reason ? String(r.reason) : '', r.contributor ? 'Yes' : 'No', r.nonContributorReason ? String(r.nonContributorReason) : '']
    let x = L + 1
    cols.forEach(([, w, a], i) => { doc.text(doc.splitTextToSize(vals[i], w - 2)[0] ?? '', a === 'right' ? x + w - 2 : x, y, { align: a }); x += w })
    doc.setDrawColor(226, 232, 240); doc.line(L, y + 1.5, R, y + 1.5)
    y += 5.5
  }
  y += 4
  if (y > 170) { doc.addPage(); y = 20 }
  doc.setFontSize(7); doc.setTextColor(71, 85, 105)
  doc.text(doc.splitTextToSize(`H Reason codes: ${UI19_TERMINATION_CODES.map(([c, t]) => `${c} ${t}`).join('; ')}.`, R - L), L, y); y += 7
  doc.text(doc.splitTextToSize(`J Non-contributor codes: ${UI19_NON_CONTRIBUTOR.map(([c, t]) => `${c} ${t}`).join('; ')}.`, R - L), L, y); y += 9
  doc.setFontSize(8.5); doc.setTextColor(15, 23, 42)
  doc.text(`I, ${employer.authorisedPerson || '______________________'}, declare that the above information is true and correct. I understand that it is an offence to make a false statement.`, L, y); y += 12
  doc.line(L, y, L + 70, y); doc.line(L + 100, y, L + 150, y)
  doc.text('Employer\'s signature', L, y + 4); doc.text('Date', L + 100, y + 4)
  return doc
}
