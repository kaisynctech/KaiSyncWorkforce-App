/**
 * When the extra earnings lines on a payslip change (leave paid out, notice pay, an income line typed by HR),
 * PAYE and UIF are worked out again, unless a person typed their own figure (30 Dec 2026).
 *
 * "Automatic" means the PAYE on the payslip is the SARS figure for the lines as they were before the change.
 */
import { calculateMonthlyPaye, type PayeAllowances, type TaxYearTable } from './sars-paye'
import { annualPayments } from './final-pay'
import { backPayOf, payeWithBackPay } from './back-pay'
import { payeBaseWith, uifBaseWith, type PayItems } from './pay-items'
import { autoUif, taxablePay } from './slip-tax'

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
}

const cents = (n: number) => Math.round(n * 100) / 100
const sum = (lines: ExtraLine[]) => cents(lines.reduce((t, l) => t + Math.max(0, Number(l.amount) || 0), 0))

function payeFor(i: RetaxInput, earnings: ExtraLine[]) {
  const gross = cents(i.regular + i.overtime + i.bonus + i.incentive + i.refund + sum(earnings))
  const taxable = taxablePay(gross, i.unpaidLeave)
  const base = payeBaseWith(taxable, i.payItems) + (i.benefitTaxable ?? 0)
  const paye = payeWithBackPay(base, annualPayments(i.bonus, earnings), backPayOf(earnings),
    (pay, bonus) => calculateMonthlyPaye(pay, i.dateOfBirth, null, i.allowances, { table: i.table, bonus }))
  return { gross, taxable, paye }
}

export function retaxForEarnings(i: RetaxInput): { paye: number; uif: number } {
  const before = payeFor(i, i.oldEarnings)
  const after = payeFor(i, i.newEarnings)
  const paye = Math.abs(i.paye - before.paye) < 0.05 ? after.paye : i.paye
  const uif = autoUif(i.uif, {
    gross: after.gross,
    taxable: uifBaseWith(after.taxable, i.payItems) + (i.benefitTaxable ?? 0),
    ratePercent: i.uifRatePercent,
    ceiling: i.uifCeiling,
    fixed: i.uifFixed,
    exempt: i.uifExempt,
    previousTaxables: [uifBaseWith(before.taxable, i.payItems) + (i.benefitTaxable ?? 0), before.taxable, i.regular],
  })
  return { paye, uif }
}

/** True when the two sets of extra earnings lines differ in what they pay. */
export function earningsChanged(a: ExtraLine[], b: ExtraLine[]): boolean {
  const key = (lines: ExtraLine[]) => lines.map(l => `${l.id}:${cents(Number(l.amount) || 0)}`).sort().join('|')
  return key(a) !== key(b)
}
