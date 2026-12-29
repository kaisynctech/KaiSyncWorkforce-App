/**
 * Payroll › SARS (23 Dec 2026): EMP201 totals for a month, when it is due, and what to fix before filing.
 * Amounts come from each payslip's SARS columns (PAYE and UIF are the deduction lines on the payslip;
 * employer UIF matches the employee's; SDL and ETI are worked out per payslip). Lines typed on a payslip that HR
 * confirmed as SARS code 4102 (e.g. PAYE missed last month, deducted now) are PAYE too (29 Dec 2026).
 */
import { lineKey, suggestCode } from '@/lib/sars-codes'

export type SarsSlip = {
  id: string
  employee_id: string
  status: string
  period_start: string
  period_end: string
  gross_pay: number | null
  paye_amount: number | string | null
  uif_employee: number | string | null
  uif_employer: number | string | null
  sdl_amount: number | string | null
  eti_amount: number | string | null
  payslip_lines?: unknown
}

/** The company's confirmed SARS codes for typed deduction lines (key = lineKey(label)). */
export type TypedCodes = { deductions: Record<string, string> }

export type TypedPayeLine = { label: string; amount: number; confirmed: boolean }

/** Typed deduction lines on a payslip that are, or look like, PAYE (SARS code 4102). */
export function typedPayeLines(slip: Pick<SarsSlip, 'payslip_lines'>, codes: TypedCodes | null | undefined): TypedPayeLine[] {
  const lines = slip.payslip_lines && typeof slip.payslip_lines === 'object' ? (slip.payslip_lines as Record<string, unknown>).extraDeductions : null
  if (!Array.isArray(lines)) return []
  const out: TypedPayeLine[] = []
  for (const l of lines as { label?: unknown; amount?: unknown }[]) {
    const label = String(l?.label ?? '').trim()
    const amount = Number(l?.amount ?? 0)
    if (!label || !Number.isFinite(amount) || amount <= 0) continue
    const saved = codes?.deductions?.[lineKey(label)]
    if (saved === '4102') out.push({ label, amount, confirmed: true })
    else if (!saved && suggestCode('deduction', label) === '4102') out.push({ label, amount, confirmed: false })
  }
  return out
}

/** PAYE on one payslip: its PAYE line plus typed lines confirmed as 4102. */
export function slipPaye(slip: SarsSlip, codes: TypedCodes | null | undefined): number {
  return r2(n(slip.paye_amount) + typedPayeLines(slip, codes).filter(l => l.confirmed).reduce((t, l) => t + l.amount, 0))
}

export type Emp201Totals = {
  paye: number
  sdl: number
  uifEmployee: number
  uifEmployer: number
  uif: number
  eti: number
  due: number
  gross: number
  count: number
  pending: number
}

const n = (v: unknown) => { const x = Number(v ?? 0); return Number.isFinite(x) ? x : 0 }
const r2 = (v: number) => Math.round(v * 100) / 100

/** Approved and paid payslips count; pending ones are counted separately; rejected ones are left out. */
export function emp201Totals(slips: SarsSlip[], codes?: TypedCodes | null): Emp201Totals {
  const done = slips.filter(s => s.status === 'approved' || s.status === 'paid')
  const sum = (k: keyof SarsSlip) => r2(done.reduce((t, s) => t + n(s[k]), 0))
  const paye = r2(done.reduce((t, s) => t + slipPaye(s, codes), 0)), sdl = sum('sdl_amount'), uifEmployee = sum('uif_employee'), uifEmployer = sum('uif_employer'), eti = sum('eti_amount')
  const uif = r2(uifEmployee + uifEmployer)
  return {
    paye, sdl, uifEmployee, uifEmployer, uif, eti,
    due: r2(Math.max(0, paye + sdl + uif - eti)),
    gross: sum('gross_pay'),
    count: done.length,
    pending: slips.filter(s => s.status === 'pending').length,
  }
}

/** EMP201 is due on the 7th of the next month; on a weekend, the last weekday before it. */
export function emp201DueDate(periodEnd: string): string {
  const [y, m] = periodEnd.slice(0, 7).split('-').map(Number)
  const d = new Date(Date.UTC(m === 12 ? y + 1 : y, m === 12 ? 0 : m, 7))
  const wd = d.getUTCDay()
  if (wd === 6) d.setUTCDate(6)
  if (wd === 0) d.setUTCDate(5)
  return d.toISOString().slice(0, 10)
}

/**
 * Status of one EMP201 month. Filed: compares the amount recorded as filed with what the approved and
 * paid payslips add up to now (a change of 1 cent or more shows as changed). Not filed: due or overdue.
 */
