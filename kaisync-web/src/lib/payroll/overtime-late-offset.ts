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

/**
 * The rate overtime is multiplied by. With no own overtime rate on the person, the rate shown (e.g. R326.69) is the
 * hourly rate × factor rounded for display; payroll multiplies by the full figure (R217.79 × 1.5 = R326.685), so the
 * page does too (2.68h → R875.52, not R875.53; 29 Dec 2026). A rate HR typed or saved on the person is used as is.
 */
export function exactOvertimeRate(o: { shownRate: number; hourlyRate: number; factor: number; personHasOwnRate: boolean }): number {
  if (o.personHasOwnRate) return o.shownRate
  const full = (Number(o.hourlyRate) || 0) * (Number(o.factor) || 0)
  return full > 0 && Math.abs(Math.round(full * 100) / 100 - o.shownRate) < 0.005 ? full : o.shownRate
}
