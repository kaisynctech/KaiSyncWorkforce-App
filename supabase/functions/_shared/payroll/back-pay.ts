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
 * - Back pay for months in an earlier tax year needs a SARS tax directive (code 3623 from the 2025 tax year; 3907 before):
 *   HR adds it as a lump sum with the directive (below), with the tax SARS set.
 *
 * The payslip line has id 'bp:t<tax in cents>:<YYYY-MM.YYYY-MM...>' so the tax on it and the months it covers travel with
 * the line (payslip lines store only id, label and amount).
 */

export const BACK_PAY_PREFIX = 'bp:'

type Line = { id?: string | null; label?: string | null; amount?: number | null }
const r2 = (n: number) => Math.round(n * 100) / 100

export type BackPayOnSlip = { amount: number; tax: number; months: string[] }

/**
 * Amounts on a payslip taxed apart from the monthly pay: back pay (the tax that goes with it, the months it covers) and
 * lump sums paid with a SARS tax directive (the tax SARS set, 31 Dec 2026). PAYE leaves them out of the monthly pay and
 * adds their tax.
 */
export function backPayOf(extraEarnings: readonly Line[] | null | undefined): BackPayOnSlip {
  let amount = 0, tax = 0
  const months: string[] = []
  for (const l of extraEarnings ?? []) {
    const ls = parseLumpSumId(l?.id)
    if (ls) { amount += Math.max(0, Number(l.amount) || 0); tax += ls.tax; continue }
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
  audit_log?: unknown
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
    const at = linesWorkedOutAt(s)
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

const LINE_ACTIONS = new Set(['calculated', 'generated', 'refreshed', 'recalculated', 'amounts updated', 'pay items updated'])
/**
 * When a payslip's pay lines were last worked out (its audit trail), so the rate it was paid at is the one salary history
 * held then. Approving does not work the pay out again; without an audit trail, the approval (or creation) time.
 */
export function linesWorkedOutAt(s: Pick<PastSlip, 'audit_log' | 'approved_at' | 'created_at'>): string {
  let last = ''
  if (Array.isArray(s.audit_log)) {
    for (const e of s.audit_log as { action?: unknown; at?: unknown }[]) {
      const at = typeof e?.at === 'string' ? e.at : ''
      if (LINE_ACTIONS.has(String(e?.action ?? '')) && at > last) last = at
    }
  }
  return last || s.approved_at || s.created_at || ''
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

/** Income lines for one month only (back pay, final pay, lump sums): left out when next month's payslip starts from this one. */
export function withoutOneMonthLines<T extends Line>(lines: readonly T[] | null | undefined): T[] {
  return (lines ?? []).filter(l => !/^(bp|fp|ls):/.test(String(l?.id ?? '')))
}

// ---- Lump sums paid with a SARS tax directive (31 Dec 2026) ------------------------------------------------------------
//
// SARS (Guide for codes applicable to employees tax certificates 2027; PAYE Employer Reconciliation BRS v25.3.0):
// - 3901 severance benefit: retrenchment (reduction of staff or the employer closed), age 55 or older, or ill health.
//   Employees' tax on it goes in 4115 ("PAYE on retirement lump sum and severance benefits").
// - 3907 other lump sums: e.g. a lump sum on leaving that is not a severance benefit. Tax in 4102.
// - 3623 back pay ("antedated salary") for earlier tax years, e.g. from a settlement, arbitration award or court order
//   (from the 2025 tax year; before that it went under 3907). Tax in 4102.
// Each needs a directive: the certificate gives its number (3230), date issued (3231), income code (3232) and amount
// (3233). The employer withholds exactly the tax on the directive (Fourth Schedule par 9(3)).
// 3901 and 3907 are amounts under par (d) of "gross income", so they are not UIF remuneration (UIC Act s1) and not
// leviable for SDL (SDL Act s3(4)(c)). 3623 is salary for services and stays in UIF.
//
// The payslip line has id 'ls:<code>:t<tax in cents>:<directive number>:<date issued YYYYMMDD>'.

export const LUMP_SUM_PREFIX = 'ls:'
export const LUMP_SUM_CODES = ['3901', '3907', '3623'] as const
export type LumpSumCode = typeof LUMP_SUM_CODES[number]
export const LUMP_SUM_NAME: Record<LumpSumCode, string> = {
  '3901': 'Severance benefit',
  '3907': 'Lump sum on leaving',
  '3623': 'Back pay for earlier tax years',
}
/** Lump sums that are not UIF remuneration nor leviable for SDL (par (d) of "gross income"). */
const NOT_UIF: ReadonlySet<string> = new Set(['3901', '3907'])

export type LumpSum = { code: LumpSumCode; tax: number; directive: string; issued: string }

/** SARS directive numbers: letters and digits, at most 15. */
export const cleanDirective = (v: unknown) => String(v ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 15)

export function lumpSumLineId(o: { code: LumpSumCode; tax: number; directive: string; issued: string }): string {
  return `${LUMP_SUM_PREFIX}${o.code}:t${Math.max(0, Math.round(o.tax * 100))}:${cleanDirective(o.directive)}:${o.issued.replace(/-/g, '')}`
}

export function parseLumpSumId(id: unknown): LumpSum | null {
  const m = /^ls:(\d{4}):t(\d+):([A-Z0-9]{1,15}):(\d{8})$/.exec(String(id ?? ''))
  if (!m || !(LUMP_SUM_CODES as readonly string[]).includes(m[1])) return null
  return { code: m[1] as LumpSumCode, tax: Number(m[2]) / 100, directive: m[3], issued: `${m[4].slice(0, 4)}-${m[4].slice(4, 6)}-${m[4].slice(6, 8)}` }
}

/** The lump sums on a payslip, with their amounts. */
export function lumpSumsOf(extraEarnings: readonly Line[] | null | undefined): (LumpSum & { amount: number; label: string })[] {
  const out: (LumpSum & { amount: number; label: string })[] = []
  for (const l of extraEarnings ?? []) {
    const ls = parseLumpSumId(l?.id)
    if (ls) out.push({ ...ls, amount: r2(Math.max(0, Number(l.amount) || 0)), label: String(l.label ?? '') })
  }
  return out
}

/** Part of the pay that is not UIF remuneration (and not leviable for SDL): severance and lump sums on leaving. */
export function notUifPay(extraEarnings: readonly Line[] | null | undefined): number {
  return r2(lumpSumsOf(extraEarnings).filter(l => NOT_UIF.has(l.code)).reduce((t, l) => t + l.amount, 0))
}

// ---- Salary lines left at an old rate --------------------------------------------------------------------------------

type RateHistory = { effective_date: string; created_at?: string | null; kind?: string | null; monthly_salary: number; hourly_rate: number; daily_rate: number }
type RateField = 'monthly_salary' | 'hourly_rate' | 'daily_rate'
const fieldFor = (basis: string | null | undefined): RateField => {
  const b = String(basis ?? '').toLowerCase()
  return b.includes('hour') ? 'hourly_rate' : b.includes('day') || b.includes('daily') ? 'daily_rate' : 'monthly_salary'
}
function rateAsOf(rows: RateHistory[], day: string, field: RateField, fallback: number): number {
  const eff = (h: RateHistory) => (h.kind === 'baseline' ? '0001-01-01' : h.effective_date)
  const row = rows.filter(h => eff(h) <= day).sort((a, b) => eff(b).localeCompare(eff(a)) || (b.created_at ?? '').localeCompare(a.created_at ?? ''))[0]
  return row ? Number(row[field]) || 0 : fallback
}

/**
 * A pending payslip's saved salary line that is just the engine's figure at an earlier rate from salary history (the pay
 * changed after the payslip was worked out): it follows the new rate. A line a person typed does not fit an earlier rate
 * and is kept. Returns the old and new rate, or null.
 */
export function staleSalaryLine(o: {
  savedRegular: number; engineRegular: number; basis: string | null | undefined
  history: RateHistory[]; periodEnd: string; currentFallback: number
}): { oldRate: number; newRate: number } | null {
  const field = fieldFor(o.basis)
  const now = rateAsOf(o.history, o.periodEnd, field, o.currentFallback)
  if (!(now > 0) || !(o.engineRegular > 0) || Math.abs(o.savedRegular - o.engineRegular) < 0.01) return null
  for (const r of new Set(o.history.map(h => Number(h[field]) || 0))) {
    if (r > 0 && r !== now && Math.abs(o.savedRegular - o.engineRegular * r / now) < 0.05) return { oldRate: r, newRate: now }
  }
  return null
}

/** The rate salary history gives now and the one it gave when the payslip was worked out, when they differ. */
export function rateChangedSince(o: { history: RateHistory[]; periodEnd: string; basis: string | null | undefined; linesAt: string }): { was: number; now: number } | null {
  const field = fieldFor(o.basis)
  const known = o.history.filter(h => h.kind !== 'change' || (h.created_at ?? '') <= o.linesAt)
  const was = rateAsOf(known, o.periodEnd, field, 0), now = rateAsOf(o.history, o.periodEnd, field, 0)
  return was > 0 && now > 0 && was !== now ? { was, now } : null
}
