/**
 * Server-side payroll generate/recalculate — runs the SAME calculation engine as the
 * web app (`kaisync-web/src/lib/payroll/*`, copied verbatim into `_shared/payroll/`)
 * so persisted `payment_approvals` rows are not browser-authoritative. This is the
 * non-repudiation follow-up tracked as "remaining gap #2" in
 * docs/modules/payroll-web-program.md.
 *
 * Auth: caller's JWT → `employees` row with matching `user_id`/`company_id`,
 * `is_active = true`, and `access_level` in owner|hr|hr_admin|admin.
 *
 * `get_company_settings` is a SECURITY DEFINER RPC whose internal authorization check
 * (`user_company_ids()`) reads `auth.uid()` from the request JWT — it must be called
 * with the caller's own session client, not the service-role admin client (which has
 * no `auth.uid()`). All other reads/writes use the admin client since we've already
 * performed our own authorization check above.
 */
import 'jsr:@supabase/functions-js/edge-runtime.d.ts'
import { createClient, type SupabaseClient } from 'jsr:@supabase/supabase-js@2'
import {
  calculatePayslip,
  type EngineEmployee,
  type LeaveSnapshot,
  type PayslipOverrides,
  type PunchLike,
  type SalaryHistoryEntry,
  type ShiftTemplateLike,
} from '../_shared/payroll/adapter.ts'
import { prefsToSettings, withCompanyTimezone, type PayrollSettings } from '../_shared/payroll/prefs.ts'
import type { AbsenceSnapshot } from '../_shared/payroll/calculator.ts'
import { calendarMonthBounds } from '../_shared/payroll/period.ts'
import { calculateMonthlyPaye, taxTableFor, taxYearFromRow, type TaxYearTable } from '../_shared/payroll/sars-paye.ts'
import { autoUif, taxablePay, unpaidLeaveAfterLeaveChange } from '../_shared/payroll/slip-tax.ts'
import { annualPayments, onPayrollForMonth } from '../_shared/payroll/final-pay.ts'
import { backPayOf, notUifPay, payeWithBackPay, staleSalaryLine, withoutOneMonthLines } from '../_shared/payroll/back-pay.ts'
import { NO_BENEFITS, allowancesWithBenefits, benefitsForPeriod, parseBenefits, type BenefitRow, type BenefitsOnSlip } from '../_shared/payroll/benefits.ts'
import { courtOrderLinesFor, hasCourtOrderLines, paidByOrder, withCourtOrders, withoutCourtOrderLines, type CourtOrderRow } from '../_shared/payroll/court-orders.ts'
import { sundayHolidaySettingsFrom, type SundayHolidayCompanySettings, type SundayHolidayOverride, type SundayHolidayStored } from '../_shared/payroll/sunday-holiday.ts'
import {
  DEFAULT_PAY_ITEM_RATES, buildPayItems, commissionItem, isPayItemLine, mergePayItemLines, oneOffItem, parsePayItems, payeBaseWith, uifBaseWith, withTotals,
  type ClaimRow, type CommissionDue, type PayItemRates, type PayItems, type ProfileAllowance,
} from '../_shared/payroll/pay-items.ts'

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS, 'Content-Type': 'application/json' },
  })
}

const EMP_SELECT =
  'id, name, surname, is_active, monthly_salary, hourly_rate, daily_rate, daily_hours, pay_by_hour, pay_basis, uif_exempt, paye_rate_percent, paye_fixed_amount, uif_rate_percent, uif_fixed_amount, medical_aid_deduction, medical_aid_dependants, pension_deduction, union_deduction, department, cost_center, branch, worker_type, shift_template_id, bank_name, bank_account, bank_branch_code, employment_date, termination_date, date_of_birth, tax_directive_rate_percent, pay_full_monthly_salary, overtime_rate, overtime_hourly_rate, work_days_weekly, account_type, tax_number, sunday_holiday_rule, sunday_holiday_agreement, sunday_holiday_agreement_sunday, sunday_holiday_agreement_holiday'

type EmployeeRow = EngineEmployee & {
  is_active: boolean
  employment_date: string | null
  termination_date: string | null
}

type RequestBody = {
  company_id: string
  action: 'generate' | 'recalculate' | 'save_lines' | 'save_pay_items'
  period_start: string
  period_end: string
  payment_id?: string
  /** generate: first person (by id order) in this chunk, and how many to do. */
  offset?: number
  limit?: number
  /** Create payslips only for people who do not have one yet. Leave existing payslips as they are. */
  only_missing?: boolean
  lines?: Record<string, unknown>
  /** save_pay_items: what HR changed on the payslip's Claims tab (23 Dec 2026). */
  pay_items_edit?: {
    excluded_claims?: unknown
    excluded_commission?: unknown
    one_offs?: unknown
    hr_commission?: unknown
  }
  overrides?: {
    payFullBaseSalary?: boolean
    waivePenalties?: boolean
    manualPayeOverride?: number | null
    manualAdjustment?: number | null
    adjustmentNote?: string | null
    bonusAmount?: number | null
    bonusNote?: string | null
  }
}

function lineAmount(value: unknown): number {
  const n = Number(value)
  if (!Number.isFinite(n) || n < 0) return 0
  return Math.round(n * 100) / 100
}

const WINTERSTECH_COMPANY_ID = 'a3453fd7-d217-42a9-b89a-b61fce77b2fd'
const MEIBC_ADMIN_LEVY_MONTHLY = 9.57
const MEIBC_DISPUTE_LEVY_MONTHLY = 3.46
const MEIBC_SICK_PAY_RATE = 0.0009

type ExtraLine = { id: string; label: string; amount: number }

function parseExtraLines(raw: unknown): ExtraLine[] {
  if (!Array.isArray(raw)) return []
  const lines: ExtraLine[] = []
  for (const row of raw) {
    if (!row || typeof row !== 'object') continue
    const item = row as Record<string, unknown>
    const label = String(item.label ?? '').trim()
    if (!label) continue
    const id = typeof item.id === 'string' && item.id.trim() ? item.id.trim() : crypto.randomUUID()
    lines.push({ id, label, amount: lineAmount(item.amount) })
  }
  return lines
}

function sumExtra(lines: ExtraLine[]): number {
  return Math.round(lines.reduce((sum, line) => sum + line.amount, 0) * 100) / 100
}

/** Employee MEIBC levies for Winterstech. Employer contributions stay off the payslip. */
function withWinterstechMeibc(companyId: string | undefined, raw: Record<string, unknown>): Record<string, unknown> {
  if (companyId !== WINTERSTECH_COMPANY_ID || raw.meibcApplied === true) return raw
  const regular = lineAmount(raw.regular)
  const sick = Math.round(regular * MEIBC_SICK_PAY_RATE * 100) / 100
  return {
    ...raw,
    meibcApplied: true,
    extraDeductions: [
      ...parseExtraLines(raw.extraDeductions),
      { id: 'meibc-admin', label: 'MEIBC Admin Levy', amount: MEIBC_ADMIN_LEVY_MONTHLY },
      { id: 'meibc-dispute', label: 'MEIBC Dispute Levy', amount: MEIBC_DISPUTE_LEVY_MONTHLY },
      { id: 'meibc-sick', label: 'MEIBC Sick Pay Fund', amount: sick },
    ],
  }
}

type EmployeeDeductionFields = {
  medical_aid_deduction?: number | null
  pension_deduction?: number | null
  union_deduction?: number | null
  uif_exempt?: boolean | null
  uif_fixed_amount?: number | null
  uif_rate_percent?: number | null
  daily_rate?: number | null
  hourly_rate?: number | null
  daily_hours?: number | null
}

/** Day rate used for unpaid days (same as the payslip screen). */
function dailyRateOf(emp?: EmployeeDeductionFields | null): number {
  const daily = Number(emp?.daily_rate ?? 0)
  if (daily > 0) return daily
  const hours = Number(emp?.daily_hours ?? 0) > 0 ? Number(emp?.daily_hours) : 8
  return Number(emp?.hourly_rate ?? 0) * hours
}

/** Parental leave (and the old maternity leave) counts as unpaid leave when the company does not pay it (Leave settings).
 *  Parental leave replaced maternity and paternity leave (Van Wyk [2025] ZACC 20), v15 31 Dec 2026. */
async function loadMaternityPaid(admin: SupabaseClient, companyId: string): Promise<boolean> {
  const { data } = await admin.from('company_settings').select('leave_settings').eq('company_id', companyId).maybeSingle()
  const ls = (data as { leave_settings?: Record<string, unknown> | null } | null)?.leave_settings ?? null
  return !(ls && ls.maternity_paid === false)
}

function payrollLeaveType(leaveType: string | null, maternityPaid: boolean): string {
  const t = leaveType ?? 'Annual Leave'
  return !maternityPaid && /maternity|parental/i.test(t) ? 'Unpaid Leave' : t
}

/**
 * The employee's own medical aid / pension / union deductions as payslip lines (same ids as the
 * payslip screen, kaisync-web/src/lib/payslip-extra-lines.ts). Added once; after that the saved lines count.
 * Before W5 typed payslips left these out, so the payslip net was higher than it should be.
 */
function withEmployeeDeductions(raw: Record<string, unknown>, emp?: EmployeeDeductionFields | null): Record<string, unknown> {
  if (!emp || raw.employeeDeductionsApplied === true) return raw
  const existing = parseExtraLines(raw.extraDeductions)
  const have = new Set(existing.map(line => line.id))
  const add = [
    { id: 'emp-medical-aid', label: 'Medical aid', amount: lineAmount(emp.medical_aid_deduction) },
    { id: 'emp-pension', label: 'Pension', amount: lineAmount(emp.pension_deduction) },
    { id: 'emp-union', label: 'Union', amount: lineAmount(emp.union_deduction) },
  ].filter(line => line.amount > 0 && !have.has(line.id))
  return { ...raw, employeeDeductionsApplied: true, extraDeductions: [...existing, ...add] }
}

function totalsFromLines(raw: Record<string, unknown>, companyId?: string, emp?: EmployeeDeductionFields | null) {
  const source = withEmployeeDeductions(withWinterstechMeibc(companyId, raw), emp)
  const regular = lineAmount(source.regular)
  const overtime = lineAmount(source.overtime)
  const bonus = lineAmount(source.bonus)
  const incentive = lineAmount(source.incentive)
  const refund = lineAmount(source.refund)
  const uif = lineAmount(source.uif)
  const paye = lineAmount(source.paye)
  const loanDeduction = lineAmount(source.loanDeduction)
  const loanBalance = lineAmount(source.loanBalance)
  const unpaidLeave = lineAmount(source.unpaidLeave)
  // Unpaid days from approved leave that the unpaid leave line holds (23 Dec 2026).
  const unpaidLeaveDays = typeof source.unpaidLeaveDays === 'number' && Number.isFinite(source.unpaidLeaveDays) ? source.unpaidLeaveDays : undefined
  const extraEarnings = parseExtraLines(source.extraEarnings)
  const extraDeductions = parseExtraLines(source.extraDeductions)
  const unpaidAbsenceDates = Array.isArray(source.unpaidAbsenceDates)
    ? source.unpaidAbsenceDates.filter((day): day is string => typeof day === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(day))
    : []
  const overtimeLateOffsetDates = Array.isArray(source.overtimeLateOffsetDates)
    ? source.overtimeLateOffsetDates.filter((day): day is string => typeof day === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(day))
    : undefined
  // HR's own total for clocked overtime (Sunday / public holiday pay is added on top). Null: worked out (23 Dec 2026).
  // A saved null means the line follows the worked-out total; no key at all is a payslip saved before 23 Dec 2026.
  const ownRaw = source.overtimeOwn
  const overtimeOwn: number | null | undefined = typeof ownRaw === 'number' && Number.isFinite(ownRaw) && ownRaw >= 0
    ? Math.round(ownRaw * 100) / 100
    : Object.prototype.hasOwnProperty.call(source, 'overtimeOwn') ? null : undefined
  const gross = Math.round((regular + overtime + bonus + incentive + refund + sumExtra(extraEarnings)) * 100) / 100
  const deductions = Math.round((uif + paye + loanDeduction + unpaidLeave + sumExtra(extraDeductions)) * 100) / 100
  const net = Math.round(Math.max(0, gross - deductions) * 100) / 100
  const saved = {
    regular, overtime, bonus, incentive, refund, uif, paye, loanDeduction, loanBalance, unpaidLeave, unpaidAbsenceDates,
    ...(unpaidLeaveDays !== undefined ? { unpaidLeaveDays } : {}),
    ...(overtimeLateOffsetDates ? { overtimeLateOffsetDates } : {}),
    ...(overtimeOwn !== undefined ? { overtimeOwn } : {}),
    extraEarnings, extraDeductions, meibcApplied: source.meibcApplied === true,
    employeeDeductionsApplied: source.employeeDeductionsApplied === true,
    // Court order amounts the app put on the payslip (31 Dec 2026).
    ...(source.courtOrderAuto && typeof source.courtOrderAuto === 'object' && !Array.isArray(source.courtOrderAuto) ? { courtOrderAuto: source.courtOrderAuto } : {}),
  }
  const earnings = [
    { label: 'Regular Earnings', amount: regular },
    { label: 'Overtime', amount: overtime },
    { label: 'Bonus', amount: bonus },
    { label: 'Incentive Pay', amount: incentive },
    { label: 'Refund', amount: refund },
    ...extraEarnings.map(line => ({ label: line.label, amount: line.amount })),
  ].filter(line => line.amount > 0)
  const deductionLines = [
    { label: 'UIF', amount: uif },
    { label: 'PAYE', amount: paye },
    { label: 'Loan Deduction', amount: loanDeduction },
    { label: 'Unpaid Leave', amount: unpaidLeave },
    ...extraDeductions.map(line => ({ label: line.label, amount: line.amount })),
  ].filter(line => line.amount > 0)
  return { saved, gross, deductions, net, regular, overtime, bonus, paye, loanDeduction, earnings, deductionLines, uif, unpaidLeave }
}

