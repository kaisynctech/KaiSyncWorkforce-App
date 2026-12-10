/**
 * AUTO-SYNCED from kaisync-web — do not edit by hand.
 * Source: kaisync-web/src/lib/payroll/sars-paye.ts
 * Regenerate: node scripts/sync-payroll-shared.mjs
 */

/**
 * SARS PAYE by tax year. The figures live in the database (payroll_tax_years, one row per tax year)
 * so a new year is added without a code change; the two years below are a built-in copy used when
 * the table can't be read. Sources: SARS rates of tax for individuals, medical tax credit rates,
 * Budget 2026 FAQ (checked 10 Dec 2026).
 *
 * Monthly PAYE: the month's regular pay is annualised (x12), taxed on the brackets, less the age
 * rebates for the employee's age at the END of the tax year, divided by 12, less the medical credit.
 * A bonus (annual payment) is taxed separately the SARS way: tax on (a year of regular pay + the bonus)
 * minus tax on a year of regular pay. It used to be added to the month and annualised, which taxed it
 * as if it were paid every month.
 */

type Bracket = { upTo: number | null; base: number; rate: number }

export type TaxYearTable = {
  /** 2027 = 1 March 2026 to 28 February 2027. */
  taxYear: number
  startsOn: string
  endsOn: string
  brackets: Bracket[]
  rebatePrimary: number
  rebateSecondary: number
  rebateTertiary: number
  medicalCreditMain: number
  medicalCreditFirstDependant: number
  medicalCreditOtherDependant: number
  retirementRate: number
  retirementCapAnnual: number
}

export const BUILTIN_TAX_YEARS: TaxYearTable[] = [
  {
    taxYear: 2026, startsOn: '2025-03-01', endsOn: '2026-02-28',
    brackets: [
      { upTo: 237_100, base: 0, rate: 0.18 },
      { upTo: 370_500, base: 42_678, rate: 0.26 },
      { upTo: 512_800, base: 77_362, rate: 0.31 },
      { upTo: 673_000, base: 121_475, rate: 0.36 },
      { upTo: 857_900, base: 179_147, rate: 0.39 },
      { upTo: 1_817_000, base: 251_258, rate: 0.41 },
      { upTo: null, base: 644_489, rate: 0.45 },
    ],
    rebatePrimary: 17_235, rebateSecondary: 9_444, rebateTertiary: 3_145,
    medicalCreditMain: 364, medicalCreditFirstDependant: 364, medicalCreditOtherDependant: 246,
    retirementRate: 0.275, retirementCapAnnual: 350_000,
  },
  {
    taxYear: 2027, startsOn: '2026-03-01', endsOn: '2027-02-28',
    brackets: [
      { upTo: 245_100, base: 0, rate: 0.18 },
      { upTo: 383_100, base: 44_118, rate: 0.26 },
      { upTo: 530_200, base: 79_998, rate: 0.31 },
      { upTo: 695_800, base: 125_599, rate: 0.36 },
      { upTo: 887_000, base: 185_215, rate: 0.39 },
      { upTo: 1_878_600, base: 259_783, rate: 0.41 },
      { upTo: null, base: 666_339, rate: 0.45 },
    ],
    rebatePrimary: 17_820, rebateSecondary: 9_765, rebateTertiary: 3_249,
    medicalCreditMain: 376, medicalCreditFirstDependant: 376, medicalCreditOtherDependant: 254,
    retirementRate: 0.275, retirementCapAnnual: 430_000,
  },
]

/** A payroll_tax_years row (database column names) as a table. */
export function taxYearFromRow(row: Record<string, unknown>): TaxYearTable | null {
  const n = (k: string) => Number(row[k])
  const raw = Array.isArray(row.brackets) ? (row.brackets as Record<string, unknown>[]) : null
  if (!raw || !row.tax_year) return null
  return {
    taxYear: n('tax_year'),
    startsOn: String(row.starts_on),
    endsOn: String(row.ends_on),
    brackets: raw.map(b => ({ upTo: b.up_to == null ? null : Number(b.up_to), base: Number(b.base), rate: Number(b.rate) })),
    rebatePrimary: n('rebate_primary'),
    rebateSecondary: n('rebate_secondary'),
    rebateTertiary: n('rebate_tertiary'),
    medicalCreditMain: n('medical_credit_main'),
    medicalCreditFirstDependant: n('medical_credit_first_dependant'),
    medicalCreditOtherDependant: n('medical_credit_other_dependant'),
    retirementRate: n('retirement_rate'),
    retirementCapAnnual: n('retirement_cap_annual'),
  }
}

/** The tax year that contains the day; if SARS has not published a newer year yet, the latest before it. */
export function taxTableFor(day?: string | null, tables?: TaxYearTable[] | null): TaxYearTable {
  const list = tables && tables.length > 0 ? tables : BUILTIN_TAX_YEARS
  const d = (day ?? new Date().toISOString()).slice(0, 10)
  const sorted = [...list].sort((a, b) => b.taxYear - a.taxYear)
  return sorted.find(t => t.startsOn <= d && d <= t.endsOn)
    ?? sorted.find(t => t.startsOn <= d)
    ?? sorted[sorted.length - 1]
}

function round2(n: number): number {
  return Math.round((n + Number.EPSILON) * 100) / 100
}

