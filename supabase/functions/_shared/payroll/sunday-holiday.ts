/**
 * AUTO-SYNCED from kaisync-web — do not edit by hand.
 * Source: kaisync-web/src/lib/payroll/sunday-holiday.ts
 * Regenerate: node scripts/sync-payroll-shared.mjs
 */

/**
 * Pay for work on Sundays and public holidays (BCEA s16 and s18), 23 Dec 2026.
 *
 * KaiSync works out the legal minimum for each day someone worked on a Sunday or public holiday.
 * The amount is a top-up on what the payslip already pays for that day (salary for a normal work day,
 * the day's pay for daily-paid staff, the hours for hourly-paid staff, and that day's overtime),
 * so a day is never paid twice. The company can pay more; paying less needs a recorded reason.
 *
 * The law, as used here:
 * - s16(1) Sunday: double the hourly wage for each hour, or 1.5 times if the person normally works Sundays.
 * - s16(2) Sunday: if they work less than their normal day and that comes to less than a day's pay,
 *   they get a day's pay.
 * - s18(2) public holiday on a normal work day: the greater of double the daily wage, or the daily wage
 *   plus what they earned for the work that day. Applies whatever someone earns.
 * - s18(3) public holiday on a day they don't normally work: the daily wage plus what they earned that day.
 * - s6(1): senior managerial employees are outside Chapter 2 (s16 and s18).
 * - s6(3) earnings threshold: people earning above it are outside s16 and s18(3), not s18(2).
 * - A day that is both a Sunday and a public holiday uses whichever rule pays more.
 * - A bargaining council or sectoral agreement sets its own rates (hours × hourly rate × rate).
 */

import { isEmployeeWorkDay, isoWeekday } from './leave-days.ts'
import type { ISODate } from './period.ts'

export type SundayHolidayRule = 'company' | 'senior_manager' | 'agreement'
export type SundayHolidayMode = 'law' | 'more'

export type SundayHolidayCompanySettings = {
  /** 'law' pays the legal minimum. 'more' uses the rates below when they pay more than the law. */
  mode: SundayHolidayMode
  /** Sunday rate for someone who normally works Sundays. */
  sundayOrdinary: number
  /** Sunday rate for someone who doesn't normally work Sundays. */
  sundayOther: number
  /** Public holiday rate. */
  holiday: number
  /** Also pay the company rates to people the law leaves out (above the threshold, senior managers). */
  aboveThreshold: boolean
}

export const DEFAULT_SUNDAY_HOLIDAY_SETTINGS: SundayHolidayCompanySettings = {
  mode: 'law',
  sundayOrdinary: 1.5,
  sundayOther: 2,
  holiday: 2,
  aboveThreshold: false,
}

/** BCEA s6(3) earnings threshold (rand a year), by the date it started. Newest first. */
export const BCEA_EARNINGS_THRESHOLDS: { from: ISODate; annual: number; source: string }[] = [
  { from: '2026-05-01', annual: 269600.9, source: 'GN 7384, Government Gazette 54544, 17 Apr 2026' },
  { from: '2025-04-01', annual: 261748.45, source: 'GN R5970, Government Gazette 52232, 7 Mar 2025' },
  { from: '2024-04-01', annual: 254371.67, source: 'GN 4468, Government Gazette 50254, 5 Mar 2024' },
]

export function bceaThresholdOn(date: ISODate): number {
  for (const t of BCEA_EARNINGS_THRESHOLDS) if (date >= t.from) return t.annual
  return BCEA_EARNINGS_THRESHOLDS[BCEA_EARNINGS_THRESHOLDS.length - 1].annual
}

export type SundayHolidayEmployee = {
  payBasis: 'monthly_salary' | 'hourly' | 'daily'
  dailyRate: number
  hourlyRate: number
  dailyHours: number
  /** Pay per overtime hour (hourly rate × overtime factor, or the rate set on the payslip). */
  overtimeHourlyRate: number
  workDaysWeekly: number
  /** Their schedule has Sunday times, or they work 7 days a week. */
  worksSundays: boolean
  /** Regular pay for a year (salary × 12, or rate × normal hours a year). */
  annualEarnings: number
  rule: SundayHolidayRule
  agreementName?: string | null
  agreementSundayRate?: number | null
  agreementHolidayRate?: number | null
}