/**
 * The worked-out Overtime line, the way the payslip screen works it out (23 Dec 2026): overtime hours x the person's
 * own overtime rate when HR set one (else the engine's hourly rate x multiplier), plus Sunday / public holiday pay.
 * known=false when lateness is taken off the overtime on the payslip: only the screen knows that figure.
 */
function workedOutOvertime(
  raw: { overtime_hourly_rate?: number | string | null },
  slip: { overtime_pay: number; overtime_hours?: number | null; sunday_holiday?: { total?: number } | null },
  lines: Record<string, unknown> | null,
): { amount: number; known: boolean; sundayHoliday: number } {
  const sh = Math.round((Number(slip.sunday_holiday?.total ?? 0) || 0) * 100) / 100
  const offsets = lines?.overtimeLateOffsetDates
  if (Array.isArray(offsets) && offsets.length > 0) return { amount: slip.overtime_pay, known: false, sundayHoliday: sh }
  const ownRate = Number(raw.overtime_hourly_rate)
  const hours = Number(slip.overtime_hours ?? 0) || 0
  if (!(ownRate > 0)) return { amount: slip.overtime_pay, known: true, sundayHoliday: sh }
  return { amount: Math.round((Math.round(hours * ownRate * 100) / 100 + sh) * 100) / 100, known: true, sundayHoliday: sh }
}

/** A saved PAYE figure that is still 18% of gross is the old flat rate, not the SARS tables. */
function payeFromCurrentTables(
  typed: ReturnType<typeof totalsFromLines>,
  engineOvertime: number,
  dateOfBirth: string | null,
  emp?: EmployeeDeductionFields & { medical_aid_dependants?: number | null } | null,
  table?: TaxYearTable,
  opts?: {
    uifRatePercent: number
    uifCeiling: number
    /** Unpaid days from approved leave this month (the engine's figure). */
    engineUnpaidDays?: number
    /** Unpaid days the saved line was built with, for lines saved before 23 Dec 2026. */
    previousUnpaidDays?: number | null
    /** PAYE is the automatic figure (carried from last month, where it was automatic). */
    forceAutoPaye?: boolean
    /** Sunday / public holiday pay now minus what the saved overtime line holds (23 Dec 2026). */
    sundayHolidayDelta?: number
    /** Sunday / public holiday pay now (own overtime total + this = the Overtime line). */
    sundayHolidayNow?: number
    /** Keep the saved Overtime line as it is (worked-out total not known here, e.g. lateness taken off on the payslip). */
    keepOvertime?: boolean
    /** Allowances, claims and commission on the payslip now, and the ones the saved lines were made with. */
    payItems?: PayItems | null
    previousPayItems?: PayItems | null
    /** Gross the saved lines had before their salary line followed a pay change (30 Dec 2026): its UIF is automatic. */
    previousGross?: number
    /** Company contributions and fringe benefits now, and the ones the saved lines were made with (30 Dec 2026). */
    benefits?: BenefitsOnSlip
    previousBenefits?: BenefitsOnSlip
  }
) {
  // Sunday / public holiday pay is inside the overtime line, so a saved line follows its change.
  // Overtime line (23 Dec 2026): HR's own total (+ Sunday / public holiday pay) when there is one, else the worked-out
  // total, also when that drops to R0. A payslip saved before then (no own-total key) with an amount that is not the
  // worked-out one keeps it as its own total, so nothing a person typed is lost.
  const kept = Math.round(Math.max(0, typed.overtime + (opts?.sundayHolidayDelta ?? 0)) * 100) / 100
  const workedOut = Math.round(Math.max(0, engineOvertime) * 100) / 100
  const savedOwn = typed.saved.overtimeOwn
  const shNow = opts?.sundayHolidayNow
  let overtime: number
  let overtimeOwn: number | null | undefined = savedOwn
  if (typeof savedOwn === 'number') {
    overtime = shNow !== undefined ? Math.round((savedOwn + shNow) * 100) / 100 : kept
  } else if (opts?.keepOvertime) {
    overtime = kept
  } else if (savedOwn === null) {
    overtime = workedOut
  } else if (typed.overtime > 0 && Math.abs(kept - workedOut) >= 0.01) {
    overtime = kept
    if (shNow !== undefined) overtimeOwn = Math.round(Math.max(0, kept - shNow) * 100) / 100
  } else {
    overtime = typed.overtime > 0 ? kept : workedOut
  }
  // Allowances, claims and commission sit in extra income (ids 'pi:…'); they follow the payslip's pay items.
  const extraEarnings = opts && 'payItems' in opts ? mergePayItemLines(typed.saved.extraEarnings ?? [], opts.payItems ?? null) : (typed.saved.extraEarnings ?? [])
  const extraDeductions = typed.saved.extraDeductions ?? []
  const gross = Math.round((typed.regular + overtime + typed.bonus + typed.saved.incentive + typed.saved.refund + sumExtra(extraEarnings)) * 100) / 100
  // The unpaid leave line follows approved leave (approved, cancelled or changed since it was saved).
  const savedDays = typeof typed.saved.unpaidLeaveDays === 'number' ? typed.saved.unpaidLeaveDays : opts?.previousUnpaidDays
  const unpaidLeave = opts?.engineUnpaidDays !== undefined
    ? unpaidLeaveAfterLeaveChange(typed.unpaidLeave, savedDays, opts.engineUnpaidDays, dailyRateOf(emp))
    : typed.unpaidLeave
  // PAYE, UIF, SDL and ETI are on pay after unpaid leave (23 Dec 2026).
  const taxable = taxablePay(gross, unpaidLeave)
  // What is not taxed (part of allowances and claims) is left out of PAYE; commission is also left out of UIF.
  const payItemsNow = opts?.payItems ?? null
  // Company contributions and fringe benefits (30 Dec 2026): not paid in cash, but taxed (PAYE) and part of UIF
  // remuneration; company retirement and medical aid contributions count for the deduction and the credits.
  const benefits = opts?.benefits ?? NO_BENEFITS
  const benefitsBefore = opts?.previousBenefits ?? benefits
  const payeBase = Math.round((payeBaseWith(taxable, payItemsNow) + benefits.totals.taxable) * 100) / 100
  // Severance and lump sums on leaving (paid with a SARS directive) are not UIF pay (31 Dec 2026).
  const uifBase = Math.round(Math.max(0, uifBaseWith(taxable, payItemsNow) + benefits.totals.taxable - notUifPay(extraEarnings)) * 100) / 100
  const flatOnSavedGross = Math.round(typed.gross * 18) / 100
  const ownAllowances = {
    retirementFundMonthly: emp?.pension_deduction ?? 0,
    medicalAidMonthly: emp?.medical_aid_deduction ?? 0,
    medicalAidDependants: emp?.medical_aid_dependants ?? 0,
  }
  const allowances = allowancesWithBenefits(ownAllowances, benefits)
  const allowancesBefore = allowancesWithBenefits(ownAllowances, benefitsBefore)
  const before = benefitsBefore.totals.taxable
  // SARS figures for the payslip's tax year; the bonus is taxed as an annual payment (10 Dec 2026), and so is leave
  // paid out when someone leaves (30 Dec 2026, SARS code 3605).
  const annual = annualPayments(typed.bonus, extraEarnings)
  const annualSaved = annualPayments(typed.bonus, typed.saved.extraEarnings ?? [])
  // Back pay (30 Dec 2026): left out of the monthly pay; the tax worked out with it (SARS method) is added.
  const backPay = backPayOf(extraEarnings)
  const backPaySaved = backPayOf(typed.saved.extraEarnings ?? [])
  const sars = (pay: number, bonus: number) => calculateMonthlyPaye(pay, dateOfBirth, null, allowances, { table, bonus })
  // Figures from before (saved lines, earlier pay) are worked out with the benefits the payslip had then.
  const sarsBefore = (pay: number, bonus: number) => calculateMonthlyPaye(pay, dateOfBirth, null, allowancesBefore, { table, bonus })
  const sarsWithBenefitsBefore = payeWithBackPay(payeBaseWith(taxable, payItemsNow) + before, annual, backPay, sarsBefore)
  const sarsPaye = payeWithBackPay(payeBase, annual, backPay, sars)
  // Automatic PAYE figures (old flat 18%, the plain tables without pension/medical aid that the
  // payslip page filled in before W5, or the bonus taxed as monthly pay before 10 Dec 2026) are
  // replaced; a PAYE a person typed is kept.
  const plainTables = calculateMonthlyPaye(gross, dateOfBirth, null, undefined, { table })
  const bonusAsMonthly = calculateMonthlyPaye(gross, dateOfBirth, null, allowances, { table })
  // Figures worked out on gross before 23 Dec 2026 (unpaid leave not taken off) are automatic too.
  const sarsOnGross = payeWithBackPay(gross + before, annual, backPay, sarsBefore)
  // And figures worked out on the pay before the unpaid leave line followed a leave change.
  const prevTaxable = taxablePay(gross, typed.unpaidLeave)
  const sarsOnPrevious = payeWithBackPay(prevTaxable + before, annual, backPay, sarsBefore)
  // And the PAYE the saved lines had before overtime / Sunday and public holiday pay changed here (23 Dec 2026).
  const savedTaxable = taxablePay(typed.gross, typed.unpaidLeave)
  const sarsOnSaved = payeWithBackPay(savedTaxable + before, annualSaved, backPaySaved, sarsBefore)
  // And the PAYE the saved lines had with the pay items they were made with (23 Dec 2026).
  const savedPayeBase = payeBaseWith(savedTaxable, opts?.previousPayItems ?? null)
  const sarsOnSavedItems = payeWithBackPay(savedPayeBase + before, annualSaved, backPaySaved, sarsBefore)
  const automatic = Boolean(opts?.forceAutoPaye) || Math.abs(typed.paye - flatOnSavedGross) < 0.05 || Math.abs(typed.paye - plainTables) < 0.05
    || Math.abs(typed.paye - bonusAsMonthly) < 0.05 || Math.abs(typed.paye - sarsOnGross) < 0.05 || Math.abs(typed.paye - sarsPaye) < 0.05
    || Math.abs(typed.paye - sarsOnPrevious) < 0.05 || Math.abs(typed.paye - sarsOnSaved) < 0.05 || Math.abs(typed.paye - sarsOnSavedItems) < 0.05
    || Math.abs(typed.paye - sarsWithBenefitsBefore) < 0.05
  const paye = automatic ? sarsPaye : typed.paye
  const uifRate = Number(emp?.uif_rate_percent ?? 0) > 0 ? Number(emp?.uif_rate_percent) : (opts?.uifRatePercent ?? 1)
  const uif = opts
    ? autoUif(typed.uif, {
        gross, taxable: uifBase, ratePercent: uifRate, ceiling: opts.uifCeiling, fixed: Number(emp?.uif_fixed_amount ?? 0), exempt: Boolean(emp?.uif_exempt), previousTaxable: prevTaxable,
        // The pay the saved lines had before overtime / Sunday and public holiday pay changed (23 Dec 2026).
        // A UIF frozen at 1% of the salary line (copied from an earlier save) is automatic too.
        previousTaxables: [taxablePay(typed.gross, typed.unpaidLeave), typed.regular, uifBaseWith(savedTaxable, opts?.previousPayItems ?? null), taxable,
          ...(opts?.previousGross !== undefined ? [taxablePay(opts.previousGross, typed.unpaidLeave)] : []),
          uifBase - benefits.totals.taxable + before],
      })
    : typed.uif
  const deductions = Math.round((uif + paye + typed.loanDeduction + unpaidLeave + sumExtra(extraDeductions)) * 100) / 100
  const net = Math.round(Math.max(0, gross - deductions) * 100) / 100
  const saved = {
    ...typed.saved, overtime, paye, uif, unpaidLeave, extraEarnings,
    ...(overtimeOwn !== undefined ? { overtimeOwn } : {}),
    ...(opts?.engineUnpaidDays !== undefined ? { unpaidLeaveDays: opts.engineUnpaidDays } : {}),
  }
  const earnings = [
    { label: 'Regular Earnings', amount: typed.regular },
    { label: 'Overtime', amount: overtime },
    { label: 'Bonus', amount: typed.bonus },
    { label: 'Incentive Pay', amount: typed.saved.incentive },
    { label: 'Refund', amount: typed.saved.refund },
    ...extraEarnings.map(line => ({ label: line.label, amount: line.amount })),
  ].filter(line => line.amount > 0)
  const deductionLines = [
    { label: 'UIF', amount: uif },
    { label: 'PAYE', amount: paye },
    { label: 'Loan Deduction', amount: typed.loanDeduction },
    { label: 'Unpaid Leave', amount: unpaidLeave },
    ...extraDeductions.map(line => ({ label: line.label, amount: line.amount })),
  ].filter(line => line.amount > 0)
  return { saved, gross, deductions, net, regular: typed.regular, overtime, bonus: typed.bonus, paye, autoPaye: sarsPaye, uif, loanDeduction: typed.loanDeduction, earnings, deductionLines }
}

