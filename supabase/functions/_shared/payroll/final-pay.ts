/**
 * AUTO-SYNCED from kaisync-web — do not edit by hand.
 * Source: kaisync-web/src/lib/payroll/final-pay.ts
 * Regenerate: node scripts/sync-payroll-shared.mjs
 */

/**
 * Final pay when someone leaves (30 Dec 2026). Shared by the payslip screen and the payroll-generate edge function.
 * - Leave paid out (BCEA s40): an extra income line with id 'fp:leave'. SARS: an annual payment (code 3605), so PAYE
 *   uses the bonus method for it together with any bonus (SARS Guide for Employers in respect of Employees' Tax 2027).
 * - Notice pay (BCEA s38, notice not worked): an extra income line with id 'fp:notice'. SARS: normal income (3601).
 * - Daily rate (BCEA s35): monthly pay / (4.333 x days a week), a weekly rate = daily rate x days a week.
 * - Payroll: someone who left stays on the payroll for the months up to and including their last day.
 */

export const FINAL_PAY_LEAVE_ID = 'fp:leave'
export const FINAL_PAY_NOTICE_ID = 'fp:notice'
const WEEKS_PER_MONTH = 4.333

type Line = { id?: string | null; label?: string | null; amount?: number | null }
const r2 = (n: number) => Math.round(n * 100) / 100

/** Leave paid out on the payslip (sum of the 'fp:leave' income lines). */
export function leavePaidOut(extraEarnings: readonly Line[] | null | undefined): number {
  return r2((extraEarnings ?? []).filter(l => l?.id === FINAL_PAY_LEAVE_ID).reduce((t, l) => t + Math.max(0, Number(l.amount) || 0), 0))
}

/** Annual payments PAYE taxes with the bonus method: the bonus plus leave paid out. */
export function annualPayments(bonus: number, extraEarnings: readonly Line[] | null | undefined): number {
  return r2(Math.max(0, Number(bonus) || 0) + leavePaidOut(extraEarnings))
}

export type RatePerson = { monthly_salary?: number | null; hourly_rate?: number | null; daily_rate?: number | null; daily_hours?: number | null; work_days_weekly?: number | null; pay_by_hour?: boolean | null; pay_basis?: string | null }

/** BCEA s35 daily and weekly rates. */
export function bceaRates(p: RatePerson): { daily: number; weekly: number; days: number; basis: string } {
  const days = Number(p.work_days_weekly) >= 1 && Number(p.work_days_weekly) <= 7 ? Number(p.work_days_weekly) : 5
  const hours = Number(p.daily_hours) > 0 ? Number(p.daily_hours) : 8
  let daily: number, basis: string
  if (p.pay_by_hour && p.pay_basis === 'daily' && Number(p.daily_rate) > 0) { daily = Number(p.daily_rate); basis = 'day rate' }
  else if (p.pay_by_hour && Number(p.hourly_rate) > 0) { daily = Number(p.hourly_rate) * hours; basis = `hourly rate x ${hours} hours` }
  else if (Number(p.monthly_salary) > 0) { daily = Number(p.monthly_salary) / (WEEKS_PER_MONTH * days); basis = `monthly salary / ${r2(WEEKS_PER_MONTH * days)} days` }
  else if (Number(p.daily_rate) > 0) { daily = Number(p.daily_rate); basis = 'day rate' }
  else { daily = Number(p.hourly_rate || 0) * hours; basis = `hourly rate x ${hours} hours` }
  return { daily: r2(daily), weekly: r2(daily * days), days, basis }
}

/** BCEA s41 minimum severance on retrenchment: one week's pay per completed year of continuous service. */
export function completedYears(start: string | null | undefined, lastDay: string): number {
  if (!start) return 0
  const [y1, m1, d1] = start.slice(0, 10).split('-').map(Number)
  const end = new Date(`${lastDay.slice(0, 10)}T00:00:00Z`); end.setUTCDate(end.getUTCDate() + 1) // the day after the last day
  let years = end.getUTCFullYear() - y1
  const anniversary = (y: number) => new Date(Date.UTC(y, m1 - 1, d1))
  if (end < anniversary(y1 + years)) years--
  return Math.max(0, years)
}

/** On the payroll for this month: active, or left on/after the first day of the month (their final month). */
export function onPayrollForMonth(p: { is_active?: boolean | null; termination_date?: string | null }, periodStart: string): boolean {
  if (p.is_active) return true
  return !!p.termination_date && p.termination_date >= periodStart
}