export type SundayHolidayWorkDay = {
  date: ISODate
  /** Normal hours that day (paid at the normal rate elsewhere on the payslip). */
  regularHours: number
  /** Overtime hours that day that the payslip already pays as overtime. */
  overtimeHours: number
}

export type SundayHolidayOverride = {
  date: ISODate
  amount: number
  reason?: string | null
  detail?: string | null
}

export type SundayHolidayStatus = 'legal' | 'company' | 'reason' | 'below'

export type SundayHolidayRow = {
  date: ISODate
  kind: 'sunday' | 'public_holiday' | 'both'
  holidayName: string | null
  hours: number
  normalWorkDay: boolean
  /** Short name of the rule used, e.g. 'BCEA s18(2)'. */
  rule: string
  /** The working-out, one line each. */
  calc: string[]
  /** What the payslip already pays for this day before this top-up. */
  alreadyPaid: number
  /** Least the law requires on top of what is already paid. */
  legalExtra: number
  /** What the company setting pays on top (0 when it pays no more than the law). */
  companyExtra: number
  /** KaiSync's amount: the larger of the two. */
  suggestedExtra: number
  /** The amount on the payslip (HR's amount if they changed it). */
  paid: number
  overridden: boolean
  reason: string | null
  detail: string | null
  status: SundayHolidayStatus
}