function hasPayRate(emp: EmployeeRow): boolean {
  return (emp.monthly_salary ?? 0) > 0 || (emp.hourly_rate ?? 0) > 0 || (emp.daily_rate ?? 0) > 0
}

/** Mirrors kaisync-web/src/lib/payroll-readiness.ts isEligibleForPeriod. */
function isEligibleForPeriod(emp: EmployeeRow, periodStart: string, periodEnd: string): boolean {
  // Someone who left stays on the payroll up to and including the month of their last day (30 Dec 2026).
  if (!onPayrollForMonth(emp, periodStart)) return false
  if (emp.employment_date && emp.employment_date > periodEnd) return false
  if (emp.termination_date && emp.termination_date < periodStart) return false
  const contractor = emp.worker_type === 'contractor' || emp.worker_type === 'subcontractor'
  if (contractor && !hasPayRate(emp)) return false
  return true
}

/** South African public holidays in the period, from the database (same list leave requests use). */
async function loadPublicHolidays(admin: SupabaseClient, periodStart: string, periodEnd: string): Promise<string[]> {
  return (await loadPublicHolidaysNamed(admin, periodStart, periodEnd)).dates
}

/** The same list with each holiday's name (for Sunday / public holiday work on payslips). */
async function loadPublicHolidaysNamed(admin: SupabaseClient, periodStart: string, periodEnd: string): Promise<{ dates: string[]; names: Record<string, string> }> {
  const { data, error } = await admin.rpc('sa_public_holidays', { p_from: periodStart, p_to: periodEnd })
  if (error) throw new Error(`Could not load public holidays: ${error.message}`)
  const rows = (data ?? []) as { day: string; name?: string | null }[]
  const names: Record<string, string> = {}
  for (const r of rows) names[String(r.day).slice(0, 10)] = String(r.name ?? 'Public holiday')
  return { dates: rows.map(r => String(r.day).slice(0, 10)), names }
}

/**
 * Overtime approval (31 Dec 2026, v16): the company setting "Pay overtime only when approved" and HR's decisions for
 * these people in the period. Setting off: null (overtime paid as clocked, as before). If the decisions can't be read
 * while the setting is on, this stops with an error rather than pay overtime nobody approved.
 */
type OvertimeRuleInput = { needed: boolean; approved: Record<string, number> }
async function loadOvertimeApprovals(admin: SupabaseClient, companyId: string, ids: string[], from: string, to: string): Promise<Map<string, OvertimeRuleInput> | null> {
  const { data } = await admin.from('company_settings').select('payroll_preferences').eq('company_id', companyId).maybeSingle()
  const prefs = (data as { payroll_preferences?: Record<string, unknown> | null } | null)?.payroll_preferences ?? null
  const v = prefs && typeof prefs === 'object' ? prefs.overtime_needs_approval : null
  if (!(v === true || v === 'true')) return null
  const out = new Map<string, OvertimeRuleInput>(ids.map(id => [id, { needed: true, approved: {} }]))
  // All pages (the API returns at most 1 000 rows a call); an error stops the run.
  const rows = await fetchForIds<{ employee_id: string; day: string; approved_hours: number | string }>(ids, part => (a, b) => admin.from('overtime_approvals')
    .select('employee_id, day, approved_hours').eq('company_id', companyId).in('employee_id', part).gte('day', from).lte('day', to).order('id').range(a, b))
  for (const r of rows) {
    const rule = out.get(r.employee_id)
    if (rule) rule.approved[String(r.day).slice(0, 10)] = Number(r.approved_hours) || 0
  }
  return out
}

/** Company setting for Sunday / public holiday pay (company_settings.payroll_preferences; default: the law). */
async function loadSundayHolidaySettings(admin: SupabaseClient, companyId: string): Promise<SundayHolidayCompanySettings> {
  const { data } = await admin.from('company_settings').select('payroll_preferences').eq('company_id', companyId).maybeSingle()
  const prefs = (data as { payroll_preferences?: Record<string, unknown> | null } | null)?.payroll_preferences ?? null
  return sundayHolidaySettingsFrom(prefs && typeof prefs === 'object' ? prefs : null)
}

const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/
const textOrNull = (v: unknown, max = 300) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null)
const num2 = (v: unknown) => {
  const n = Number(v)
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : 0
}

/** Checks the Sunday / public holiday days sent with a payslip save. */
function parseSundayHoliday(raw: unknown): SundayHolidayStored | null {
  if (!raw || typeof raw !== 'object') return null
  const src = raw as { days?: unknown }
  if (!Array.isArray(src.days)) return null
  const days = src.days
    .filter((d): d is Record<string, unknown> => Boolean(d) && typeof d === 'object' && typeof (d as { date?: unknown }).date === 'string' && ISO_DAY.test((d as { date: string }).date))
    .slice(0, 31)
    .map(d => ({
      date: String(d.date),
      kind: (d.kind === 'sunday' || d.kind === 'public_holiday' || d.kind === 'both' ? d.kind : 'sunday') as SundayHolidayStored['days'][number]['kind'],
      name: textOrNull(d.name, 80),
      hours: Math.max(0, num2(d.hours)),
      rule: textOrNull(d.rule, 120) ?? '',
      legal: Math.max(0, num2(d.legal)),
      suggested: Math.max(0, num2(d.suggested)),
      paid: Math.max(0, num2(d.paid)),
      overridden: d.overridden === true,
      reason: textOrNull(d.reason, 120),
      detail: textOrNull(d.detail, 300),
    }))
  if (days.length === 0) return null
  return {
    total: num2(days.reduce((sum, d) => sum + d.paid, 0)),
    hours: num2(days.reduce((sum, d) => sum + d.hours, 0)),
    days,
  }
}

/** HR's amounts and reasons on a stored payslip, to keep when the payslip is worked out again. */
function sundayHolidayOverridesOf(stored: unknown): SundayHolidayOverride[] {
  const parsed = parseSundayHoliday(stored)
  if (!parsed) return []
  return parsed.days
    .filter(d => d.overridden || d.reason)
    .map(d => ({ date: d.date, amount: d.overridden ? d.paid : d.suggested, reason: d.reason, detail: d.detail }))
}

async function loadSettings(
  userClient: SupabaseClient,
  companyId: string
): Promise<{ ok: true; settings: PayrollSettings } | { ok: false; message: string }> {
  const { data, error } = await userClient.rpc('get_company_settings', { p_company_id: companyId })
  if (error) return { ok: false, message: error.message }
  const row = (data ?? {}) as { payroll_preferences?: Record<string, unknown>; timezone?: string }
  const prefs =
    row.payroll_preferences && typeof row.payroll_preferences === 'object' ? row.payroll_preferences : {}
  return {
    ok: true,
    settings: withCompanyTimezone(prefsToSettings(companyId, prefs), row.timezone),
  }
}

async function loadLeaveRecordsInPeriod(
  admin: SupabaseClient,
  companyId: string,
  employeeId: string,
  periodStart: string,
  periodEnd: string
): Promise<LeaveSnapshot[]> {
  const { data } = await admin
    .from('leave_requests')
    .select('leave_type, start_date, end_date, total_days, half_day_start, half_day_end, status')
    .eq('company_id', companyId)
    .eq('employee_id', employeeId)
    .eq('status', 'approved')
    .lte('start_date', periodEnd)
    .gte('end_date', periodStart)

  return (data ?? []).map(row => ({
    leaveType: row.leave_type ?? 'Annual Leave',
    startDate: row.start_date as string,
    endDate: row.end_date as string,
    halfDayStart: Boolean(row.half_day_start),
    halfDayEnd: Boolean(row.half_day_end),
    totalDays: Number(row.total_days ?? 0),
    isApproved: true,
  }))
}

function latestSalaryOnOrBefore(history: SalaryHistoryEntry[], asOf: string): SalaryHistoryEntry | undefined {
  return history
    .filter(row => row.effective_date <= asOf)
    .sort((a, b) => {
      if (a.effective_date !== b.effective_date) return a.effective_date < b.effective_date ? 1 : -1
      const aCreated = a.created_at ?? ''
      const bCreated = b.created_at ?? ''
      if (aCreated === bCreated) return 0
      return aCreated < bCreated ? 1 : -1
    })[0]
}

async function loadSalaryHistory(
  admin: SupabaseClient,
  companyId: string,
  employeeId: string
): Promise<SalaryHistoryEntry[]> {
  const { data } = await admin
    .from('employee_salary_history')
    .select('effective_date, monthly_salary, hourly_rate, daily_rate, created_at, kind')
    .eq('company_id', companyId)
    .eq('employee_id', employeeId)
    .order('effective_date', { ascending: false })

  return (data ?? []).map(row => ({
    effective_date: row.effective_date as string,
    monthly_salary: Number(row.monthly_salary ?? 0),
    hourly_rate: Number(row.hourly_rate ?? 0),
    daily_rate: Number(row.daily_rate ?? 0),
    created_at: (row.created_at as string | null) ?? null,
    kind: (row.kind as string | null) ?? null,
  }))
}

async function loadShiftTemplates(
  admin: SupabaseClient,
  companyId: string
): Promise<{ byId: Map<string, ShiftTemplateLike>; defaultTemplate: ShiftTemplateLike | null }> {
  const { data } = await admin
    .from('employee_shift_templates')
    .select('id, start_time, end_time, break_minutes, is_default, weekend_start_time, weekend_end_time, ot_start_time, weekend_ot_start_time, early_ot_start_time, weekend_early_ot_start_time, sunday_start_time, sunday_end_time, sunday_ot_start_time, sunday_early_ot_start_time')
    .eq('company_id', companyId)

  const byId = new Map<string, ShiftTemplateLike>()
  let defaultTemplate: ShiftTemplateLike | null = null
  for (const row of data ?? []) {
    const tmpl: ShiftTemplateLike = {
      id: row.id as string,
      start_time: row.start_time as string | null,
      end_time: row.end_time as string | null,
      break_minutes: Number(row.break_minutes ?? 0),
      weekend_start_time: row.weekend_start_time as string | null,
      weekend_end_time: row.weekend_end_time as string | null,
      ot_start_time: row.ot_start_time as string | null,
      weekend_ot_start_time: row.weekend_ot_start_time as string | null,
      early_ot_start_time: row.early_ot_start_time as string | null,
      weekend_early_ot_start_time: row.weekend_early_ot_start_time as string | null,
      sunday_start_time: row.sunday_start_time as string | null,
      sunday_end_time: row.sunday_end_time as string | null,
      sunday_ot_start_time: row.sunday_ot_start_time as string | null,
      sunday_early_ot_start_time: row.sunday_early_ot_start_time as string | null,
    }
    byId.set(tmpl.id, tmpl)
    if (row.is_default && !defaultTemplate) defaultTemplate = tmpl
  }
  return { byId, defaultTemplate }
}

async function loadAbsencesInPeriod(
  admin: SupabaseClient,
  companyId: string,
  employeeId: string,
  periodStart: string,
  periodEnd: string
): Promise<AbsenceSnapshot[]> {
  const { data } = await admin
    .from('daily_absences')
    .select('date')
    .eq('company_id', companyId)
    .eq('employee_id', employeeId)
    .gte('date', periodStart)
    .lte('date', periodEnd)

  return (data ?? []).map(row => ({ date: row.date as string }))
}

async function loadYtdPrior(
  admin: SupabaseClient,
  companyId: string,
  employeeId: string,
  periodStart: string
): Promise<{ gross_pay: number; paye: number; uif: number; net_pay: number }> {
  const year = periodStart.slice(0, 4)
  const { data } = await admin
    .from('payment_approvals')
    .select('gross_pay, net_pay, deductions_breakdown, ytd_json')
    .eq('company_id', companyId)
    .eq('employee_id', employeeId)
    .gte('period_start', `${year}-01-01`)
    .lt('period_start', periodStart)
    .in('status', ['approved', 'paid', 'pending'])

  let gross = 0
  let net = 0
  let paye = 0
  let uif = 0
  for (const row of data ?? []) {
    gross += Number(row.gross_pay ?? 0)
    net += Number(row.net_pay ?? 0)
    const lines = (row.deductions_breakdown ?? []) as { label?: string; amount?: number }[]
    for (const line of lines) {
      const label = (line.label ?? '').toLowerCase()
      if (label === 'paye') paye += Number(line.amount ?? 0)
      if (label === 'uif') uif += Number(line.amount ?? 0)
    }
  }
  return { gross_pay: gross, paye, uif, net_pay: net }
}

