/**
 * AUTO-SYNCED from kaisync-web — do not edit by hand.
 * Source: kaisync-web/src/lib/payroll/leave-days.ts
 * Regenerate: node scripts/sync-payroll-shared.mjs
 */

/**
 * Ports KaiFlow.Payroll/LeaveDayCalculator.cs.
 */

import { addDaysISO, type ISODate } from './period.ts'

export function isUnpaidLeave(leaveType: string): boolean {
  return leaveType.trim().toLowerCase() === 'unpaid leave'
}

/** ISO weekday: Monday = 1 ... Sunday = 7. */
export function isoWeekday(d: ISODate): number {
  const wd = new Date(`${d}T00:00:00Z`).getUTCDay()
  return wd === 0 ? 7 : wd
}

/**
 * A day the employee would normally work: work days per week 5 = Monday to Friday, 6 = Monday to Saturday,
 * 4 = Monday to Thursday, 7 = every day. Anything else counts as 5.
 */
export function isEmployeeWorkDay(d: ISODate, workDaysWeekly: number): boolean {
  const n = Number.isFinite(workDaysWeekly) && workDaysWeekly >= 1 && workDaysWeekly <= 7 ? Math.round(workDaysWeekly) : 5
  return isoWeekday(d) <= n
}

export function countDaysInPeriod(
  start: ISODate,
  end: ISODate,
  periodStart: ISODate,
  periodEnd: ISODate,
  halfDayStart: boolean,
  halfDayEnd: boolean,
  totalDaysHint: number,
  /** Leave only uses the employee's work days that are not public holidays. Omit to count every day (old behaviour). */
  countsDay?: (d: ISODate) => boolean
): number {
  const overlapStart = start < periodStart ? periodStart : start
  const overlapEnd = end > periodEnd ? periodEnd : end
  if (overlapEnd < overlapStart) return 0

  if (overlapStart === overlapEnd && overlapStart === start && overlapEnd === end && totalDaysHint > 0) {
    return countsDay && !countsDay(start) ? 0 : totalDaysHint
  }

  let days = 0
  let d = overlapStart
  while (d <= overlapEnd) {
    if (countsDay && !countsDay(d)) {
      d = addDaysISO(d, 1)
      continue
    }
    if (d === start && d === end) {
      if (totalDaysHint > 0 && totalDaysHint < 1) days += totalDaysHint
      else if (halfDayStart || halfDayEnd) days += 0.5
      else days += 1
    } else if (d === start && halfDayStart) {
      days += 0.5
    } else if (d === end && halfDayEnd) {
      days += 0.5
    } else {
      days += 1
    }
    d = addDaysISO(d, 1)
  }

  return days
}
