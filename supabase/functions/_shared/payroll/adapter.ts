/**
 * Server-side port of `kaisync-web/src/lib/payroll-engine.ts` — thin adapter over
 * `calculator.ts` that maps the DB's flat `employees` row + `PayrollSettings` prefs
 * shape to the calculator's structured inputs, and back to the `payment_approvals`
 * row shape. Kept logic-identical to the web adapter (relative imports only);
 * `policy_snapshot.source` is `'kaisync-web-payroll-engine-v2-server'` so persisted
 * payslips are distinguishable as server-calculated (non-repudiation).
 */

import { approvedOvertimeHours, type OvertimeRule } from './overtime-approval.ts'
import type { PayrollSettings } from './prefs.ts'
import type { PayrollLineItem } from './types.ts'
import {
  buildPolicyFromSettings,
  calculate,
  resolveHourlyRate,
  resolvePayBasis,
  sumPunchHours,
  type AbsenceSnapshot,
  type EmployeeSnapshot,
  type LeaveSnapshot,
  type PayBasis,
  type PunchLike,
} from './calculator.ts'
import type { YtdTotals } from './irp5.ts'
import type { TaxYearTable } from './sars-paye.ts'
import type { SalaryHistoryEntry } from './salary-resolver.ts'
import { buildTemplateAwareSessions } from './sessions-from-punches.ts'
import { resolveAsOf } from './salary-resolver.ts'
import {
  annualEarningsOf,
  storeSundayHoliday,
  sundayHolidayRows,
  type SundayHolidayCompanySettings,
  type SundayHolidayOverride,
  type SundayHolidayRule,
  type SundayHolidayStored,
} from './sunday-holiday.ts'
import type { ShiftTemplateLike } from './punch-session.ts'

export type { LeaveSnapshot, PunchLike, SalaryHistoryEntry, ShiftTemplateLike }

export type EngineEmployee = {
  id: string
  name: string
  surname: string
  monthly_salary: number | null
  hourly_rate: number | null
  daily_rate: number | null
  daily_hours: number | null
  pay_by_hour: boolean | null
  pay_basis: string | null
  uif_exempt: boolean | null
  paye_rate_percent: number | null
  medical_aid_deduction: number | null
  /** People on the medical aid besides the employee (PAYE medical credit). */
  medical_aid_dependants?: number | null
  pension_deduction: number | null
  union_deduction: number | null
  department: string | null
  cost_center?: string | null
  branch?: string | null
  worker_type: string | null
  employment_date?: string | null
  termination_date?: string | null
  date_of_birth?: string | null
  paye_fixed_amount?: number | null
  uif_rate_percent?: number | null
  uif_fixed_amount?: number | null
  tax_directive_rate_percent?: number | null
  pay_full_monthly_salary?: boolean | null
  overtime_rate?: number | null
  work_days_weekly?: number | null
  shift_template_id?: string | null
  /** Sunday / public holiday rule (BCEA s16, s18): company | senior_manager | agreement. */
  sunday_holiday_rule?: string | null
  sunday_holiday_agreement?: string | null
  sunday_holiday_agreement_sunday?: number | null
  sunday_holiday_agreement_holiday?: number | null
}

export type PayslipOverrides = {
  payFullBaseSalary?: boolean
  waivePenalties?: boolean
  manualPayeOverride?: number | null
  manualAdjustment?: number | null
  adjustmentNote?: string | null
  bonusAmount?: number | null
  bonusNote?: string | null
}

export type EnginePayslip = {
  employee_id: string
  period_start: string
  period_end: string
  regular_hours: number
  overtime_hours: number
  working_days: number
  leave_days: number
  unpaid_leave_days: number
  absent_days: number
  regular_pay: number
  overtime_pay: number
  base_salary: number
  gross_pay: number
  deductions: number
  net_pay: number
  pay_basis: string
  branch_label: string | null
  cost_center: string | null
  earnings_breakdown: PayrollLineItem[]
  deductions_breakdown: PayrollLineItem[]
  policy_snapshot: Record<string, unknown>
  ytd_json: { gross_pay: number; paye: number; uif: number; net_pay: number }
  audit_log: { action: string; detail: string | null; at: string }[]
  /** Sunday / public holiday days worked (pay is inside overtime_pay); null when there are none. */
  sunday_holiday: SundayHolidayStored | null
}