const GENERATE_CHUNK_DEFAULT = 150
const GENERATE_CHUNK_MAX = 300
/** Employee ids per `.in()` filter (keeps the request URL short). */
const IDS_PER_QUERY = 150

type Page<T> = PromiseLike<{ data: T[] | null; error: { message: string } | null }>

/** Every row for these people, 1,000 at a time (the API returns at most 1,000 rows per request). */
async function fetchForIds<T>(ids: string[], build: (part: string[]) => (from: number, to: number) => Page<T>): Promise<T[]> {
  const out: T[] = []
  for (let i = 0; i < ids.length; i += IDS_PER_QUERY) {
    const page = build(ids.slice(i, i + IDS_PER_QUERY))
    for (let from = 0; ; from += 1000) {
      const { data, error } = await page(from, from + 999)
      if (error) throw new Error(error.message)
      const rows = data ?? []
      out.push(...rows)
      if (rows.length < 1000) break
    }
  }
  return out
}

function groupBy<T>(rows: T[], key: (row: T) => string): Map<string, T[]> {
  const map = new Map<string, T[]>()
  for (const row of rows) {
    const k = key(row)
    const list = map.get(k)
    if (list) list.push(row)
    else map.set(k, [row])
  }
  return map
}

async function runLimited(tasks: (() => Promise<void>)[], concurrency: number): Promise<void> {
  let next = 0
  const workers = Array.from({ length: Math.min(concurrency, tasks.length) }, async () => {
    while (next < tasks.length) {
      const task = tasks[next++]
      await task()
    }
  })
  await Promise.all(workers)
}

/** Same totals as loadYtdPrior, from rows already loaded. */
function ytdFromRows(rows: { gross_pay: number | null; net_pay: number | null; deductions_breakdown: unknown }[]) {
  let gross = 0
  let net = 0
  let paye = 0
  let uif = 0
  for (const row of rows) {
    gross += Number(row.gross_pay ?? 0)
    net += Number(row.net_pay ?? 0)
    const lines = (Array.isArray(row.deductions_breakdown) ? row.deductions_breakdown : []) as { label?: string; amount?: number }[]
    for (const line of lines) {
      const label = (line.label ?? '').toLowerCase()
      if (label === 'paye') paye += Number(line.amount ?? 0)
      if (label === 'uif') uif += Number(line.amount ?? 0)
    }
  }
  return { gross_pay: gross, paye, uif, net_pay: net }
}

// ---- Allowances, staff claims and commission on the payslip (23 Dec 2026) -------------------------------

type PayItemContext = {
  rates: PayItemRates
  companyClaimsMode: 'payroll' | 'separate'
  allowances: Map<string, ProfileAllowance[]>
  /** Approved, unpaid claims per person, with the payslip each is linked to. */
  claims: Map<string, (ClaimRow & { payment_approval_id: string | null })[]>
  /** Payslips that hold claims and still count (not rejected). */
  liveLinks: Set<string>
  /** Commission still to pay per person. */
  commission: Map<string, CommissionDue[]>
  /** Commission already on the person's other pending payslips (commission id → amount). */
  commissionElsewhere: Map<string, Map<string, number>>
  /** How each person's claims are paid (their own setting), and who is a contractor. */
  claimsModes: Map<string, string | null>
  contractors: Set<string>
}

function payItemRatesFor(taxRows: Record<string, unknown>[], day: string): PayItemRates {
  const row = taxRows.find(r => String(r.starts_on) <= day && day <= String(r.ends_on))
  const n = (v: unknown, d: number) => (Number(v) > 0 ? Number(v) : d)
  return {
    kmRate: n(row?.km_rate, DEFAULT_PAY_ITEM_RATES.kmRate),
    mealsDay: n(row?.subsistence_meals_day, DEFAULT_PAY_ITEM_RATES.mealsDay),
    incidentalDay: n(row?.subsistence_incidental_day, DEFAULT_PAY_ITEM_RATES.incidentalDay),
  }
}

async function loadPayItemContext(
  admin: SupabaseClient,
  companyId: string,
  employeeIds: string[],
  periodStart: string,
  periodEnd: string,
  taxRows: Record<string, unknown>[],
): Promise<PayItemContext> {
  type AllowanceRow = ProfileAllowance & { employee_id: string }
  type ClaimDbRow = ClaimRow & { employee_id: string; payment_approval_id: string | null }
  const [{ data: prefsRow }, people, allowanceRows, claimRows, commissionRes, pendingRows] = await Promise.all([
    admin.from('company_settings').select('payroll_preferences').eq('company_id', companyId).maybeSingle(),
    fetchForIds<{ id: string; claims_pay_mode: string | null; worker_type: string | null }>(employeeIds, part => (from, to) => admin.from('employees')
      .select('id, claims_pay_mode, worker_type').eq('company_id', companyId).in('id', part).order('id').range(from, to)),
    fetchForIds<AllowanceRow>(employeeIds, part => (from, to) => admin.from('employee_allowances')
      .select('id, employee_id, kind, label, amount, business_use_80')
      .eq('company_id', companyId).in('employee_id', part).order('id').range(from, to)),
    fetchForIds<ClaimDbRow>(employeeIds, part => (from, to) => admin.from('staff_claims')
      .select('id, employee_id, kind, claim_date, amount, km, rate_per_km, vehicle, description, from_place, to_place, payment_approval_id')
      .eq('company_id', companyId).in('employee_id', part).eq('status', 'approved').lte('claim_date', periodEnd)
      .order('id').range(from, to)),
    admin.rpc('_commission_rows', { p_company_id: companyId, p_employee_id: null }),
    fetchForIds<{ id: string; employee_id: string; period_start: string; pay_items: unknown }>(employeeIds, part => (from, to) => admin.from('payment_approvals')
      .select('id, employee_id, period_start, pay_items')
      .eq('company_id', companyId).in('employee_id', part).eq('status', 'pending').neq('period_start', periodStart)
      .not('pay_items', 'is', null).order('id').range(from, to)),
  ])
  const prefs = (prefsRow?.payroll_preferences ?? {}) as Record<string, unknown>
  const allowances = groupBy(allowanceRows, r => r.employee_id)
  const claims = groupBy(claimRows, r => r.employee_id)

  // Claims linked to a payslip that still counts stay with that payslip.
  const linkIds = [...new Set(claimRows.map(c => c.payment_approval_id).filter((id): id is string => Boolean(id)))]
  const liveLinks = new Set<string>()
  if (linkIds.length > 0) {
    const linked = await fetchForIds<{ id: string; status: string }>(linkIds, part => (from, to) => admin.from('payment_approvals')
      .select('id, status').in('id', part).order('id').range(from, to))
    for (const p of linked) if (p.status !== 'rejected') liveLinks.add(p.id)
  }

  const commission = new Map<string, CommissionDue[]>()
  if (!commissionRes.error) {
    type Row = { id: string; employee_id: string; quote_number: string | null; percent: number; basis: string; base_amount: number; to_pay: number; status: string }
    for (const r of (commissionRes.data ?? []) as Row[]) {
      if (r.status === 'cancelled' || !(Number(r.to_pay) > 0) || !employeeIds.includes(r.employee_id)) continue
      const list = commission.get(r.employee_id) ?? []
      list.push({
        commission_id: r.id,
        amount: Math.round(Number(r.to_pay) * 100) / 100,
        label: `Commission${r.quote_number ? ` ${r.quote_number}` : ''}`,
        detail: `${Number(r.percent)}% of ${r.basis === 'sale' ? 'sale value' : 'profit'} R${Number(r.base_amount).toFixed(2)}, earned as the client paid`,
      })
      commission.set(r.employee_id, list)
    }
  }
  const commissionElsewhere = new Map<string, Map<string, number>>()
  for (const p of pendingRows) {
    const items = parsePayItems(p.pay_items)
    for (const c of items?.commission ?? []) {
      if (!c.commission_id) continue
      const m = commissionElsewhere.get(p.employee_id) ?? new Map<string, number>()
      m.set(c.commission_id, (m.get(c.commission_id) ?? 0) + c.amount)
      commissionElsewhere.set(p.employee_id, m)
    }
  }
  return {
    rates: payItemRatesFor(taxRows, periodEnd),
    companyClaimsMode: prefs.claims_pay_mode === 'separate' ? 'separate' : 'payroll',
    allowances, claims, liveLinks, commission, commissionElsewhere,
    claimsModes: new Map(people.map(p => [p.id, p.claims_pay_mode])),
    contractors: new Set(people.filter(p => ['contractor', 'subcontractor'].includes(String(p.worker_type ?? '').toLowerCase())).map(p => p.id)),
  }
}

/** This payslip's pay items, or null when the person has none (and had none). */
function payItemsFor(
  ctx: PayItemContext,
  emp: { id: string },
  slipId: string | null,
  existingRaw: unknown,
): PayItems | null {
  const existing = parsePayItems(existingRaw)
  // Independent contractors are not on payroll: no allowances, claims or commission through a payslip.
  const contractor = ctx.contractors.has(emp.id)
  const own = ctx.claimsModes.get(emp.id)
  const mode = own === 'payroll' || own === 'separate' ? own : ctx.companyClaimsMode
  const claims = contractor || mode !== 'payroll'
    ? []
    : (ctx.claims.get(emp.id) ?? []).filter(c => !c.payment_approval_id || c.payment_approval_id === slipId || !ctx.liveLinks.has(c.payment_approval_id))
  const elsewhere = ctx.commissionElsewhere.get(emp.id)
  const commissionDue = (ctx.commission.get(emp.id) ?? [])
    .map(c => ({ ...c, amount: Math.round((c.amount - (elsewhere?.get(c.commission_id) ?? 0)) * 100) / 100 }))
    .filter(c => c.amount > 0)
  const items = buildPayItems({
    existing,
    allowances: contractor ? [] : (ctx.allowances.get(emp.id) ?? []),
    claims,
    commissionDue,
    rates: ctx.rates,
  })
  const empty = items.allowances.length + items.claims.length + items.commission.length === 0
  return empty && !existing ? null : items
}

/** Lines with the pay items in extra income. */
function linesWithPayItems(lines: Record<string, unknown>, items: PayItems | null): Record<string, unknown> {
  if (!items && !(Array.isArray(lines.extraEarnings) && (lines.extraEarnings as { id?: unknown }[]).some(l => isPayItemLine(l?.id)))) return lines
  return { ...lines, extraEarnings: mergePayItemLines(parseExtraLines(lines.extraEarnings), items) }
}

/** Lines for a payslip that has none yet (made from the engine's figures), so pay items can be added. */
function linesFromSlip(slip: { regular_pay: number; overtime_pay: number; unpaid_leave_days?: number; deductions_breakdown: { label: string; amount: number }[] }): Record<string, unknown> {
  const pick = (label: string) => (slip.deductions_breakdown ?? []).filter(d => d.label.trim().toLowerCase().startsWith(label)).reduce((s, d) => s + Number(d.amount || 0), 0)
  return {
    regular: slip.regular_pay, overtime: slip.overtime_pay, overtimeOwn: null, bonus: 0, incentive: 0, refund: 0,
    uif: pick('uif'), paye: pick('paye'), loanDeduction: 0, loanBalance: 0, unpaidLeave: pick('unpaid leave'),
    unpaidLeaveDays: Number(slip.unpaid_leave_days ?? 0), extraEarnings: [], extraDeductions: [],
  }
}

/** Link the claims on a payslip to it (and unlink the ones taken off), so no other payslip pays them. */
async function linkPayslipClaims(admin: SupabaseClient, companyId: string, slipId: string, items: PayItems | null): Promise<string | null> {
  const ids = (items?.claims ?? []).map(c => c.id)
  const { error: offErr } = await admin.from('staff_claims').update({ payment_approval_id: null })
    .eq('company_id', companyId).eq('payment_approval_id', slipId).eq('status', 'approved')
    .not('id', 'in', `(${ids.length > 0 ? ids.join(',') : '00000000-0000-0000-0000-000000000000'})`)
  if (offErr) return offErr.message
  if (ids.length === 0) return null
  const { error } = await admin.from('staff_claims').update({ payment_approval_id: slipId })
    .eq('company_id', companyId).eq('status', 'approved').in('id', ids)
  return error ? error.message : null
}

