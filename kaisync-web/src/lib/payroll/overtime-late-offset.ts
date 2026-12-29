/** Payable overtime after that day's lateness is taken off the overtime. */

export function payableOvertimeHours(
  overtimeHours: number,
  lateMinutes: number,
  offsetLate: boolean,
): number {
  const overtime = Math.max(0, Number(overtimeHours) || 0)
  if (!offsetLate) return Math.round(overtime * 100) / 100
  const lateHours = Math.max(0, Number(lateMinutes) || 0) / 60
  return Math.round(Math.max(0, overtime - lateHours) * 100) / 100
}

/**
 * The overtime pay for a period: all payable hours added up, times the overtime rate, rounded once to the cent.
 * The payslip's Overtime line and the "Total overtime" under the day table both use this, so they always match
 * (adding each day's rounded amount can be 1 cent off, 29 Dec 2026).
 */
export function overtimePayForHours(payableHours: number[], ratePerHour: number): number {
  const hours = payableHours.reduce((sum, h) => sum + (Number(h) || 0), 0)
  const rate = Number(ratePerHour) || 0
  return hours > 0 && rate > 0 ? Math.round(hours * rate * 100) / 100 : 0
}