export { sumPunchHours }

function mapPayBasisIn(emp: EngineEmployee): PayBasis | undefined {
  const raw = (emp.pay_basis ?? '').toLowerCase()
  // "daily" does not contain "day", so test for both spellings.
  const isDaily = raw.includes('daily') || raw.includes('day')
  // "Pay by hour/day" covers both hourly and day-rate staff; pay_basis says which.
  // It used to return hourly for both, so day-rate staff were paid by the hour (23 Oct 2026).
  if (emp.pay_by_hour) return isDaily ? 'daily' : 'hourly'
  if (raw.includes('hour')) return 'hourly'
  if (isDaily) return 'daily'
  if (raw.includes('month') || raw.includes('salary')) return 'monthly_salary'
  return undefined
}

function mapPayBasisOut(basis: PayBasis): string {
  return basis === 'monthly_salary' ? 'monthly' : basis
}

function buildEmployeeSnapshot(emp: EngineEmployee, dailyHours: number): EmployeeSnapshot {
  return {
    id: emp.id,
    monthlySalary: emp.monthly_salary ?? 0,
    hourlyRate: emp.hourly_rate ?? 0,
    dailyRate: emp.daily_rate ?? 0,
    dailyHours,
    workDaysWeekly: emp.work_days_weekly ?? 5,
    overtimeRate: emp.overtime_rate ?? 0,
    payBasis: mapPayBasisIn(emp),
    payeRatePercent: emp.paye_rate_percent ?? null,
    uifExempt: Boolean(emp.uif_exempt),
    employmentDate: emp.employment_date ?? null,
    terminationDate: emp.termination_date ?? null,
    workerType: emp.worker_type ?? null,
    medicalAidDeduction: emp.medical_aid_deduction ?? 0,
    medicalAidDependants: emp.medical_aid_dependants ?? 0,
    pensionDeduction: emp.pension_deduction ?? 0,
    unionDeduction: emp.union_deduction ?? 0,
    payFullMonthlySalary: Boolean(emp.pay_full_monthly_salary),
    payeFixedAmount: emp.paye_fixed_amount ?? 0,
    uifRatePercent: emp.uif_rate_percent ?? null,
    uifFixedAmount: emp.uif_fixed_amount ?? 0,
    dateOfBirth: emp.date_of_birth ?? null,
    taxDirectiveRatePercent: emp.tax_directive_rate_percent ?? null,
    costCenter: emp.cost_center ?? emp.department ?? null,
  }
}