async function handleGenerate(
  admin: SupabaseClient,
  userClient: SupabaseClient,
  body: RequestBody,
  actorUserId: string
) {
  const { company_id: companyId, period_start: requestedStart } = body
  if (!requestedStart) return json({ ok: false, error: 'Missing period_start.' }, 400)
  const { start: periodStart, end: periodEnd } = calendarMonthBounds(requestedStart)

  const { data: lockRow, error: lockErr } = await admin
    .from('payroll_period_locks')
    .select('company_id')
    .eq('company_id', companyId)
    .gte('period_start', periodStart)
    .lte('period_start', periodEnd)
    .limit(1)
    .maybeSingle()
  if (lockErr) return json({ ok: false, error: lockErr.message }, 500)
  if (lockRow) return json({ ok: false, error: 'This payroll period is locked and cannot be regenerated.' }, 409)

  const settingsRes = await loadSettings(userClient, companyId)
  if (!settingsRes.ok) return json({ ok: false, error: settingsRes.message }, 400)
  const settings = settingsRes.settings

  // W5: one chunk of people per call (ordered by id). The page calls again with next_offset until
  // done, showing progress. Before, one call did the whole company with ~6 queries per person
  // (326 people took 37 s; 10,000 would run past the server time limit).
  const offset = Math.max(0, Math.floor(Number(body.offset ?? 0)) || 0)
  const limit = Math.min(GENERATE_CHUNK_MAX, Math.max(1, Math.floor(Number(body.limit ?? GENERATE_CHUNK_DEFAULT)) || GENERATE_CHUNK_DEFAULT))

  const [{ data: emps, error: empErr, count: totalPeople }, templates] = await Promise.all([
    admin.from('employees').select(EMP_SELECT, { count: 'exact' })
      .eq('company_id', companyId).or(`is_active.eq.true,termination_date.gte.${periodStart}`)
      .order('id').range(offset, offset + limit - 1),
    loadShiftTemplates(admin, companyId),
  ])
  if (empErr) return json({ ok: false, error: empErr.message }, 500)
  const chunk = (emps ?? []) as EmployeeRow[]
  const ids = chunk.map(e => e.id)
  const total = totalPeople ?? offset + chunk.length
  const nextOffset = offset + chunk.length < total && chunk.length > 0 ? offset + chunk.length : null

  type ExistingPay = {
    id: string
    employee_id: string
    status: string
    pay_full_base_salary: boolean | null
    waive_penalties: boolean | null
    manual_paye_override: number | null
    manual_adjustment: number | null
    adjustment_note: string | null
    bonus_amount: number | null
    bonus_note: string | null
    payslip_lines: Record<string, unknown> | null
    audit_log: unknown
    unpaid_leave_days: number | null
    sunday_holiday: unknown
    pay_items: unknown
    benefits: unknown
  }
  type PriorSlip = { employee_id: string; period_start: string; payslip_lines: Record<string, unknown> | null; pay_full_base_salary: boolean | null; waive_penalties: boolean | null; benefits: unknown }
  type LeaveRow = { employee_id: string; leave_type: string | null; start_date: string; end_date: string; total_days: number | null; half_day_start: boolean | null; half_day_end: boolean | null }
  type SalaryRow = { employee_id: string; effective_date: string; monthly_salary: number | null; hourly_rate: number | null; daily_rate: number | null; created_at: string | null; kind?: string | null }
  type YtdRow = { employee_id: string; gross_pay: number | null; net_pay: number | null; deductions_breakdown: unknown }
  type AbsenceRow = { employee_id: string; date: string }

  // SARS figures by tax year (payroll_tax_years). If the table can't be read the built-in copy is used.
  const { data: taxRows } = await admin.from('payroll_tax_years').select('*')
  const taxYears = ((taxRows ?? []) as Record<string, unknown>[]).map(taxYearFromRow).filter((t): t is TaxYearTable => t != null)
  const holidayList = await loadPublicHolidaysNamed(admin, periodStart, periodEnd)
  const publicHolidays = holidayList.dates
  const maternityPaid = await loadMaternityPaid(admin, companyId)
  const sundayHolidaySettings = await loadSundayHolidaySettings(admin, companyId)
  const overtimeRules = await loadOvertimeApprovals(admin, companyId, ids, periodStart, periodEnd)

  const year = periodStart.slice(0, 4)
  const priorFrom = `${Number(year) - 2}${periodStart.slice(4)}`
  let existing: ExistingPay[], punchRows: PunchLike[], leaveRows: LeaveRow[], salaryRows: SalaryRow[]
  let ytdRows: YtdRow[], absenceRows: AbsenceRow[], priorRows: PriorSlip[], benefitRows: (BenefitRow & { employee_id: string })[]
  let orderRows: (CourtOrderRow & { employee_id: string })[]
  try {
    ;[existing, punchRows, leaveRows, salaryRows, ytdRows, absenceRows, priorRows, benefitRows, orderRows] = await Promise.all([
      fetchForIds<ExistingPay>(ids, part => (from, to) => admin.from('payment_approvals')
        .select('id, employee_id, status, pay_full_base_salary, waive_penalties, manual_paye_override, manual_adjustment, adjustment_note, bonus_amount, bonus_note, payslip_lines, audit_log, unpaid_leave_days, sunday_holiday, pay_items, benefits')
        .eq('company_id', companyId).in('employee_id', part)
        .gte('period_start', periodStart).lte('period_start', periodEnd).neq('status', 'rejected')
        .order('id').range(from, to)),
      fetchForIds<PunchLike>(ids, part => (from, to) => admin.from('time_punches')
        .select('employee_id, type, date_time')
        .eq('company_id', companyId).in('employee_id', part)
        .gte('date_time', `${periodStart}T00:00:00`).lte('date_time', `${periodEnd}T23:59:59`)
        .order('id').range(from, to)),
      fetchForIds<LeaveRow>(ids, part => (from, to) => admin.from('leave_requests')
        .select('employee_id, leave_type, start_date, end_date, total_days, half_day_start, half_day_end')
        .eq('company_id', companyId).in('employee_id', part).eq('status', 'approved')
        .lte('start_date', periodEnd).gte('end_date', periodStart)
        .order('id').range(from, to)),
      fetchForIds<SalaryRow>(ids, part => (from, to) => admin.from('employee_salary_history')
        .select('employee_id, effective_date, monthly_salary, hourly_rate, daily_rate, created_at, kind')
        .eq('company_id', companyId).in('employee_id', part)
        .order('id').range(from, to)),
      fetchForIds<YtdRow>(ids, part => (from, to) => admin.from('payment_approvals')
        .select('employee_id, gross_pay, net_pay, deductions_breakdown')
        .eq('company_id', companyId).in('employee_id', part)
        .gte('period_start', `${year}-01-01`).lt('period_start', periodStart)
        .in('status', ['approved', 'paid', 'pending'])
        .order('id').range(from, to)),
      fetchForIds<AbsenceRow>(ids, part => (from, to) => admin.from('daily_absences')
        .select('employee_id, date')
        .eq('company_id', companyId).in('employee_id', part)
        .gte('date', periodStart).lte('date', periodEnd)
        .order('id').range(from, to)),
      // Lines carried from the person's latest earlier payslip (looked back two years).
      fetchForIds<PriorSlip>(ids, part => (from, to) => admin.from('payment_approvals')
        .select('employee_id, period_start, payslip_lines, pay_full_base_salary, waive_penalties, benefits')
        .eq('company_id', companyId).in('employee_id', part)
        .gte('period_start', priorFrom).lt('period_start', periodStart)
        .order('id').range(from, to)),
      // Company contributions and fringe benefits running in the month (30 Dec 2026).
      fetchForIds<BenefitRow & { employee_id: string }>(ids, part => (from, to) => admin.from('employee_benefits')
        .select('id, employee_id, kind, label, amount, percent, car_value, car_maintenance_plan, business_use_80, employee_pays, starts_on, ends_on')
        .eq('company_id', companyId).in('employee_id', part)
        .lte('starts_on', periodEnd).or(`ends_on.is.null,ends_on.gte.${periodStart}`)
        .order('id').range(from, to)),
      // Court orders running in the month (31 Dec 2026).
      fetchForIds<CourtOrderRow & { employee_id: string }>(ids, part => (from, to) => admin.from('employee_court_orders')
        .select('id, employee_id, kind, payee, reference, monthly_amount, total_owed, paid_before, commission_percent, starts_on, ends_on')
        .eq('company_id', companyId).in('employee_id', part)
        .lte('starts_on', periodEnd).or(`ends_on.is.null,ends_on.gte.${periodStart}`)
        .order('id').range(from, to)),
    ])
  } catch (err) {
    return json({ ok: false, error: err instanceof Error ? err.message : String(err) }, 500)
  }

  const existingByEmployee = new Map<string, ExistingPay>()
  for (const row of existing) {
    const prev = existingByEmployee.get(row.employee_id)
    if (!prev || (prev.status !== 'pending' && row.status === 'pending')) existingByEmployee.set(row.employee_id, row)
  }
  const punchesBy = groupBy(punchRows, r => r.employee_id)
  const leaveBy = groupBy(leaveRows, r => r.employee_id)
  const salaryBy = groupBy(salaryRows, r => r.employee_id)
  const benefitsBy = groupBy(benefitRows, r => r.employee_id)
  // What each court order has had deducted on approved and paid payslips before this month (31 Dec 2026).
  const ordersBy = groupBy(orderRows, r => r.employee_id)
  let paidOnOrders: Record<string, number> = {}
  if (orderRows.length > 0) {
    try {
      const withOrders = [...ordersBy.keys()]
      const paidSlips = await fetchForIds<{ payslip_lines: unknown }>(withOrders, part => (from, to) => admin.from('payment_approvals')
        .select('payslip_lines')
        .eq('company_id', companyId).in('employee_id', part).in('status', ['approved', 'paid']).lt('period_start', periodStart)
        .order('id').range(from, to))
      paidOnOrders = paidByOrder(paidSlips)
    } catch (err) {
      return json({ ok: false, error: `Court orders could not be read: ${err instanceof Error ? err.message : String(err)}` }, 500)
    }
  }
  const courtLinesFor = (employeeId: string) => courtOrderLinesFor(ordersBy.get(employeeId) ?? [], paidOnOrders, periodStart, periodEnd)
  const ytdBy = groupBy(ytdRows, r => r.employee_id)
  const absenceBy = groupBy(absenceRows, r => r.employee_id)
  const priorBy = new Map<string, PriorSlip>()
  for (const row of priorRows) {
    const prev = priorBy.get(row.employee_id)
    if (!prev || row.period_start > prev.period_start) priorBy.set(row.employee_id, row)
  }

  let generated = 0
  let updated = 0
  let skipped = 0
  const errors: string[] = []
  const updates: (() => Promise<void>)[] = []
  const inserts: { name: string; row: Record<string, unknown> }[] = []

  // Allowances, claims and commission (23 Dec 2026). If they can't be read, payslips are made as before.
  let payCtx: PayItemContext | null = null
  try {
    payCtx = await loadPayItemContext(admin, companyId, ids, periodStart, periodEnd, (taxRows ?? []) as Record<string, unknown>[])
  } catch (err) {
    errors.push(`Allowances, claims and commission were not added: ${err instanceof Error ? err.message : String(err)}`)
  }

  for (const raw of chunk) {
    if (!isEligibleForPeriod(raw, periodStart, periodEnd)) { skipped++; continue }
    const existingPay = existingByEmployee.get(raw.id)
    if (body.only_missing && existingPay) { skipped++; continue }
    if (existingPay && existingPay.status !== 'pending') { skipped++; continue }

    const leaveRecords: LeaveSnapshot[] = (leaveBy.get(raw.id) ?? []).map(row => ({
      leaveType: payrollLeaveType(row.leave_type, maternityPaid),
      startDate: row.start_date,
      endDate: row.end_date,
      halfDayStart: Boolean(row.half_day_start),
      halfDayEnd: Boolean(row.half_day_end),
      totalDays: Number(row.total_days ?? 0),
      isApproved: true,
    }))
    const salaryHistory: SalaryHistoryEntry[] = (salaryBy.get(raw.id) ?? [])
      .map(row => ({
        effective_date: row.effective_date,
        monthly_salary: Number(row.monthly_salary ?? 0),
        hourly_rate: Number(row.hourly_rate ?? 0),
        daily_rate: Number(row.daily_rate ?? 0),
        created_at: row.created_at ?? null,
        kind: row.kind ?? null,
      }))
      .sort((a, b) => (a.effective_date < b.effective_date ? 1 : a.effective_date > b.effective_date ? -1 : 0))
    const ytdPrior = ytdFromRows(ytdBy.get(raw.id) ?? [])
    const absences: AbsenceSnapshot[] = (absenceBy.get(raw.id) ?? []).map(row => ({ date: row.date }))

    const shiftTemplate =
      (raw.shift_template_id ? templates.byId.get(raw.shift_template_id) : null) ??
      templates.defaultTemplate

    const overrides: PayslipOverrides | undefined = existingPay
      ? {
          payFullBaseSalary: existingPay.pay_full_base_salary ?? false,
          waivePenalties: existingPay.waive_penalties ?? false,
          manualPayeOverride: existingPay.manual_paye_override,
          manualAdjustment: existingPay.manual_adjustment,
          adjustmentNote: existingPay.adjustment_note,
          bonusAmount: existingPay.bonus_amount,
          bonusNote: existingPay.bonus_note,
        }
      : undefined

    const slip = calculatePayslip({
      employee: raw,
      settings,
      punches: punchesBy.get(raw.id) ?? [],
      periodStart,
      periodEnd,
      overrides,
      leaveRecords,
      absences,
      shiftTemplate,
      salaryHistory,
      ytdPrior,
      taxYears,
      publicHolidays,
      publicHolidayNames: holidayList.names,
      sundayHoliday: sundayHolidaySettings,
      sundayHolidayOverrides: sundayHolidayOverridesOf(existingPay?.sunday_holiday),
      overtimeRule: overtimeRules?.get(raw.id) ?? null,
    })
    if (!slip) { skipped++; continue }

    const figures = {
      period_start: slip.period_start,
      period_end: slip.period_end,
      regular_hours: slip.regular_hours,
      overtime_hours: slip.overtime_hours,
      working_days: slip.working_days,
      leave_days: slip.leave_days,
      unpaid_leave_days: slip.unpaid_leave_days,
      absent_days: slip.absent_days,
      regular_pay: slip.regular_pay,
      overtime_pay: slip.overtime_pay,
      base_salary: slip.base_salary,
      gross_pay: slip.gross_pay,
      deductions: slip.deductions,
      net_pay: slip.net_pay,
      pay_basis: slip.pay_basis,
      branch_label: slip.branch_label,
      cost_center: slip.cost_center,
      earnings_breakdown: slip.earnings_breakdown,
      deductions_breakdown: slip.deductions_breakdown,
      policy_snapshot: slip.policy_snapshot,
      ytd_json: slip.ytd_json,
      sunday_holiday: slip.sunday_holiday ? { ...slip.sunday_holiday, by: actorUserId } : null,
    }
    const who = `${raw.name} ${raw.surname}`

    if (existingPay) {
      const priorAudit = Array.isArray(existingPay.audit_log) ? existingPay.audit_log : []
      // Allowances, claims and commission on this payslip (undefined: could not be read, leave as they are).
      const slipItems = payCtx ? payItemsFor(payCtx, raw, existingPay.id, existingPay.pay_items) : undefined
      const hasLines = Boolean(existingPay.payslip_lines && typeof existingPay.payslip_lines === 'object')
      const benefitRowsNow = benefitsBy.get(raw.id) ?? []
      const courtNow = courtLinesFor(raw.id)
      let baseLines = hasLines ? existingPay.payslip_lines as Record<string, unknown> : (slipItems || benefitRowsNow.length > 0 || courtNow.length > 0 ? linesFromSlip(slip) : null)
      // Court orders: the app's lines follow the orders; a line HR changed stays (31 Dec 2026).
      if (baseLines && (courtNow.length > 0 || hasCourtOrderLines(baseLines))) baseLines = withCourtOrders(baseLines, courtNow)
      const otNow = workedOutOvertime(raw as { overtime_hourly_rate?: number | null }, slip, baseLines)
      const refreshOpts = {
        sundayHolidayNow: otNow.sundayHoliday,
        keepOvertime: !otNow.known,
        uifRatePercent: settings.uif_rate_percent,
        uifCeiling: settings.uif_ceiling_monthly,
        engineUnpaidDays: slip.unpaid_leave_days,
        previousUnpaidDays: hasLines ? (existingPay.unpaid_leave_days ?? 0) : slip.unpaid_leave_days,
        sundayHolidayDelta: hasLines ? (slip.sunday_holiday?.total ?? 0) - (parseSundayHoliday(existingPay.sunday_holiday)?.total ?? 0) : 0,
        ...(hasLines ? {} : { forceAutoPaye: true }),
        ...(slipItems !== undefined ? { payItems: slipItems, previousPayItems: parsePayItems(existingPay.pay_items) } : {}),
        previousBenefits: parseBenefits(existingPay.benefits),
      }
      // A saved salary line left at an earlier rate (the pay changed in salary history after this payslip was worked
      // out) follows the new rate; PAYE and UIF follow it when they were automatic (30 Dec 2026).
      let salaryNote: string | null = null
      let staleOpts: { forceAutoPaye?: boolean; previousGross?: number } = {}
      if (hasLines && baseLines) {
        const stale = staleSalaryLine({
          savedRegular: Number(baseLines.regular) || 0, engineRegular: Number(slip.regular_pay) || 0, basis: slip.pay_basis,
          history: salaryHistory, periodEnd, currentFallback: 0,
        })
        if (stale) {
          const before = payeFromCurrentTables(totalsFromLines(baseLines, companyId, raw), otNow.amount, raw.date_of_birth ?? null, raw, taxTableFor(periodEnd, taxYears), { ...refreshOpts, benefits: parseBenefits(existingPay.benefits) })
          staleOpts = { forceAutoPaye: Math.abs(before.paye - before.autoPaye) < 0.05, previousGross: before.gross }
          salaryNote = `Salary line R${(Number(baseLines.regular) || 0).toFixed(2)} to R${Number(slip.regular_pay).toFixed(2)}: pay in salary history changed from R${stale.oldRate.toFixed(2)} to R${stale.newRate.toFixed(2)}`
          baseLines = { ...baseLines, regular: Number(slip.regular_pay) }
        }
      }
      // Benefits for the month; a % of salary is worked on the salary line.
      const slipBenefits = benefitsForPeriod(benefitRowsNow, periodStart, periodEnd, Number(baseLines?.regular ?? slip.regular_pay) || 0)
      const typed = baseLines
        ? payeFromCurrentTables(totalsFromLines(baseLines, companyId, raw), otNow.amount, raw.date_of_birth ?? null, raw, taxTableFor(periodEnd, taxYears), { ...refreshOpts, ...staleOpts, benefits: slipBenefits })
        : null
      const patch = {
        ...figures,
        ...(typed
          ? {
              regular_pay: typed.regular,
              overtime_pay: typed.overtime,
              base_salary: typed.regular,
              gross_pay: typed.gross,
              deductions: typed.deductions,
              net_pay: typed.net,
              bonus_amount: typed.bonus,
              manual_adjustment: typed.loanDeduction,
              manual_paye_override: typed.paye,
              earnings_breakdown: typed.earnings,
              deductions_breakdown: typed.deductionLines,
              payslip_lines: typed.saved,
            }
          : {}),
        ...(slipItems !== undefined ? { pay_items: slipItems } : {}),
        benefits: slipBenefits.items.length > 0 ? slipBenefits : null,
        audit_log: [
          ...priorAudit,
          { action: 'refreshed', detail: `Month ${periodStart} to ${periodEnd} by user ${actorUserId}`, at: new Date().toISOString() },
          ...(salaryNote ? [{ action: 'salary line updated', detail: salaryNote, at: new Date().toISOString() }] : []),
        ],
      }
      updates.push(async () => {
        const { error } = await admin.from('payment_approvals').update(patch).eq('id', existingPay.id).eq('company_id', companyId)
        if (error) errors.push(`${who}: ${error.message}`)
        else {
          updated++
          if (slipItems !== undefined) {
            const linkErr = await linkPayslipClaims(admin, companyId, existingPay.id, slipItems)
            if (linkErr) errors.push(`${who}: claims not linked: ${linkErr}`)
          }
        }
      })
      continue
    }

    const priorSlip = priorBy.get(raw.id)
    const newId = crypto.randomUUID()
    const newItems = payCtx ? payItemsFor(payCtx, raw, newId, null) : undefined
    const newBenefitRows = benefitsBy.get(raw.id) ?? []
    let newBenefits: BenefitsOnSlip = NO_BENEFITS
    // Last month's lines carry over, except amounts for that month only: overtime, bonus, refund and
    // unpaid leave start again (23 Dec 2026). PAYE and UIF are worked out again when they were automatic.
    let carried: ReturnType<typeof payeFromCurrentTables> | null = null
    if (priorSlip?.payslip_lines && typeof priorSlip.payslip_lines === 'object') {
      const priorTyped = totalsFromLines(priorSlip.payslip_lines, companyId, raw)
      const priorBenefits = parseBenefits(priorSlip.benefits)
      const priorCheck = payeFromCurrentTables(priorTyped, priorTyped.overtime, raw.date_of_birth ?? null, raw, taxTableFor(priorSlip.period_start, taxYears),
        priorBenefits.items.length > 0 ? { uifRatePercent: settings.uif_rate_percent, uifCeiling: settings.uif_ceiling_monthly, benefits: priorBenefits } : undefined)
      const priorPayeAutomatic = priorCheck.paye !== priorTyped.paye || Math.abs(priorTyped.paye - priorCheck.autoPaye) < 0.05
      const fresh = withCourtOrders(withoutCourtOrderLines({
        ...priorSlip.payslip_lines,
        overtime: 0, bonus: 0, refund: 0, unpaidLeave: 0, unpaidLeaveDays: 0,
        unpaidAbsenceDates: [], overtimeLateOffsetDates: [], overtimeOwn: null,
        // Back pay and final pay are for one month only (30 Dec 2026).
        extraEarnings: withoutOneMonthLines((priorSlip.payslip_lines as { extraEarnings?: { id?: string; label?: string; amount?: number }[] }).extraEarnings),
      }), courtLinesFor(raw.id))
      newBenefits = benefitsForPeriod(newBenefitRows, periodStart, periodEnd, Number(fresh.regular ?? slip.regular_pay) || 0)
      carried = payeFromCurrentTables(totalsFromLines(fresh, companyId, raw), workedOutOvertime(raw as { overtime_hourly_rate?: number | null }, slip, null).amount, raw.date_of_birth ?? null, raw, taxTableFor(periodEnd, taxYears), {
        uifRatePercent: settings.uif_rate_percent,
        uifCeiling: settings.uif_ceiling_monthly,
        engineUnpaidDays: slip.unpaid_leave_days,
        previousUnpaidDays: 0,
        forceAutoPaye: priorPayeAutomatic,
        ...(newItems !== undefined ? { payItems: newItems, previousPayItems: null } : {}),
        benefits: newBenefits,
        previousBenefits: priorBenefits,
      })
    } else if (newItems || newBenefitRows.length > 0 || courtLinesFor(raw.id).length > 0) {
      // No earlier payslip: lines from the engine's figures, with the allowances, claims, commission and court orders added.
      carried = payeFromCurrentTables(totalsFromLines(withCourtOrders(linesFromSlip(slip), courtLinesFor(raw.id)), companyId, raw), workedOutOvertime(raw as { overtime_hourly_rate?: number | null }, slip, null).amount, raw.date_of_birth ?? null, raw, taxTableFor(periodEnd, taxYears), {
        uifRatePercent: settings.uif_rate_percent,
        uifCeiling: settings.uif_ceiling_monthly,
        engineUnpaidDays: slip.unpaid_leave_days,
        previousUnpaidDays: slip.unpaid_leave_days,
        forceAutoPaye: true,
        payItems: newItems ?? null,
        previousPayItems: null,
        benefits: (newBenefits = benefitsForPeriod(newBenefitRows, periodStart, periodEnd, Number(slip.regular_pay) || 0)),
      })
    }
    inserts.push({
      name: who,
      row: {
        ...figures,
        ...(carried
          ? {
              regular_pay: carried.regular,
              overtime_pay: carried.overtime,
              base_salary: carried.regular,
              gross_pay: carried.gross,
              deductions: carried.deductions,
              net_pay: carried.net,
              bonus_amount: carried.bonus,
              manual_adjustment: carried.loanDeduction,
              manual_paye_override: carried.paye,
              earnings_breakdown: carried.earnings,
              deductions_breakdown: carried.deductionLines,
              payslip_lines: { ...carried.saved, unpaidAbsenceDates: [], overtimeLateOffsetDates: [] },
              pay_full_base_salary: priorSlip?.pay_full_base_salary ?? false,
              waive_penalties: priorSlip?.waive_penalties ?? false,
            }
          : {}),
        id: newId,
        ...(newItems !== undefined ? { pay_items: newItems } : {}),
        ...(newBenefits.items.length > 0 ? { benefits: newBenefits } : {}),
        company_id: companyId,
        employee_id: slip.employee_id,
        audit_log: [
          ...slip.audit_log,
          { action: 'generated', detail: `By user ${actorUserId} via payroll-generate EF`, at: new Date().toISOString() },
        ],
        status: 'pending',
        shared_with_employee: false,
      },
    })
  }

  // New payslips: one insert for the chunk; if that fails, one by one so a single bad row
  // does not stop everyone else.
  if (inserts.length > 0) {
    const { error } = await admin.from('payment_approvals').insert(inserts.map(i => i.row))
    if (!error) generated += inserts.length
    else {
      await runLimited(inserts.map(item => async () => {
        const { error: oneErr } = await admin.from('payment_approvals').insert(item.row)
        if (oneErr) errors.push(`${item.name}: ${oneErr.message}`)
        else generated++
      }), 8)
    }
  }
  // Claims on new payslips are linked to them, so no other payslip pays them.
  await runLimited(inserts.filter(i => (parsePayItems(i.row.pay_items)?.claims.length ?? 0) > 0).map(i => async () => {
    const linkErr = await linkPayslipClaims(admin, companyId, String(i.row.id), parsePayItems(i.row.pay_items))
    if (linkErr) errors.push(`${i.name}: claims not linked: ${linkErr}`)
  }), 8)
  await runLimited(updates, 8)

  return json({ ok: true, generated, updated, skipped, errors, total, processed: offset + chunk.length, next_offset: nextOffset })
}

