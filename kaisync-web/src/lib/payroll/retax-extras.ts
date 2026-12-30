/**
 * When the extra earnings lines on a payslip change (leave paid out, notice pay, an income line typed by HR),
 * PAYE and UIF are worked out again, unless a person typed their own figure (30 Dec 2026).
 *
 * "Automatic" means the PAYE on the payslip is the SARS figure for the lines as they were before the change.
 */
import { calculateMonthlyPaye, type PayeAllowances, type TaxYearTable } from './sars-paye'
import { annualPayments } from './final-pay'
import { backPayOf, notUifPay, payeWithBackPay } from './back-pay'
import { payeBaseWith, uifBaseWith, type PayItems } from './pay-items'
import { autoUif, taxablePay, uifFor } from './slip-tax'

type ExtraLine = { id: string; label: string; amount: number }

export type RetaxInput = {
  /** Fixed lines of the payslip, in rand. */
  regular: number
  overtime: number
  bonus: number
  incentive: number
  refund: number
  unpaidLeave: number
  /** PAYE and UIF now on the payslip. */
  paye: number
  uif: number
  oldEarnings: ExtraLine[]
  newEarnings: ExtraLine[]
  payItems: PayItems | null
  table: TaxYearTable
  dateOfBirth: string | null
  allowances?: PayeAllowances
  uifRatePercent: number
  uifCeiling: number
  uifFixed: number
  uifExempt: boolean
  /** Taxed part of company contributions and fringe benefits on the payslip (30 Dec 2026). */
  benefitTaxable?: number
  /**
   * The fixed lines as they were before this change, when a person changed the salary, bonus, incentive or refund
   * line (31 Dec 2026). Before, typing a bonus left PAYE as it was.
   */
  before?: FixedLines
}

export type FixedLines = { regular: number; overtime: number; bonus: number; incentive: number; refund: number; unpaidLeave: number }

const cents = (n: number) => Math.round(n * 100) / 100
const sum = (lines: ExtraLine[]) => cents(lines.reduce((t, l) => t + Math.max(0, Number(l.amount) || 0), 0))

function payeFor(i: RetaxInput, earnings: ExtraLine[], f: FixedLines = i) {
  const gross = cents(f.regular + f.overtime + f.bonus + f.incentive + f.refund + sum(earnings))
  const taxable = taxablePay(gross, f.unpaidLeave)
  const base = payeBaseWith(taxable, i.payItems) + (i.benefitTaxable ?? 0)
  const paye = payeWithBackPay(base, annualPayments(f.bonus, earnings), backPayOf(earnings),
    (pay, bonus) => calculateMonthlyPaye(pay, i.dateOfBirth, null, i.allowances, { table: i.table, bonus }))
  return { gross, taxable, paye }
}

export function retaxForEarnings(i: RetaxInput): { paye: number; uif: number } {
  const before = payeFor(i, i.oldEarnings, i.before ?? i)
  const after = payeFor(i, i.newEarnings)
  const paye = Math.abs(i.paye - before.paye) < 0.05 ? after.paye : i.paye
  const uif = autoUif(i.uif, {
    gross: after.gross,
    // Severance and lump sums on leaving are not UIF pay (31 Dec 2026).
    taxable: Math.max(0, uifBaseWith(after.taxable, i.payItems) + (i.benefitTaxable ?? 0) - notUifPay(i.newEarnings)),
    ratePercent: i.uifRatePercent,
    ceiling: i.uifCeiling,
    fixed: i.uifFixed,
    exempt: i.uifExempt,
    previousTaxables: [Math.max(0, uifBaseWith(before.taxable, i.payItems) + (i.benefitTaxable ?? 0) - notUifPay(i.oldEarnings)), before.taxable, i.before?.regular ?? i.regular],
  })
  return { paye, uif }
}

/**
 * PAYE and UIF the SARS way for the payslip's lines (newEarnings), ignoring what is on the payslip now: used to work out
 * a bonus paid in hand (31 Dec 2026). A fixed UIF or an exempt person is kept.
 */
export function sarsTaxFor(i: RetaxInput): { paye: number; uif: number } {
  const t = payeFor(i, i.newEarnings)
  const uif = i.uifExempt ? 0 : i.uifFixed > 0 ? cents(i.uifFixed)
    : uifFor(Math.max(0, uifBaseWith(t.taxable, i.payItems) + (i.benefitTaxable ?? 0) - notUifPay(i.newEarnings)), i.uifRatePercent, i.uifCeiling)
  return { paye: t.paye, uif }
}

/** True when a person changed one of the fixed earnings lines (salary, overtime, bonus, incentive, refund, unpaid leave). */
export function fixedLinesChanged(a: FixedLines, b: FixedLines): boolean {
  return (['regular', 'overtime', 'bonus', 'incentive', 'refund', 'unpaidLeave'] as const).some(k => Math.abs(cents(a[k]) - cents(b[k])) >= 0.005)
}

/** True when the two sets of extra earnings lines differ in what they pay. */
export function earningsChanged(a: ExtraLine[], b: ExtraLine[]): boolean {
  const key = (lines: ExtraLine[]) => lines.map(l => `${l.id}:${cents(Number(l.amount) || 0)}`).sort().join('|')
  return key(a) !== key(b)
}