export function calculatePayslip(input: {
  employee: EngineEmployee
  settings: PayrollSettings
  punches: PunchLike[]
  periodStart: string
  periodEnd: string
  overrides?: PayslipOverrides
  paidLeaveDays?: number
  unpaidLeaveDays?: number
  absentDays?: number
  leaveRecords?: LeaveSnapshot[]
  absences?: AbsenceSnapshot[]
  shiftTemplate?: ShiftTemplateLike | null
  salaryHistory?: SalaryHistoryEntry[] | null
  ytdPrior?: { gross_pay: number; paye: number; uif: number; net_pay: number }
  /** SARS figures by tax year (payroll_tax_years); built-in copy when missing. */
  taxYears?: TaxYearTable[] | null
  /** South African public holidays in the period (sa_public_holidays: the Act's days, Sunday->Monday, declared days). */
  publicHolidays?: string[] | null
  /** Names of those holidays by date, for the payslip. */
  publicHolidayNames?: Record<string, string> | null
  /** Sunday / public holiday pay setting (company). Omit to leave Sunday / public holiday work out. */
  sundayHoliday?: SundayHolidayCompanySettings | null
  /** HR's amounts and reasons already on this payslip, kept when it is worked out again. */
  sundayHolidayOverrides?: SundayHolidayOverride[] | null
  /** Overtime approval (31 Dec 2026): with the company setting on, only approved overtime hours are paid. */
  overtimeRule?: OvertimeRule | null
}): EnginePayslip | null {
  const emp = input.employee
  const settings = input.settings
  const overrides = input.overrides ?? {}
  const dailyHours = emp.daily_hours && emp.daily_hours > 0 ? emp.daily_hours : 8

  const snapshot = buildEmployeeSnapshot(emp, dailyHours)
  const basePolicy = buildPolicyFromSettings(settings)
  // Public holidays: the South African list from the server plus any extra dates in Payroll settings.
  const policy = {
    ...basePolicy,
    publicHolidays: [...new Set([...basePolicy.publicHolidays, ...(input.publicHolidays ?? [])])].sort(),
    taxYears: input.taxYears ?? null,
  }
  const clockedSessions = buildTemplateAwareSessions(
    input.punches,
    emp.id,
    input.periodStart,
    input.periodEnd,
    {
      shiftTemplate: input.shiftTemplate ?? null,
      lateThresholdMinutes: settings.late_threshold_minutes,
      otStartAfterMinutes: settings.ot_start_after_minutes,
      dailyHours,
      timeZone: settings.company_timezone,
    },
  )
  // Overtime approval: each day's overtime is capped at what HR approved (nothing when not decided). Setting off: as clocked.
  const rule = input.overtimeRule ?? null
  const sessions = rule && rule.needed
    ? clockedSessions.map(s => ({ ...s, overtimeHours: approvedOvertimeHours(s.date, s.overtimeHours, rule) }))
    : clockedSessions
  const otMultiplier = settings.overtime_multiplier > 0 ? settings.overtime_multiplier : 1.5

  // Sunday / public holiday work (BCEA s16, s18), 23 Dec 2026: a top-up on what the payslip already
  // pays for that day, paid inside Overtime. Same working-out as the payslip screen.
  let sundayHoliday: SundayHolidayStored | null = null
  if (input.sundayHoliday) {
    const asOf = resolveAsOf(snapshot.monthlySalary, snapshot.hourlyRate, snapshot.dailyRate, input.periodEnd, input.salaryHistory ?? null)
    const resolvedEmp = { ...snapshot, monthlySalary: asOf.monthlySalary, hourlyRate: asOf.hourlyRate, dailyRate: asOf.dailyRate }
    const payBasis = resolvePayBasis(resolvedEmp, policy)
    const hourly = resolveHourlyRate(resolvedEmp, dailyHours)
    const daily = resolvedEmp.dailyRate > 0 ? resolvedEmp.dailyRate : hourly * dailyHours
    const factor = resolvedEmp.overtimeRate > 0 ? resolvedEmp.overtimeRate : otMultiplier
    const allowOt = payBasis !== 'monthly_salary' || policy.allowOvertimeForSalary
    const workDaysWeekly = resolvedEmp.workDaysWeekly > 0 ? resolvedEmp.workDaysWeekly : 5
    const tpl = input.shiftTemplate as (ShiftTemplateLike & { sunday_start_time?: string | null; sunday_end_time?: string | null }) | null | undefined
    const names = new Map<string, string>()
    for (const day of policy.publicHolidays) names.set(day, input.publicHolidayNames?.[day] ?? 'Public holiday')
    const rule: SundayHolidayRule = emp.sunday_holiday_rule === 'senior_manager' || emp.sunday_holiday_rule === 'agreement' ? emp.sunday_holiday_rule : 'company'
    const rows = sundayHolidayRows(
      sessions.map(s => ({ date: s.date, regularHours: s.regularHours, overtimeHours: allowOt ? s.overtimeHours : 0 })),
      {
        payBasis,
        dailyRate: daily,
        hourlyRate: hourly,
        dailyHours,
        overtimeHourlyRate: hourly * factor,
        workDaysWeekly,
        worksSundays: workDaysWeekly >= 7 || Boolean(tpl?.sunday_start_time && tpl?.sunday_end_time),
        annualEarnings: annualEarningsOf({ payBasis, monthlySalary: resolvedEmp.monthlySalary, dailyRate: daily, hourlyRate: hourly, dailyHours, workDaysWeekly }),
        rule,
        agreementName: emp.sunday_holiday_agreement ?? null,
        agreementSundayRate: emp.sunday_holiday_agreement_sunday ?? null,
        agreementHolidayRate: emp.sunday_holiday_agreement_holiday ?? null,
      },
      input.sundayHoliday,
      names,
      input.sundayHolidayOverrides ?? [],
    )
    sundayHoliday = rows.length > 0 ? storeSundayHoliday(rows) : null
  }

  const priorYtd: YtdTotals = {
    gross_pay: input.ytdPrior?.gross_pay ?? 0,
    net_pay: input.ytdPrior?.net_pay ?? 0,
    total_deductions: 0,
    paye: input.ytdPrior?.paye ?? 0,
    uif: input.ytdPrior?.uif ?? 0,
    taxable_earnings: input.ytdPrior?.gross_pay ?? 0,
    payslip_count: 0,
  }

  const leaveRecords = input.leaveRecords ?? []
  const absences = input.absences ?? []
  const useLeaveOverride =
    leaveRecords.length === 0 && ((input.paidLeaveDays ?? 0) > 0 || (input.unpaidLeaveDays ?? 0) > 0)

  const result = calculate({
    employee: snapshot,
    policy,
    periodStart: input.periodStart,
    periodEnd: input.periodEnd,
    sessions,
    leave: leaveRecords,
    absences,
    dailyHours,
    otMultiplier,
    overrides: {
      payFullBaseSalary: overrides.payFullBaseSalary,
      waivePenalties: overrides.waivePenalties,
      manualPayeOverride: overrides.manualPayeOverride ?? null,
      manualAdjustment: overrides.manualAdjustment ?? 0,
      adjustmentNote: overrides.adjustmentNote ?? null,
      bonusAmount: overrides.bonusAmount ?? 0,
      bonusNote: overrides.bonusNote ?? null,
    },
    priorYtd,
    salaryHistory: input.salaryHistory ?? null,
    leaveOverride: useLeaveOverride
      ? { paidDays: input.paidLeaveDays ?? 0, unpaidDays: input.unpaidLeaveDays ?? 0 }
      : undefined,
    absentDaysOverride: absences.length > 0 ? undefined : (input.absentDays ?? 0),
    sundayHolidayPay: sundayHoliday?.total ?? 0,
  })

  if (!result) return null

  const payBasisOut = mapPayBasisOut(result.payBasis)
  const ytd = result.ytdTotals!

  return {
    employee_id: emp.id,
    period_start: input.periodStart,
    period_end: input.periodEnd,
    regular_hours: result.regularHours,
    overtime_hours: result.overtimeHours,
    working_days: result.workingDays,
    leave_days: result.leaveDays,
    unpaid_leave_days: result.unpaidLeaveDays,
    absent_days: result.absentDays,
    regular_pay: result.regularPay,
    overtime_pay: result.overtimePay,
    base_salary: result.baseSalary,
    gross_pay: result.grossPay,
    deductions: result.totalDeductions,
    net_pay: result.netPay,
    pay_basis: payBasisOut,
    branch_label: emp.branch ?? null,
    cost_center: emp.cost_center ?? emp.department ?? null,
    earnings_breakdown: result.earningsLines,
    deductions_breakdown: result.deductionLines,
    policy_snapshot: {
      source: 'kaisync-web-payroll-engine-v2-server',
      overtime_multiplier: otMultiplier,
      allow_overtime_for_salary: settings.allow_overtime_for_salary,
      uif_enabled: settings.uif_enabled,
      uif_rate_percent: settings.uif_rate_percent,
      paye_enabled: settings.paye_enabled,
      default_paye_rate_percent: settings.default_paye_rate_percent,
      use_sars_tax_tables: settings.use_sars_tax_tables,
      pay_basis: payBasisOut,
      shift_template_id: emp.shift_template_id ?? input.shiftTemplate?.id ?? null,
      late_threshold_minutes: settings.late_threshold_minutes,
      sessions_late: sessions.filter(s => s.isLate).length,
      sessions_early: sessions.filter(s => s.isLeftEarly).length,
    },
    ytd_json: {
      gross_pay: ytd.gross_pay,
      paye: ytd.paye,
      uif: ytd.uif,
      net_pay: ytd.net_pay,
    },
    sunday_holiday: sundayHoliday,
    audit_log: [
      {
        action: 'calculated',
        detail: `Server engine (${payBasisOut}); gross ${result.grossPay}; net ${result.netPay}`,
        at: new Date().toISOString(),
      },
    ],
  }
}
