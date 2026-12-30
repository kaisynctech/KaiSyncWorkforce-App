/**
 * AUTO-SYNCED from kaisync-web — do not edit by hand.
 * Source: kaisync-web/src/lib/payroll/back-pay.ts
 * Regenerate: node scripts/sync-payroll-shared.mjs
 */

/**
 * Back pay (30 Dec 2026): a pay increase recorded with a "counts from" date in the past is paid for the months that were
 * already approved at the old rate. Shared by the payslip screen and the payroll-generate edge function.
 *
 * SARS (Guide for Employers in respect of Employees' Tax 2027, "Backdated (antedated) salaries"):
 * - Back pay for months in the current tax year goes on the payslip (IRP5 code 3601, no directive). Employees' tax is the
 *   tax on this month's pay plus, for each back-dated month, the extra monthly tax the increase would have caused
 *   (SARS example: R4 250 + R79 x 5 = R4 645).
 * - Back pay for months in an earlier tax year needs a SARS tax directive (code 3907): shown, never put on the payslip.
 *
 * The payslip line has id 'bp:t<tax in cents>:<YYYY-MM.YYYY-MM...>' so the tax on it and the months it covers travel with
 * the line (payslip lines store only id, label and amount).
 */

export const BACK_PAY_PREFIX = 'bp:'

type Line = { id?: string | null; label?: string | null; amount?: number | null }
const r2 = (n: number) => Math.round(n * 100) / 100

export type BackPayOnSlip = { amount: number; tax: number; months: string[] }

/** Back pay on a payslip: its amount, the employees' tax that goes with it, and the months it covers. */
export function backPayOf(extraEarnings: readonly Line[] | null | undefined): BackPayOnSlip {
  let amount = 0, tax = 0
  const months: string[] = []
  for (const l of extraEarnings ?? []) {
    const m = /^bp:t(\d+):(.+)$/.exec(String(l?.id ?? ''))
    if (!m) continue
    amount += Math.max(0, Number(l.amount) || 0)
    tax += Number(m[1]) / 100
    months.push(...m[2].split('.').filter(x => /^\d{4}-\d{2}$/.test(x)))
  }
  return { amount: r2(amount), tax: r2(tax), months }
}

export function backPayLineId(tax: number, months: string[]): string {
  return `${BACK_PAY_PREFIX}t${Math.max(0, Math.round(tax * 100))}:${months.join('.')}`
}

/**
 * PAYE with back pay: the monthly PAYE (bonus method for annual payments) on the pay without the back pay, plus the tax
 * that goes with the back pay. calc(pay, bonus) is the SARS monthly calculation.
 */
export function payeWithBackPay(base: number, annual: number, bp: BackPayOnSlip, calc: (pay: number, bonus: number) => number): number {
  const b = Math.max(0, base - bp.amount)
  const bonus = Math.min(Math.max(0, annual), b)
  return r2(calc(b - bonus, bonus) + bp.tax)
}

// ---- Working back pay out ----------------------------------------------------------------------------------------

export type HistoryRow = {
  effective_date: string; created_at: string; kind: string | null
  monthly_salary: number | null; hourly_rate: number | null; daily_rate: number | null
  pay_by_hour: boolean | null; pay_basis: string | null
}
export type PastSlip = {
  id: string; period_start: string; period_end: string; status: string
  approved_at: string | null; created_at: string | null
  regular_pay: number | null; overtime_pay: number | null; gross_pay: number | null
  deductions_breakdown: unknown; payslip_lines: unknown
}
export type BackPayMonth = {
  month: string                 // YYYY-MM
  periodStart: string; periodEnd: string
  taxYear: number               // SARS year of assessment (Mar–Feb), named by the year it ends
  unit: 'month' | 'hour' | 'day'
  oldRate: number; newRate: number
  counted: number               // pay at the old rate the difference is worked on
  taxable: number               // what was taxed that month (gross less unpaid leave)
  backPay: number
  note: string | null           // why a month is not worked out (shown, back pay 0)
}

const effectiveOf = (h: HistoryRow) => (h.kind === 'baseline' ? '0001-01-01' : h.effective_date)
function rateOf(h: HistoryRow): { unit: 'month' | 'hour' | 'day'; amount: number } {
  if (h.pay_by_hour) return h.pay_basis === 'daily' ? { unit: 'day', amount: Number(h.daily_rate) || 0 } : { unit: 'hour', amount: Number(h.hourly_rate) || 0 }
  return { unit: 'month', amount: Number(h.monthly_salary) || 0 }
}
/** The salary-history row that counts on a day (latest "counts from" date, then latest entered), as payroll does. */
function rowAsOf(rows: HistoryRow[], day: string): HistoryRow | null {
  return rows.filter(h => effectiveOf(h) <= day)
    .sort((a, b) => effectiveOf(b).localeCompare(effectiveOf(a)) || (b.created_at ?? '').localeCompare(a.created_at ?? ''))[0] ?? null
}
export function taxYearOf(day: string): number {
  const y = Number(day.slice(0, 4)), m = Number(day.slice(5, 7))
  return m >= 3 ? y + 1 : y
}
const lineSum = (v: unknown, re: RegExp) => Array.isArray(v)
  ? r2((v as { label?: unknown; amount?: unknown }[]).filter(l => re.test(String(l?.label ?? ''))).reduce((t, l) => t + (Number(l?.amount) || 0), 0))
  : 0
