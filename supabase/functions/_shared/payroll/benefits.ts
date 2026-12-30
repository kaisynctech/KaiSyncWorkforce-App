/**
 * AUTO-SYNCED from kaisync-web — do not edit by hand.
 * Source: kaisync-web/src/lib/payroll/benefits.ts
 * Regenerate: node scripts/sync-payroll-shared.mjs
 */

/**
 * Company contributions and fringe benefits (30 Dec 2026). Shared by the payslip screen and the payroll-generate edge
 * function. Not paid in cash: they do not change gross or net pay, but they are taxed through PAYE and are part of UIF
 * remuneration (UIC Act s1 uses the Fourth Schedule's "remuneration", which includes taxable benefits).
 *
 * SARS (Guide for Employers in respect of Employees' Tax 2027; codes guide 2027):
 * - Company retirement fund contribution: taxable benefit = the contribution (3817 pension, 3825 provident, 3828 retirement
 *   annuity). It also counts as the person's own contribution for the retirement deduction (27.5%, R430 000 a year).
 * - Company medical aid contribution: taxable benefit = the contribution (3810, 4474); the medical scheme fees tax credit
 *   applies to it.
 * - Company car: 3.5% (3.25% with a maintenance plan) of the determined value a month, less what the person pays for
 *   private use; PAYE (and UIF) on 80%, or 20% when at least 80% of the use is for business (3802, 4582).
 * - Other benefits: the taxable value HR enters (3801).
 */

export type BenefitKind = 'pension' | 'provident' | 'retirement_annuity' | 'medical_aid' | 'company_car' | 'other'
export type BenefitRow = {
  id: string; kind: string; label: string
  amount: number | string | null; percent: number | string | null
  car_value: number | string | null; car_maintenance_plan: boolean | null; business_use_80: boolean | null
  employee_pays: number | string | null
  starts_on: string; ends_on: string | null
}
export type BenefitItem = { id: string; kind: BenefitKind; label: string; value: number; taxable: number; irp5: string; detail: string }
export type BenefitTotals = { value: number; taxable: number; retirement: number; medical: number }
export type BenefitsOnSlip = { items: BenefitItem[]; totals: BenefitTotals }

const r2 = (n: number) => Math.round(n * 100) / 100
const num = (v: unknown) => { const n = Number(v); return Number.isFinite(n) ? n : 0 }
const KINDS: BenefitKind[] = ['pension', 'provident', 'retirement_annuity', 'medical_aid', 'company_car', 'other']
export const BENEFIT_IRP5: Record<BenefitKind, string> = { pension: '3817', provident: '3825', retirement_annuity: '3828', medical_aid: '3810', company_car: '3802', other: '3801' }
const RETIREMENT = new Set<BenefitKind>(['pension', 'provident', 'retirement_annuity'])
export const isRetirement = (k: string) => RETIREMENT.has(k as BenefitKind)
const R = (v: number) => `R${v.toFixed(2)}`

export const NO_BENEFITS: BenefitsOnSlip = { items: [], totals: { value: 0, taxable: 0, retirement: 0, medical: 0 } }

function totalsOf(items: BenefitItem[]): BenefitTotals {
  return {
    value: r2(items.reduce((t, i) => t + i.value, 0)),
    taxable: r2(items.reduce((t, i) => t + i.taxable, 0)),
    retirement: r2(items.filter(i => RETIREMENT.has(i.kind)).reduce((t, i) => t + i.value, 0)),
    medical: r2(items.filter(i => i.kind === 'medical_aid').reduce((t, i) => t + i.value, 0)),
  }
}

/**
 * The benefits for a pay period: every row that runs on at least one day of it, at its full monthly value (SARS values a
 * company car "for each month or part of a month"). A % of salary is worked on the payslip's salary line.
 */