async function handleRecalculate(
  admin: SupabaseClient,
  userClient: SupabaseClient,
  body: RequestBody,
  actorUserId: string
) {
  const { company_id: companyId, payment_id: paymentId } = body
  if (!paymentId) return json({ ok: false, error: 'Missing payment_id for recalculate.' }, 400)

  const { data: payment, error: payErr } = await admin
    .from('payment_approvals')
    .select('*')
    .eq('id', paymentId)
    .eq('company_id', companyId)
    .maybeSingle()
  if (payErr) return json({ ok: false, error: payErr.message }, 500)
  if (!payment) return json({ ok: false, error: 'Payslip not found.' }, 404)
  if (payment.status !== 'pending') {
    return json({ ok: false, error: 'Only pending payslips can be recalculated.' }, 400)
  }

  const { data: lockRow, error: lockErr } = await admin
    .from('payroll_period_locks')
    .select('company_id')
    .eq('company_id', companyId)
    .eq('period_start', payment.period_start)
    .eq('period_end', payment.period_end)
    .maybeSingle()
  if (lockErr) return json({ ok: false, error: lockErr.message }, 500)
  if (lockRow) {
    return json({ ok: false, error: 'This payroll period is locked and cannot be recalculated.' }, 409)
  }

  const settingsRes = await loadSettings(userClient, companyId)
  if (!settingsRes.ok) return json({ ok: false, error: settingsRes.message }, 400)

  const { data: emp, error: empErr } = await admin
    .from('employees')
    .select(EMP_SELECT)
    .eq('id', payment.employee_id)
    .maybeSingle()
  if (empErr) return json({ ok: false, error: empErr.message }, 500)
  if (!emp) return json({ ok: false, error: 'Employee not found.' }, 404)

  const { data: punches } = await admin
    .from('time_punches')
    .select('employee_id, type, date_time')
    .eq('company_id', companyId)
    .eq('employee_id', payment.employee_id)
    .gte('date_time', `${payment.period_start}T00:00:00`)
    .lte('date_time', `${payment.period_end}T23:59:59`)

  const { data: taxRows } = await admin.from('payroll_tax_years').select('*')
  const taxYears = ((taxRows ?? []) as Record<string, unknown>[]).map(taxYearFromRow).filter((t): t is TaxYearTable => t != null)
  const holidayList = await loadPublicHolidaysNamed(admin, payment.period_start, payment.period_end)
  const publicHolidays = holidayList.dates
  const maternityPaid = await loadMaternityPaid(admin, companyId)
  const sundayHolidaySettings = await loadSundayHolidaySettings(admin, companyId)
  const overtimeRules = await loadOvertimeApprovals(admin, companyId, [payment.employee_id], payment.period_start, payment.period_end)
  const [leaveRecordsRaw, salaryHistory, ytdPrior, absences, templates] = await Promise.all([
    loadLeaveRecordsInPeriod(admin, companyId, payment.employee_id, payment.period_start, payment.period_end),
    loadSalaryHistory(admin, companyId, payment.employee_id),
    loadYtdPrior(admin, companyId, payment.employee_id, payment.period_start),
    loadAbsencesInPeriod(admin, companyId, payment.employee_id, payment.period_start, payment.period_end),
    loadShiftTemplates(admin, companyId),
  ])

  const leaveRecords = leaveRecordsRaw.map(l => ({ ...l, leaveType: payrollLeaveType(l.leaveType, maternityPaid) }))
  const overrides = body.overrides ?? {}
  const mergedOverrides: PayslipOverrides = {
    payFullBaseSalary: overrides.payFullBaseSalary ?? payment.pay_full_base_salary ?? false,
    waivePenalties: overrides.waivePenalties ?? payment.waive_penalties ?? false,
    manualPayeOverride:
      overrides.manualPayeOverride !== undefined ? overrides.manualPayeOverride : payment.manual_paye_override,
    manualAdjustment:
      overrides.manualAdjustment !== undefined ? overrides.manualAdjustment : payment.manual_adjustment,
    adjustmentNote:
      overrides.adjustmentNote !== undefined ? overrides.adjustmentNote : payment.adjustment_note,
    bonusAmount: overrides.bonusAmount !== undefined ? overrides.bonusAmount : payment.bonus_amount,
    bonusNote: overrides.bonusNote !== undefined ? overrides.bonusNote : payment.bonus_note,
  }

  const empRow = emp as EngineEmployee
  // Salary history is written by the database whenever pay rates change on the profile (30 Dec 2026), not here.
  const shiftTemplate =
    (empRow.shift_template_id ? templates.byId.get(empRow.shift_template_id) : null) ??
    templates.defaultTemplate

  const slip = calculatePayslip({
    employee: empRow,
    settings: settingsRes.settings,
    punches: (punches ?? []) as PunchLike[],
    periodStart: payment.period_start,
    periodEnd: payment.period_end,
    overrides: mergedOverrides,
    leaveRecords,
    absences,
    shiftTemplate,
    salaryHistory,
    ytdPrior,
    taxYears,
    publicHolidays,
    publicHolidayNames: holidayList.names,
    sundayHoliday: sundayHolidaySettings,
    sundayHolidayOverrides: sundayHolidayOverridesOf((payment as { sunday_holiday?: unknown }).sunday_holiday),
    overtimeRule: overtimeRules?.get(payment.employee_id) ?? null,
  })
  if (!slip) return json({ ok: false, error: 'Could not calculate payslip for this employee/period.' }, 400)

  const priorAudit = Array.isArray(payment.audit_log) ? payment.audit_log : []
  // Allowances, claims and commission on this payslip (23 Dec 2026); the payslip screen puts them in the lines.
  let recalcItems: PayItems | null | undefined
  try {
    const ctx = await loadPayItemContext(admin, companyId, [payment.employee_id], payment.period_start, payment.period_end, (taxRows ?? []) as Record<string, unknown>[])
    recalcItems = payItemsFor(ctx, { id: payment.employee_id }, paymentId, (payment as { pay_items?: unknown }).pay_items)
  } catch {
    recalcItems = undefined
  }
  const { error: updErr } = await admin
    .from('payment_approvals')
    .update({
      ...(recalcItems !== undefined ? { pay_items: recalcItems } : {}),
      regular_hours: slip.regular_hours,
      overtime_hours: slip.overtime_hours,
      working_days: slip.working_days,
      leave_days: slip.leave_days,
      unpaid_leave_days: slip.unpaid_leave_days,
      absent_days: slip.absent_days,
      regular_pay: slip.regular_pay,
      overtime_pay: slip.overtime_pay,
      base_salary: slip.base_salary,
      gross_pay: slip.gross_pay,
      deductions: slip.deductions,
      net_pay: slip.net_pay,
      pay_basis: slip.pay_basis,
      branch_label: slip.branch_label,
      cost_center: slip.cost_center,
      earnings_breakdown: slip.earnings_breakdown,
      deductions_breakdown: slip.deductions_breakdown,
      policy_snapshot: slip.policy_snapshot,
      ytd_json: slip.ytd_json,
      sunday_holiday: slip.sunday_holiday ? { ...slip.sunday_holiday, by: actorUserId } : null,
      pay_full_base_salary: mergedOverrides.payFullBaseSalary ?? false,
      waive_penalties: mergedOverrides.waivePenalties ?? false,
      manual_paye_override: mergedOverrides.manualPayeOverride ?? null,
      manual_adjustment: mergedOverrides.manualAdjustment ?? null,
      bonus_amount: mergedOverrides.bonusAmount ?? null,
      audit_log: [
        ...priorAudit,
        ...slip.audit_log,
        {
          action: 'recalculated',
          detail: `By user ${actorUserId} via payroll-generate EF (server). absence pay ${mergedOverrides.waivePenalties ? 'on' : 'off'}`,
          at: new Date().toISOString(),
        },
      ],
    })
    .eq('id', paymentId)
  if (updErr) return json({ ok: false, error: updErr.message }, 500)
  if (recalcItems !== undefined) {
    const linkErr = await linkPayslipClaims(admin, companyId, paymentId, recalcItems)
    if (linkErr) return json({ ok: false, error: `Claims not linked: ${linkErr}` }, 500)
  }

  return json({ ok: true })
}

