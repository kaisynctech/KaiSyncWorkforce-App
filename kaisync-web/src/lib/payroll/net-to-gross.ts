/**
 * Net to gross (31 Dec 2026): the gross salary, or the bonus, that leaves a take-home amount HR asks for.
 *
 * There is no formula for this in the SARS tables, so the gross is found by trying amounts to the cent
 * (the smallest gross whose take-home is at least the amount asked for). PAYE and UIF are worked out with the
 * same code as the payslips: SARS tables of the tax year, rebates by age, the person's own retirement fund and
 * medical aid (deduction and credits), company contributions and fringe benefits, and the UIF limit.
 */
import { calculateMonthlyPaye, type TaxYearTable } from './sars-paye'
import { allowancesWithBenefits, benefitsForPeriod, type BenefitRow } from './benefits'
import { uifFor } from './slip-tax'

const r2 = (n: number) => Math.round(n * 100) / 100
const num = (v: unknown) => { const n = Number(v); return Number.isFinite(n) ? n : 0 }

/** Largest amount the solver looks at (R10 million a month). */
export const NET_TO_GROSS_MAX = 10_000_000

/**
 * The smallest amount x (in cents) with takeHome(x) >= target. takeHome must grow with x (PAYE and UIF never take
 * all of an extra rand). Returns null when no amount up to the maximum gives the target.
 */
export function solveForTakeHome(target: number, takeHome: (x: number) => number, max = NET_TO_GROSS_MAX): number | null {
  const want = r2(target)
  if (!(want > 0)) return 0
  let lo = 0
  let hi = Math.max(1, want)
  while (takeHome(hi) < want - 0.004) {
    lo = hi
    hi *= 2
    if (hi > max) { hi = max; if (takeHome(hi) < want - 0.004) return null; break }
  }
  let a = Math.round(lo * 100)
  let b = Math.round(hi * 100)
  while (b - a > 1) {
    const m = Math.floor((a + b) / 2)
    if (takeHome(m / 100) >= want - 0.004) b = m
    else a = m
  }
  return takeHome(a / 100) >= want - 0.004 ? a / 100 : b / 100
}

export type SalaryContext = {
  table: TaxYearTable
  dateOfBirth?: string | null
  /** The person's own monthly deductions (they come off take-home pay). */
  ownPension: number
  ownMedicalAid: number
  medicalAidDependants: number
  union: number
  /** Other fixed monthly deductions HR wants to allow for (loan, garnishee...). */
  other: number
  /** Company contributions and fringe benefits that run in the month (percentages follow the salary). */
  benefitRows: readonly BenefitRow[]
  periodStart: string
  periodEnd: string
  uifRatePercent: number
  uifCeiling: number
  uifExempt: boolean
  /** A fixed UIF amount set on the person (0 = worked out). */
  uifFixed: number
  /** Tax directive rate (%), when the person has one. */
  directiveRatePercent?: number | null
  /** A fixed PAYE amount set on the person (0 = worked out). */
  payeFixed?: number
}

export type SalaryBreakdown = {
  gross: number
  benefitsTaxable: number
  paye: number
  uif: number
  ownDeductions: number
  other: number
  takeHome: number
}

/** Take-home pay on a monthly salary, the way a payslip works it out. */
export function takeHomeFromSalary(gross: number, c: SalaryContext): SalaryBreakdown {
  const g = r2(Math.max(0, gross))
  const b = benefitsForPeriod(c.benefitRows, c.periodStart, c.periodEnd, g)
  const allowances = allowancesWithBenefits({
    retirementFundMonthly: num(c.ownPension), medicalAidMonthly: num(c.ownMedicalAid), medicalAidDependants: num(c.medicalAidDependants),
  }, b)
  const taxable = r2(g + b.totals.taxable)
  const paye = num(c.payeFixed) > 0 ? r2(num(c.payeFixed))
    : calculateMonthlyPaye(taxable, c.dateOfBirth ?? null, c.directiveRatePercent ?? null, allowances, { table: c.table })
  const uif = c.uifExempt ? 0 : c.uifFixed > 0 ? r2(c.uifFixed) : uifFor(taxable, c.uifRatePercent, c.uifCeiling)
  const ownDeductions = r2(num(c.ownPension) + num(c.ownMedicalAid) + num(c.union))
  const other = r2(num(c.other))
  return { gross: g, benefitsTaxable: b.totals.taxable, paye, uif, ownDeductions, other, takeHome: r2(g - paye - uif - ownDeductions - other) }
}

/** The monthly salary that leaves the take-home asked for; null when it cannot be reached. */
export function salaryForTakeHome(takeHome: number, c: SalaryContext): SalaryBreakdown | null {
  const gross = solveForTakeHome(takeHome, g => takeHomeFromSalary(g, c).takeHome)
  return gross == null ? null : takeHomeFromSalary(gross, c)
}

export type BonusBreakdown = { bonus: number; paye: number; uif: number; takeHome: number }

/**
 * The bonus that leaves the take-home asked for on a payslip. taxWithBonus gives the payslip's PAYE and UIF with a
 * bonus of that size (everything else on the payslip stays as it is); the take-home of the bonus is the bonus less the
 * PAYE and UIF it adds.
 */
export function bonusForTakeHome(takeHome: number, taxWithBonus: (bonus: number) => { paye: number; uif: number }): BonusBreakdown | null {
  const none = taxWithBonus(0)
  const of = (bonus: number): BonusBreakdown => {
    const t = taxWithBonus(bonus)
    const paye = r2(t.paye - none.paye)
    const uif = r2(t.uif - none.uif)
    return { bonus: r2(bonus), paye, uif, takeHome: r2(bonus - paye - uif) }
  }
  const bonus = solveForTakeHome(takeHome, x => of(x).takeHome)
  return bonus == null ? null : of(bonus)
}