export function calculateAnnualTax(annualTaxable: number, table: TaxYearTable = taxTableFor()): number {
  if (annualTaxable <= 0) return 0
  let prevLimit = 0
  for (const { upTo, base, rate } of table.brackets) {
    if (upTo == null || annualTaxable <= upTo) return base + (annualTaxable - prevLimit) * rate
    prevLimit = upTo
  }
  return 0
}

/** Age on the last day of the tax year (SARS uses this for the 65+ and 75+ rebates). */
function ageAtYearEnd(dateOfBirth: string, table: TaxYearTable): number | null {
  const y = Number(dateOfBirth.slice(0, 4))
  const m = Number(dateOfBirth.slice(5, 7))
  const d = Number(dateOfBirth.slice(8, 10))
  if (!y || Number.isNaN(y)) return null
  const endY = Number(table.endsOn.slice(0, 4))
  const endMD = table.endsOn.slice(5, 10)
  const md = `${String(m || 1).padStart(2, '0')}-${String(d || 1).padStart(2, '0')}`
  return endY - y - (md > endMD ? 1 : 0)
}

function rebatesFor(dateOfBirth: string | null | undefined, table: TaxYearTable): number {
  const age = dateOfBirth ? ageAtYearEnd(dateOfBirth, table) : null
  if (age != null && age >= 75) return table.rebatePrimary + table.rebateSecondary + table.rebateTertiary
  if (age != null && age >= 65) return table.rebatePrimary + table.rebateSecondary
  return table.rebatePrimary
}

/** Annual income at which PAYE becomes payable (rebate ÷ first-bracket rate). */
export function annualTaxThreshold(dateOfBirth?: string | null, table: TaxYearTable = taxTableFor()): number {
  return Math.round((rebatesFor(dateOfBirth, table) / table.brackets[0].rate) * 100) / 100
}

/** True when a full year at this monthly amount is at or under the SARS tax threshold. */
export function isBelowAnnualTaxThreshold(monthlyTaxable: number, dateOfBirth?: string | null, table: TaxYearTable = taxTableFor()): boolean {
  if (monthlyTaxable <= 0) return true
  return monthlyTaxable * 12 <= annualTaxThreshold(dateOfBirth, table)
}

export type PayeAllowances = {
  /** Employee's monthly pension / provident / retirement annuity contribution. */
  retirementFundMonthly?: number | null
  /** Employee's monthly medical aid contribution. The credit applies only when this is above 0. */
  medicalAidMonthly?: number | null
  /** People on the medical aid besides the employee. */
  medicalAidDependants?: number | null
}

/** Monthly retirement fund amount that reduces taxable income (capped). */
export function deductibleRetirementMonthly(monthlyRemuneration: number, contributionMonthly: number, table: TaxYearTable = taxTableFor()): number {
  if (monthlyRemuneration <= 0 || contributionMonthly <= 0) return 0
  const cap = Math.min(monthlyRemuneration * table.retirementRate, table.retirementCapAnnual / 12)
  return Math.min(contributionMonthly, cap)
}

/** Monthly medical scheme fees tax credit. 0 when the employee does not contribute to a medical aid. */
export function medicalTaxCreditMonthly(medicalAidMonthly: number, dependants: number, table: TaxYearTable = taxTableFor()): number {
  if (!(medicalAidMonthly > 0)) return 0
  const deps = Math.max(0, Math.floor(dependants || 0))
  return table.medicalCreditMain
    + (deps >= 1 ? table.medicalCreditFirstDependant : 0)
    + Math.max(0, deps - 1) * table.medicalCreditOtherDependant
}

export type PayeOptions = {
  /** SARS figures to use; default: the tax year containing today. Pass taxTableFor(periodEnd, tables). */
  table?: TaxYearTable
  /** Bonus / annual payment in this month, NOT included in monthlyTaxableIncome. */
  bonus?: number | null
}

export function calculateMonthlyPaye(
  monthlyTaxableIncome: number,
  dateOfBirth?: string | null,
  directiveRatePercent?: number | null,
  allowances?: PayeAllowances,
  options?: PayeOptions
): number {
  const table = options?.table ?? taxTableFor()
  const bonus = Math.max(0, Number(options?.bonus ?? 0))
  const periodic = Math.max(0, monthlyTaxableIncome)
  if (periodic <= 0 && bonus <= 0) return 0

  if (directiveRatePercent && directiveRatePercent > 0) {
    return round2(((periodic + bonus) * directiveRatePercent) / 100)
  }

  const retirement = deductibleRetirementMonthly(periodic, Number(allowances?.retirementFundMonthly ?? 0), table)
  const annual = (periodic - retirement) * 12
  const rebate = rebatesFor(dateOfBirth, table)
  const yearTax = (income: number) => Math.max(0, calculateAnnualTax(income, table) - rebate)

  const credit = medicalTaxCreditMonthly(Number(allowances?.medicalAidMonthly ?? 0), Number(allowances?.medicalAidDependants ?? 0), table)
  const monthly = Math.max(0, yearTax(annual) / 12 - credit)
  const onBonus = bonus > 0 ? Math.max(0, yearTax(annual + bonus) - yearTax(annual)) : 0
  return round2(monthly + onBonus)
}