export type FilingStatus =
  | { kind: 'filed' }
  | { kind: 'changed'; diff: number }
  | { kind: 'overdue'; dueDate: string }
  | { kind: 'due'; dueDate: string }

export function filingStatus(o: { dueNow: number; filedTotal: number | null; dueDate: string; today: string }): FilingStatus {
  if (o.filedTotal !== null) {
    const diff = Math.round((o.dueNow - o.filedTotal) * 100) / 100
    return Math.abs(diff) >= 0.01 ? { kind: 'changed', diff } : { kind: 'filed' }
  }
  return o.today > o.dueDate ? { kind: 'overdue', dueDate: o.dueDate } : { kind: 'due', dueDate: o.dueDate }
}

/** SA tax year (March to February) that a date falls in, e.g. 2026-12-01 → { year: 2027, start: 2026-03-01, end: 2027-02-28 }. */
export function sarsTaxYear(date: string): { year: number; start: string; end: string } {
  const y = Number(date.slice(0, 4)), m = Number(date.slice(5, 7))
  const year = m >= 3 ? y + 1 : y
  const dim = new Date(Date.UTC(year, 2, 0)).getUTCDate()
  return { year, start: `${year - 1}-03-01`, end: `${year}-02-${String(dim).padStart(2, '0')}` }
}

/** The twelve month starts of a tax year, March first. */
export function taxYearMonths(year: number): string[] {
  return Array.from({ length: 12 }, (_, i) => {
    const m = ((i + 2) % 12) + 1
    const y = m >= 3 ? year - 1 : year
    return `${y}-${String(m).padStart(2, '0')}-01`
  })
}

export type ReadinessPerson = {
  id: string
  name: string
  tax_number?: string | null
  id_number?: string | null
  address?: string | null
  worker_type?: string | null
}

export type ReadinessIssue = { key: string; level: 'bad' | 'warn'; title: string; detail: string; people?: string[] }

const blank = (v: string | null | undefined) => !v || !String(v).trim()

export function sarsReadiness(o: {
  sdlRegistered: boolean
  payeReference: string
  uifReference: string
  sdlReference: string
  /** Average monthly gross over the months KaiSync has this tax year. */
  averageMonthlyGross: number
  people: ReadinessPerson[]
}): ReadinessIssue[] {
  const out: ReadinessIssue[] = []
  const yearly = o.averageMonthlyGross * 12
  if (!o.sdlRegistered && yearly > 500000) {
    out.push({
      key: 'sdl', level: 'bad',
      title: `SDL is off, but your pay is about R${Math.round(o.averageMonthlyGross).toLocaleString('en-ZA')} a month`,
      detail: `Companies paying more than R500 000 a year must pay SDL (1% of pay). A month would be about R${Math.round(o.averageMonthlyGross * 0.01).toLocaleString('en-ZA')}. Turn on SDL in Payroll settings, or confirm with SARS that you are exempt.`,
    })
  }
  const missingRefs = [
    blank(o.payeReference) ? 'PAYE' : null,
    blank(o.uifReference) ? 'UIF' : null,
    o.sdlRegistered && blank(o.sdlReference) ? 'SDL' : null,
  ].filter((x): x is string => Boolean(x))
  if (missingRefs.length > 0) {
    out.push({
      key: 'refs', level: 'bad',
      title: `No ${missingRefs.join(', ').replace(/, ([^,]*)$/, ' or $1')} reference number`,
      detail: 'Needed on the EMP201 and every IRP5. Add them in Payroll settings.',
    })
  }
  const staff = o.people.filter(p => !['contractor', 'subcontractor'].includes(String(p.worker_type ?? '').toLowerCase()))
  const noTax = staff.filter(p => blank(p.tax_number)).map(p => p.name)
  if (noTax.length > 0) {
    out.push({ key: 'tax', level: 'warn', title: `${noTax.length} ${noTax.length === 1 ? 'person has' : 'people have'} no income tax number`, detail: 'Needed on IRP5 certificates by April 2027.', people: noTax })
  }
  const noId = staff.filter(p => blank(p.id_number)).map(p => p.name)
  const noAddress = staff.filter(p => blank(p.address)).map(p => p.name)
  if (noId.length > 0 || noAddress.length > 0) {
    const parts = [
      noId.length > 0 ? `${noId.length} ${noId.length === 1 ? 'person has' : 'people have'} no ID number` : null,
      noAddress.length > 0 ? `${noAddress.length} ${noAddress.length === 1 ? 'has' : 'have'} no address` : null,
    ].filter(Boolean)
    out.push({
      key: 'id', level: 'warn', title: parts.join(' · '), detail: 'Needed on IRP5 certificates.',
      people: [...new Set([...noId.map(x => `${x} (ID)`), ...noAddress.map(x => `${x} (address)`)])],
    })
  }
  return out
}