const UNPAID = /^(unpaid leave|absent)/i

/**
 * Back pay per earlier approved / paid month: the rate the payslip was approved with (salary history as it was then)
 * against the rate salary history gives now (with changes back-dated since). The difference is worked on what was paid
 * at the old rate: salary or hours pay less unpaid leave, plus overtime when asked (overtime follows the rate unless a
 * person typed their own overtime total).
 */
export function workOutBackPay(o: {
  history: HistoryRow[]; slips: PastSlip[]; beforePeriodStart: string; includeOvertime: boolean
}): BackPayMonth[] {
  const out: BackPayMonth[] = []
  for (const s of o.slips) {
    if (s.period_start >= o.beforePeriodStart || (s.status !== 'approved' && s.status !== 'paid')) continue
    const at = s.approved_at ?? s.created_at ?? ''
    const known = o.history.filter(h => h.kind !== 'change' || (h.created_at ?? '') <= at)
    const was = rowAsOf(known, s.period_end) ?? rowAsOf(o.history.filter(h => h.kind !== 'change'), s.period_end)
    const now = rowAsOf(o.history, s.period_end)
    if (!was || !now) continue
    const a = rateOf(was), b = rateOf(now)
    const month = s.period_start.slice(0, 7)
    const lines = s.payslip_lines && typeof s.payslip_lines === 'object' ? (s.payslip_lines as Record<string, unknown>) : null
    const ownOvertime = typeof lines?.overtimeOwn === 'number'
    const unpaid = lineSum(s.deductions_breakdown, UNPAID)
    const taxable = r2(Math.max(0, (Number(s.gross_pay) || 0) - unpaid))
    const base: BackPayMonth = { month, periodStart: s.period_start, periodEnd: s.period_end, taxYear: taxYearOf(s.period_end), unit: b.unit, oldRate: a.amount, newRate: b.amount, counted: 0, taxable, backPay: 0, note: null }
    if (a.unit === b.unit && a.amount === b.amount) continue
    if (a.unit !== b.unit) { out.push({ ...base, note: `Pay type changed (per ${a.unit} to per ${b.unit}): work this month out by hand` }); continue }
    if (!(a.amount > 0)) { out.push({ ...base, note: 'No rate before: work this month out by hand' }); continue }
    const overtime = o.includeOvertime && !ownOvertime ? Number(s.overtime_pay) || 0 : 0
    const counted = r2(Math.max(0, (Number(s.regular_pay) || 0) - unpaid + overtime))
    const backPay = r2(counted * (b.amount / a.amount - 1))
    out.push({
      ...base, counted, backPay,
      note: backPay < 0 ? 'Pay went down: not taken back automatically'
        : o.includeOvertime && ownOvertime && (Number(s.overtime_pay) || 0) > 0 ? 'Overtime was a typed total: not included' : null,
    })
  }
  return out.sort((x, y) => x.month.localeCompare(y.month))
}

/** Employees' tax on back pay: for each month, the tax on what was taxed plus the back pay less the tax on what was taxed. */
export function backPayTax(months: BackPayMonth[], calcMonthly: (pay: number) => number): number {
  return r2(months.filter(m => m.backPay > 0).reduce((t, m) => t + calcMonthly(m.taxable + m.backPay) - calcMonthly(m.taxable), 0))
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
/** "Back pay (Sep–Nov 2026)" for months in a row, else "Back pay (3 months)". */
export function backPayLabel(months: string[]): string {
  const ms = [...months].sort()
  if (ms.length === 0) return 'Back pay'
  const n = (m: string) => Number(m.slice(0, 4)) * 12 + Number(m.slice(5, 7))
  const inRow = ms.every((m, i) => i === 0 || n(m) === n(ms[i - 1]) + 1)
  const name = (m: string) => MONTHS[Number(m.slice(5, 7)) - 1]
  if (ms.length === 1) return `Back pay (${name(ms[0])} ${ms[0].slice(0, 4)})`
  if (!inRow) return `Back pay (${ms.length} months)`
  const first = ms[0], last = ms[ms.length - 1]
  return first.slice(0, 4) === last.slice(0, 4)
    ? `Back pay (${name(first)}–${name(last)} ${last.slice(0, 4)})`
    : `Back pay (${name(first)} ${first.slice(0, 4)}–${name(last)} ${last.slice(0, 4)})`
}

/** Income lines for one month only (back pay, final pay): left out when next month's payslip starts from this one. */
export function withoutOneMonthLines<T extends Line>(lines: readonly T[] | null | undefined): T[] {
  return (lines ?? []).filter(l => !/^(bp|fp):/.test(String(l?.id ?? '')))
}