const r2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100
const money = (n: number) => `R${r2(n).toLocaleString('en-ZA', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
const hrs = (n: number) => `${r2(n)}h`

/** Regular pay for a year, for the earnings threshold. */
export function annualEarningsOf(e: {
  payBasis: 'monthly_salary' | 'hourly' | 'daily'
  monthlySalary: number
  dailyRate: number
  hourlyRate: number
  dailyHours: number
  workDaysWeekly: number
}): number {
  if (e.payBasis === 'monthly_salary' && e.monthlySalary > 0) return r2(e.monthlySalary * 12)
  const days = (e.workDaysWeekly > 0 ? e.workDaysWeekly : 5) * 52
  if (e.payBasis === 'daily' && e.dailyRate > 0) return r2(e.dailyRate * days)
  return r2(e.hourlyRate * (e.dailyHours > 0 ? e.dailyHours : 8) * days)
}

/**
 * Works out each Sunday / public holiday worked in the period.
 * `holidays` maps a date to its name. Days that are neither are left out.
 */
export function sundayHolidayRows(
  workDays: SundayHolidayWorkDay[],
  emp: SundayHolidayEmployee,
  company: SundayHolidayCompanySettings,
  holidays: Map<ISODate, string>,
  overrides: SundayHolidayOverride[] = []
): SundayHolidayRow[] {
  // Several sessions on one day are one day.
  const byDate = new Map<ISODate, { regular: number; overtime: number }>()
  for (const d of workDays) {
    const cur = byDate.get(d.date) ?? { regular: 0, overtime: 0 }
    cur.regular += Math.max(0, d.regularHours)
    cur.overtime += Math.max(0, d.overtimeHours)
    byDate.set(d.date, cur)
  }

  const R = emp.hourlyRate
  const D = emp.dailyRate
  const otRate = emp.overtimeHourlyRate
  const rows: SundayHolidayRow[] = []

  for (const [date, h] of [...byDate.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    const isSunday = isoWeekday(date) === 7
    const holidayName = holidays.get(date) ?? null
    if (!isSunday && !holidayName) continue
    const hours = r2(h.regular + h.overtime)
    if (hours <= 0) continue

    const normalWorkDay = isSunday ? emp.worksSundays : isEmployeeWorkDay(date, emp.workDaysWeekly)
    const regularPaid = h.regular * R
    const overtimePaid = h.overtime * otRate
    // What the payslip already pays for this day.
    const base =
      emp.payBasis === 'monthly_salary' ? (normalWorkDay ? D : 0)
      : emp.payBasis === 'daily' ? D
      : regularPaid
    const alreadyPaid = r2(base + overtimePaid)
    // What they earned for the work that day at their normal and overtime rates (s18).
    const earned = r2(regularPaid + overtimePaid)

    const threshold = bceaThresholdOn(date)
    const aboveThreshold = emp.annualEarnings > threshold
    const senior = emp.rule === 'senior_manager'
    const agreement = emp.rule === 'agreement'

    const calc: string[] = []
    let rule = ''
    let legalTotal = 0

    if (agreement) {
      const name = emp.agreementName?.trim() || 'Agreement'
      const sRate = Number(emp.agreementSundayRate ?? 0)
      const hRate = Number(emp.agreementHolidayRate ?? 0)
      const rate = holidayName ? Math.max(hRate, isSunday ? sRate : 0) : sRate
      legalTotal = r2(rate * R * hours)
      rule = name
      calc.push(`${name}: ${hrs(hours)} × ${money(R)} × ${rate} = ${money(legalTotal)}`)
    } else {
      let sundayTotal = 0
      let sundayLine: string | null = null
      if (isSunday) {
        if (senior) sundayLine = 'Sunday: not covered by s16 – senior manager (s6(1))'
        else if (aboveThreshold) sundayLine = `Sunday: not covered by s16 – earns above the threshold (${money(threshold / 12)} a month)`
        else {
          const m = emp.worksSundays ? 1.5 : 2
          const byHours = r2(m * R * hours)
          sundayTotal = byHours
          sundayLine = `BCEA s16(1) – ${emp.worksSundays ? 'normal Sunday worker, so 1.5×' : 'not a normal Sunday worker, so double'}: ${hrs(hours)} × ${money(R)} × ${m} = ${money(byHours)}`
          if (hours < emp.dailyHours && byHours < D) {
            sundayTotal = r2(D)
            sundayLine += `; less than a day's pay, so a day's pay ${money(D)} (s16(2))`
          }
        }
      }

      let holidayTotal = 0
      let holidayLine: string | null = null
      if (holidayName) {
        if (senior) holidayLine = 'Public holiday: not covered by s18 – senior manager (s6(1))'
        else if (normalWorkDay) {
          const dbl = r2(2 * D)
          const plus = r2(D + earned)
          holidayTotal = Math.max(dbl, plus)
          holidayLine = `BCEA s18(2) – the greater of double daily pay 2 × ${money(D)} = ${money(dbl)}, or daily pay + pay for the work ${money(D)} + ${money(earned)} = ${money(plus)}`
        } else if (aboveThreshold) {
          holidayLine = `Public holiday on a day off: not covered by s18(3) – earns above the threshold (${money(threshold / 12)} a month)`
        } else {
          holidayTotal = r2(D + earned)
          holidayLine = `BCEA s18(3) – not a normal work day: daily pay + pay for the work ${money(D)} + ${money(earned)} = ${money(holidayTotal)}`
        }
      }

      if (holidayName && isSunday) {
        legalTotal = Math.max(sundayTotal, holidayTotal)
        if (sundayLine) calc.push(sundayLine)
        if (holidayLine) calc.push(holidayLine)
        calc.push('Sunday and public holiday: the rule that pays more is used')
        rule = holidayTotal >= sundayTotal ? (normalWorkDay ? 'BCEA s18(2)' : 'BCEA s18(3)') : 'BCEA s16'
      } else if (holidayName) {
        legalTotal = holidayTotal
        if (holidayLine) calc.push(holidayLine)
        rule = senior ? 'Senior manager' : normalWorkDay ? 'BCEA s18(2)' : aboveThreshold ? 'Above threshold' : 'BCEA s18(3)'
      } else {
        legalTotal = sundayTotal
        if (sundayLine) calc.push(sundayLine)
        rule = senior ? 'Senior manager' : aboveThreshold ? 'Above threshold' : 'BCEA s16'
      }
    }

    const legalExtra = r2(Math.max(0, legalTotal - alreadyPaid))

    // The company's own rates, when they pay more than the law.
    let companyExtra = 0
    const lawCovers = !agreement && !senior && !aboveThreshold
    if (company.mode === 'more' && !agreement && (lawCovers || company.aboveThreshold || (holidayName && normalWorkDay && !senior))) {
      let total = 0
      if (isSunday && (lawCovers || company.aboveThreshold)) {
        const m = emp.worksSundays ? company.sundayOrdinary : company.sundayOther
        total = Math.max(total, r2(m * R * hours))
      }
      if (holidayName) {
        const viaRate = normalWorkDay ? r2(company.holiday * D) : r2(company.holiday * R * hours)
        total = Math.max(total, viaRate)
      }
      const extra = r2(Math.max(0, total - alreadyPaid))
      if (extra > legalExtra + 0.004) {
        companyExtra = extra
        calc.push(`Company rate: ${money(total)} for the day, so ${money(extra)} on top`)
      }
    }

    if (alreadyPaid > 0) calc.push(`Already on the payslip for this day: ${money(alreadyPaid)}${base > 0 && overtimePaid > 0 ? ` (${money(base)} normal pay + ${money(overtimePaid)} overtime)` : ''}`)

    const suggestedExtra = r2(Math.max(legalExtra, companyExtra))
    const ov = overrides.find(o => o.date === date)
    const overridden = Boolean(ov && Math.abs(r2(ov.amount) - suggestedExtra) >= 0.005)
    const paid = overridden ? r2(Math.max(0, ov!.amount)) : suggestedExtra
    const reason = ov?.reason?.trim() || null
    const detail = ov?.detail?.trim() || null
    const status: SundayHolidayStatus =
      paid + 0.004 < legalExtra ? (reason ? 'reason' : 'below')
      : companyExtra > 0 && paid > legalExtra + 0.004 ? 'company'
      : 'legal'

    rows.push({
      date,
      kind: isSunday && holidayName ? 'both' : isSunday ? 'sunday' : 'public_holiday',
      holidayName,
      hours,
      normalWorkDay,
      rule,
      calc,
      alreadyPaid,
      legalExtra,
      companyExtra,
      suggestedExtra,
      paid,
      overridden,
      reason,
      detail,
      status,
    })
  }
  return rows
}

export function sundayHolidayTotals(rows: SundayHolidayRow[]): {
  total: number
  legal: number
  hours: number
  belowWithoutReason: number
  belowWithReason: number
} {
  return {
    total: r2(rows.reduce((s, r) => s + r.paid, 0)),
    legal: r2(rows.reduce((s, r) => s + r.legalExtra, 0)),
    hours: r2(rows.reduce((s, r) => s + r.hours, 0)),
    belowWithoutReason: rows.filter(r => r.status === 'below').length,
    belowWithReason: rows.filter(r => r.status === 'reason').length,
  }
}

/** What is stored on the payslip (payslip_lines.sundayHoliday). The database reads it for the pay record. */
export type SundayHolidayStored = {
  total: number
  hours: number
  days: {
    date: ISODate
    kind: SundayHolidayRow['kind']
    name: string | null
    hours: number
    rule: string
    legal: number
    suggested: number
    paid: number
    overridden: boolean
    reason: string | null
    detail: string | null
  }[]
}

export function storeSundayHoliday(rows: SundayHolidayRow[]): SundayHolidayStored {
  const t = sundayHolidayTotals(rows)
  return {
    total: t.total,
    hours: t.hours,
    days: rows.map(r => ({
      date: r.date,
      kind: r.kind,
      name: r.holidayName,
      hours: r.hours,
      rule: r.rule,
      legal: r.legalExtra,
      suggested: r.suggestedExtra,
      paid: r.paid,
      overridden: r.overridden,
      reason: r.reason,
      detail: r.detail,
    })),
  }
}

/** Reads company_settings.payroll_preferences keys into settings (defaults: the law). */
export function sundayHolidaySettingsFrom(prefs: Record<string, unknown> | null | undefined): SundayHolidayCompanySettings {
  const p = prefs ?? {}
  const num = (v: unknown, d: number) => {
    const n = Number(v)
    return Number.isFinite(n) && n >= 1 && n <= 5 ? n : d
  }
  const mode = p.sunday_holiday_mode === 'more' ? 'more' : 'law'
  return {
    mode,
    sundayOrdinary: Math.max(1.5, num(p.sunday_ordinary_rate, 1.5)),
    sundayOther: Math.max(2, num(p.sunday_other_rate, 2)),
    holiday: Math.max(2, num(p.holiday_worked_rate, 2)),
    aboveThreshold: p.sunday_holiday_above_threshold === true,
  }
}