export function benefitsForPeriod(rows: readonly BenefitRow[], periodStart: string, periodEnd: string, salary: number): BenefitsOnSlip {
  const items: BenefitItem[] = []
  for (const b of rows) {
    if (!KINDS.includes(b.kind as BenefitKind)) continue
    if (b.starts_on > periodEnd || (b.ends_on && b.ends_on < periodStart)) continue
    const kind = b.kind as BenefitKind
    let value = 0, taxable = 0, detail = ''
    if (kind === 'company_car') {
      const rate = b.car_maintenance_plan ? 3.25 : 3.5
      const pays = Math.max(0, num(b.employee_pays))
      value = Math.max(0, r2(num(b.car_value) * rate / 100 - pays))
      const share = b.business_use_80 ? 0.2 : 0.8
      taxable = r2(value * share)
      detail = `${rate}% of ${R(num(b.car_value))}${pays > 0 ? ` less ${R(pays)} paid for private use` : ''}; PAYE on ${share * 100}%`
    } else if (RETIREMENT.has(kind) && b.percent != null && num(b.percent) > 0) {
      value = r2(Math.max(0, salary) * num(b.percent) / 100)
      taxable = value
      detail = `${num(b.percent)}% of ${R(Math.max(0, salary))}`
    } else {
      value = r2(Math.max(0, num(b.amount)))
      taxable = value
      detail = kind === 'medical_aid' ? 'Paid by the company' : RETIREMENT.has(kind) ? 'Paid by the company' : 'Taxable value'
    }
    if (!(value > 0)) continue
    items.push({ id: b.id, kind, label: String(b.label ?? '').trim().slice(0, 60) || kind, value, taxable, irp5: BENEFIT_IRP5[kind], detail })
  }
  return { items, totals: totalsOf(items) }
}

/** Benefits saved on a payslip (payment_approvals.benefits). */
export function parseBenefits(raw: unknown): BenefitsOnSlip {
  if (!raw || typeof raw !== 'object' || !Array.isArray((raw as { items?: unknown }).items)) return NO_BENEFITS
  const items: BenefitItem[] = []
  for (const i of (raw as { items: unknown[] }).items) {
    if (!i || typeof i !== 'object') continue
    const o = i as Record<string, unknown>
    const kind = String(o.kind) as BenefitKind
    if (!KINDS.includes(kind)) continue
    const value = r2(Math.max(0, num(o.value)))
    if (!(value > 0)) continue
    items.push({ id: String(o.id ?? ''), kind, label: String(o.label ?? kind).slice(0, 60), value, taxable: r2(Math.min(value, Math.max(0, num(o.taxable)))), irp5: BENEFIT_IRP5[kind], detail: String(o.detail ?? '').slice(0, 200) })
  }
  return { items, totals: totalsOf(items) }
}

/** PAYE allowances with the company's retirement and medical aid contributions added to the person's own. */
export function allowancesWithBenefits<T extends { retirementFundMonthly?: number | null; medicalAidMonthly?: number | null }>(own: T, b: BenefitsOnSlip): T {
  return {
    ...own,
    retirementFundMonthly: r2(num(own.retirementFundMonthly) + b.totals.retirement),
    medicalAidMonthly: r2(num(own.medicalAidMonthly) + b.totals.medical),
  }
}

/** IRP5 codes for the benefits on a payslip (added to the payslip's own figures). */
export function benefitCodes(b: BenefitsOnSlip): Record<string, number> {
  const out: Record<string, number> = {}
  const add = (code: string, a: number) => { if (a) out[code] = r2((out[code] ?? 0) + a) }
  const totalCode: Record<string, string> = { pension: '4001', provident: '4003', retirement_annuity: '4006' }
  const companyCode: Record<string, string> = { pension: '4472', provident: '4473', retirement_annuity: '4475' }
  for (const i of b.items) {
    add(i.irp5, i.value)
    if (RETIREMENT.has(i.kind)) { add(totalCode[i.kind], i.value); add(companyCode[i.kind], i.value) }
    if (i.kind === 'medical_aid') { add('4474', i.value); add('4005', i.value) }
    if (i.kind === 'company_car') add('4582', i.taxable)
  }
  return out
}