async function handleSaveLines(
  admin: SupabaseClient,
  body: RequestBody,
  actorUserId: string
) {
  const { company_id: companyId, payment_id: paymentId } = body
  if (!paymentId) return json({ ok: false, error: 'Missing payment_id.' }, 400)
  if (!body.lines || typeof body.lines !== 'object') return json({ ok: false, error: 'Missing payslip amounts.' }, 400)

  const { data: payment, error: payErr } = await admin
    .from('payment_approvals')
    .select('id, employee_id, company_id, status, period_start, period_end, audit_log, payslip_lines, pay_items')
    .eq('id', paymentId)
    .eq('company_id', companyId)
    .maybeSingle()
  if (payErr) return json({ ok: false, error: payErr.message }, 500)
  if (!payment) return json({ ok: false, error: 'Payslip not found.' }, 404)
  if (payment.status !== 'pending') return json({ ok: false, error: 'Only a pending payslip can be edited.' }, 400)
  // Allowances, claims and commission lines always come from the payslip's pay items (23 Dec 2026).
  body.lines = { ...body.lines, extraEarnings: mergePayItemLines(parseExtraLines(body.lines.extraEarnings), parsePayItems(payment.pay_items)) }

  const { data: lockRow, error: lockErr } = await admin
    .from('payroll_period_locks')
    .select('company_id')
    .eq('company_id', companyId)
    .eq('period_start', payment.period_start)
    .eq('period_end', payment.period_end)
    .maybeSingle()
  if (lockErr) return json({ ok: false, error: lockErr.message }, 500)
  if (lockRow) return json({ ok: false, error: 'This payroll period is locked.' }, 409)

  const { data: emp, error: empErr } = await admin
    .from('employees')
    .select('work_days_weekly, daily_hours, daily_rate, hourly_rate, medical_aid_deduction, pension_deduction, union_deduction')
    .eq('id', payment.employee_id)
    .eq('company_id', companyId)
    .maybeSingle()
  if (empErr) return json({ ok: false, error: empErr.message }, 500)
  const totals = totalsFromLines(body.lines, companyId, emp as EmployeeDeductionFields | null)
  const existingLines = payment.payslip_lines && typeof payment.payslip_lines === 'object' && !Array.isArray(payment.payslip_lines)
    ? payment.payslip_lines as Record<string, unknown>
    : null
  const existingOffset = existingLines?.overtimeLateOffsetDates
  const keptOffset = !Array.isArray(body.lines.overtimeLateOffsetDates) && Array.isArray(existingOffset)
    ? existingOffset.filter((day): day is string => typeof day === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(day))
    : null
  const offsetLines = keptOffset ? { ...totals.saved, overtimeLateOffsetDates: keptOffset } : totals.saved
  // HR's own overtime total: kept when a save does not send it (23 Dec 2026).
  const sentOwn = Object.prototype.hasOwnProperty.call(body.lines, 'overtimeOwn')
  const oldOwn = typeof existingLines?.overtimeOwn === 'number' ? Math.round(Number(existingLines.overtimeOwn) * 100) / 100 : null
  const ownLines = !sentOwn && oldOwn !== null ? { ...offsetLines, overtimeOwn: oldOwn } : offsetLines
  // Court order amounts the app put on the payslip are kept when a save does not send them (31 Dec 2026).
  const oldAuto = existingLines?.courtOrderAuto
  const savedLines = !Object.prototype.hasOwnProperty.call(body.lines, 'courtOrderAuto') && oldAuto && typeof oldAuto === 'object' && !Array.isArray(oldAuto)
    ? { ...ownLines, courtOrderAuto: oldAuto } : ownLines
  const newOwn = typeof (savedLines as { overtimeOwn?: number }).overtimeOwn === 'number' ? (savedLines as { overtimeOwn: number }).overtimeOwn : null
  const workedOutRaw = Number((body.lines as Record<string, unknown>).overtimeWorkedOut)
  const workedOut = Number.isFinite(workedOutRaw) && workedOutRaw >= 0 ? workedOutRaw : null
  const randText = (n: number) => `R${n.toFixed(2)}`
  const ownNote = newOwn !== oldOwn
    ? (newOwn !== null
        ? ` Own overtime total ${randText(newOwn)}${workedOut !== null ? ` (worked out ${randText(workedOut)})` : ''}`
        : ` Overtime put back to the worked-out total${workedOut !== null ? ` ${randText(workedOut)}` : ''}`)
    : ''

  const daily = Number(emp?.daily_rate) || 0
  const hourly = Number(emp?.hourly_rate) || 0
  // The UIF on a payslip is kept as the person's fixed UIF only when HR typed it (23 Dec 2026). Copying it on every
  // save froze UIF at an old amount when pay changed.
  // A payslip's salary line is for that month only (30 Dec 2026): saving a payslip no longer changes the person's
  // monthly salary (a part month or hourly pay used to overwrite it). Salary changes are made on the employee profile,
  // where the database records them in salary history.
  if ((body.lines as Record<string, unknown>).uifTyped === true) {
    const { error: uifErr } = await admin
      .from('employees')
      .update({ uif_fixed_amount: lineAmount(body.lines.uif) })
      .eq('id', payment.employee_id)
      .eq('company_id', companyId)
    if (uifErr) return json({ ok: false, error: uifErr.message }, 500)
  }

  const priorAudit = Array.isArray(payment.audit_log) ? payment.audit_log : []
  const { error: updErr } = await admin
    .from('payment_approvals')
    .update({
      regular_pay: totals.regular,
      overtime_pay: totals.overtime,
      base_salary: totals.regular,
      gross_pay: totals.gross,
      deductions: totals.deductions,
      net_pay: totals.net,
      bonus_amount: totals.bonus,
      bonus_note: totals.bonus > 0 ? 'Bonus' : null,
      manual_adjustment: totals.loanDeduction,
      adjustment_note: totals.loanDeduction > 0 ? 'Loan Deduction' : null,
      manual_paye_override: totals.paye,
      earnings_breakdown: totals.earnings,
      deductions_breakdown: totals.deductionLines,
      payslip_lines: savedLines,
      // Sunday / public holiday days from the payslip screen, stamped with who saved them (23 Dec 2026).
      ...(body.lines && Object.prototype.hasOwnProperty.call(body.lines, 'sundayHoliday')
        ? { sunday_holiday: (() => { const sh = parseSundayHoliday((body.lines as Record<string, unknown>).sundayHoliday); return sh ? { ...sh, by: actorUserId } : null })() }
        : {}),
      pay_full_base_salary: body.overrides?.payFullBaseSalary ?? false,
      waive_penalties: body.overrides?.waivePenalties ?? false,
      audit_log: [
        ...priorAudit,
        {
          action: 'amounts updated',
          detail: `Payslip amounts edited by user ${actorUserId}. absence pay ${body.overrides?.waivePenalties ? 'on' : 'off'}${ownNote ? `.${ownNote}` : ''}`,
          at: new Date().toISOString(),
        },
      ],
    })
    .eq('id', paymentId)
    .eq('company_id', companyId)
  if (updErr) return json({ ok: false, error: updErr.message }, 500)

  return json({
    ok: true,
    gross_pay: totals.gross,
    deductions: totals.deductions,
    net_pay: totals.net,
  })
}

/** The Claims tab on a payslip: claims / commission left off, one-off allowances, commission typed by HR (23 Dec 2026). */
async function handleSavePayItems(
  admin: SupabaseClient,
  userClient: SupabaseClient,
  body: RequestBody,
  actorUserId: string
) {
  const { company_id: companyId, payment_id: paymentId } = body
  if (!paymentId) return json({ ok: false, error: 'Missing payment_id.' }, 400)
  const edit = body.pay_items_edit ?? {}

  const { data: payment, error: payErr } = await admin.from('payment_approvals').select('*')
    .eq('id', paymentId).eq('company_id', companyId).maybeSingle()
  if (payErr) return json({ ok: false, error: payErr.message }, 500)
  if (!payment) return json({ ok: false, error: 'Payslip not found.' }, 404)
  if (payment.status !== 'pending') return json({ ok: false, error: 'Only a pending payslip can be changed.' }, 400)
  const { data: lockRow } = await admin.from('payroll_period_locks').select('company_id')
    .eq('company_id', companyId).eq('period_start', payment.period_start).eq('period_end', payment.period_end).maybeSingle()
  if (lockRow) return json({ ok: false, error: 'This payroll period is locked.' }, 409)

  const settingsRes = await loadSettings(userClient, companyId)
  if (!settingsRes.ok) return json({ ok: false, error: settingsRes.message }, 400)
  const { data: emp, error: empErr } = await admin.from('employees').select(EMP_SELECT).eq('id', payment.employee_id).eq('company_id', companyId).maybeSingle()
  if (empErr) return json({ ok: false, error: empErr.message }, 500)
  if (!emp) return json({ ok: false, error: 'Employee not found.' }, 404)
  const { data: taxRows } = await admin.from('payroll_tax_years').select('*')
  const taxYears = ((taxRows ?? []) as Record<string, unknown>[]).map(taxYearFromRow).filter((t): t is TaxYearTable => t != null)

  const uuidList = (v: unknown) => Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && /^[0-9a-f-]{36}$/i.test(x)).slice(0, 500) : undefined
  const money = (v: unknown) => { const n = Math.round(Number(v) * 100) / 100; return Number.isFinite(n) && n > 0 && n < 1_000_000 ? n : null }
  const text = (v: unknown, fallback: string) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, 60) : fallback)
  const newId = (prefix: string, v: unknown) => (typeof v === 'string' && /^[a-z]{1,3}:[0-9a-f-]{36}$/i.test(v) ? v : `${prefix}:${crypto.randomUUID()}`)

  const ctx = await loadPayItemContext(admin, companyId, [payment.employee_id], payment.period_start, payment.period_end, (taxRows ?? []) as Record<string, unknown>[])
  const stored = parsePayItems(payment.pay_items)
  const base = stored ?? buildPayItems({ existing: null, allowances: [], claims: [], commissionDue: [], rates: ctx.rates })

  let oneOffs = base.allowances.filter(i => i.source === 'payslip')
  if (edit.one_offs !== undefined) {
    if (!Array.isArray(edit.one_offs) || edit.one_offs.length > 50) return json({ ok: false, error: 'Too many one-off amounts.' }, 400)
    oneOffs = []
    for (const raw of edit.one_offs as Record<string, unknown>[]) {
      const kind = raw?.kind
      if (kind !== 'travel_allowance' && kind !== 'taxable_allowance' && kind !== 'subsistence' && kind !== 'reimbursement') return json({ ok: false, error: 'Choose what kind of amount it is.' }, 400)
      const amount = money(raw.amount)
      if (amount === null) return json({ ok: false, error: 'Type an amount above R0.' }, 400)
      const nights = Math.round(Number(raw.nights ?? 0))
      if (kind === 'subsistence' && !(nights >= 1 && nights <= 62)) return json({ ok: false, error: 'Type how many nights away (1 to 62).' }, 400)
      oneOffs.push(oneOffItem({
        kind, id: newId('o', raw.id), label: text(raw.label, ''), amount,
        nights: kind === 'subsistence' ? nights : undefined, meals: raw.meals !== false, business80: raw.business80 === true,
      }, ctx.rates))
    }
  }
  let hrCommission = base.commission.filter(i => i.source === 'hr')
  if (edit.hr_commission !== undefined) {
    if (!Array.isArray(edit.hr_commission) || edit.hr_commission.length > 50) return json({ ok: false, error: 'Too many commission amounts.' }, 400)
    hrCommission = []
    for (const raw of edit.hr_commission as Record<string, unknown>[]) {
      const amount = money(raw?.amount)
      if (amount === null) return json({ ok: false, error: 'Type a commission amount above R0.' }, 400)
      hrCommission.push(commissionItem({
        id: newId('hr', raw.id), label: text(raw.label, 'Commission'), amount, source: 'hr',
        detail: typeof raw.detail === 'string' && raw.detail.trim() ? raw.detail.trim().slice(0, 120) : 'Typed by HR',
      }))
    }
  }
  const edited = withTotals({
    allowances: [...base.allowances.filter(i => i.source !== 'payslip'), ...oneOffs],
    claims: base.claims,
    commission: [...base.commission.filter(i => i.source !== 'hr'), ...hrCommission],
    excluded_claims: uuidList(edit.excluded_claims) ?? base.excluded_claims,
    excluded_commission: uuidList(edit.excluded_commission) ?? base.excluded_commission,
  })
  const items = payItemsFor(ctx, { id: payment.employee_id }, paymentId, edited)

  const hasLines = Boolean(payment.payslip_lines && typeof payment.payslip_lines === 'object' && !Array.isArray(payment.payslip_lines))
  const baseLines = hasLines
    ? payment.payslip_lines as Record<string, unknown>
    : linesFromSlip({ regular_pay: Number(payment.regular_pay ?? 0), overtime_pay: Number(payment.overtime_pay ?? 0), unpaid_leave_days: Number(payment.unpaid_leave_days ?? 0), deductions_breakdown: Array.isArray(payment.deductions_breakdown) ? payment.deductions_breakdown : [] })
  const raw = emp as EmployeeRow
  const typed = totalsFromLines(baseLines, companyId, raw)
  const res = payeFromCurrentTables(typed, typed.overtime, raw.date_of_birth ?? null, raw, taxTableFor(payment.period_end, taxYears), {
    uifRatePercent: settingsRes.settings.uif_rate_percent,
    uifCeiling: settingsRes.settings.uif_ceiling_monthly,
    ...(hasLines ? {} : { forceAutoPaye: true }),
    payItems: items,
    previousPayItems: stored,
    // The payslip's company contributions and fringe benefits stay in PAYE and UIF (30 Dec 2026).
    benefits: parseBenefits((payment as { benefits?: unknown }).benefits),
  })
  const priorAudit = Array.isArray(payment.audit_log) ? payment.audit_log : []
  const { error: updErr } = await admin.from('payment_approvals').update({
    regular_pay: res.regular, overtime_pay: res.overtime, base_salary: res.regular, gross_pay: res.gross,
    deductions: res.deductions, net_pay: res.net, bonus_amount: res.bonus, manual_adjustment: res.loanDeduction,
    manual_paye_override: res.paye, earnings_breakdown: res.earnings, deductions_breakdown: res.deductionLines,
    payslip_lines: res.saved, pay_items: items,
    audit_log: [...priorAudit, {
      action: 'pay items updated',
      detail: `Allowances, claims and commission changed by user ${actorUserId}: ${items ? `R${items.totals.amount.toFixed(2)} (R${items.totals.taxable.toFixed(2)} taxed)` : 'none'}`,
      at: new Date().toISOString(),
    }],
  }).eq('id', paymentId).eq('company_id', companyId)
  if (updErr) return json({ ok: false, error: updErr.message }, 500)
  const linkErr = await linkPayslipClaims(admin, companyId, paymentId, items)
  if (linkErr) return json({ ok: false, error: `Claims not linked: ${linkErr}` }, 500)
  return json({ ok: true, pay_items: items, gross_pay: res.gross, deductions: res.deductions, net_pay: res.net })
}

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS })
  if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405)

  try {
    const authHeader = req.headers.get('Authorization')
    if (!authHeader) return json({ error: 'Missing Authorization' }, 401)

    const supabaseUrl = Deno.env.get('SUPABASE_URL')!
    const anonKey = Deno.env.get('SUPABASE_ANON_KEY')!
    const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!

    const userClient = createClient(supabaseUrl, anonKey, {
      global: { headers: { Authorization: authHeader } },
    })
    const {
      data: { user },
      error: userError,
    } = await userClient.auth.getUser()
    if (userError || !user) return json({ error: 'Invalid session' }, 401)

    const body = (await req.json()) as RequestBody
    if (!body.company_id || !body.action) {
      return json({ error: 'Missing company_id or action' }, 400)
    }
    if (body.action !== 'generate' && body.action !== 'recalculate' && body.action !== 'save_lines' && body.action !== 'save_pay_items') {
      return json({ error: 'action must be "generate", "recalculate", "save_lines" or "save_pay_items"' }, 400)
    }
    if (body.action === 'generate' && (!body.period_start || !body.period_end)) {
      return json({ error: 'Missing period_start or period_end' }, 400)
    }

    const admin = createClient(supabaseUrl, serviceKey, {
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    })

    const { data: actor } = await admin
      .from('employees')
      .select('id, access_level')
      .eq('user_id', user.id)
      .eq('company_id', body.company_id)
      .eq('is_active', true)
      .maybeSingle()
    const level = (actor?.access_level ?? '').toLowerCase()
    if (!actor || !['owner', 'hr', 'hr_admin', 'admin'].includes(level)) {
      return json({ error: 'Not authorized' }, 403)
    }

    if (body.action === 'generate') {
      return await handleGenerate(admin, userClient, body, user.id)
    }
    if (body.action === 'save_lines') {
      return await handleSaveLines(admin, body, user.id)
    }
    if (body.action === 'save_pay_items') {
      return await handleSavePayItems(admin, userClient, body, user.id)
    }
    return await handleRecalculate(admin, userClient, body, user.id)
  } catch (err) {
    console.error('payroll-generate error:', err)
    return json({ error: err instanceof Error ? err.message : String(err) }, 500)
  }
})
