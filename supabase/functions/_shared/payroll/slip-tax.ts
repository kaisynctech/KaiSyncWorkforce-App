/**
 * AUTO-SYNCED from kaisync-web — do not edit by hand.
 * Source: kaisync-web/src/lib/payroll/slip-tax.ts
 * Regenerate: node scripts/sync-payroll-shared.mjs
 */

/**
 * Payslip lines: tax on pay after unpaid leave (23 Dec 2026).
 * Shared by the payslip screen and the payroll-generate edge function (synced to supabase/functions/_shared/payroll).
 */

function round2(n: number): number {
  return Math.round(n * 100) / 100
}

/** Pay that PAYE, UIF, SDL and ETI are worked out on: earnings less unpaid leave. */
export function taxablePay(gross: number, unpaidLeave: number): number {
  return round2(Math.max(0, gross - Math.max(0, unpaidLeave)))
}

/** Employee UIF on an amount (rate in %, monthly ceiling). */
export function uifFor(base: number, ratePercent: number, ceiling: number): number {
  return round2(Math.min(Math.max(0, base), Math.max(0, ceiling)) * Math.max(0, ratePercent) / 100)
}

/**
 * UIF after unpaid leave. A UIF that was worked out automatically (on gross, or on pay after unpaid leave)
 * is replaced by UIF on pay after unpaid leave. A fixed UIF set by HR (different from the normal UIF on full pay),
 * an exempt employee, nil UIF (contractors) or a UIF a person typed is kept as it is.
 */
export function autoUif(current: number, o: {
  gross: number
  taxable: number
  ratePercent: number
  ceiling: number
  fixed: number
  exempt: boolean
  previousTaxable?: number
  /** Pay the payslip had before this change (unpaid leave, overtime, Sunday / public holiday pay), 23 Dec 2026. */
  previousTaxables?: number[]
}): number {
  const onGross = uifFor(o.gross, o.ratePercent, o.ceiling)
  const previous = [...(o.previousTaxable !== undefined ? [o.previousTaxable] : []), ...(o.previousTaxables ?? [])]
    .filter(t => Number.isFinite(t))
    .map(t => uifFor(t, o.ratePercent, o.ceiling))
  // A fixed UIF equal to the normal UIF on full pay, or on the payslip's pay before this change, was copied from a
  // saved payslip, not set by HR: treat it as automatic.
  const realFixed = o.fixed > 0 && Math.abs(o.fixed - onGross) >= 0.05 && !previous.some(u => Math.abs(o.fixed - u) < 0.05)
  if (o.exempt || realFixed || current <= 0) return current
  const onTaxable = uifFor(o.taxable, o.ratePercent, o.ceiling)
  // Worked out on the pay before the change: automatic too.
  if (Math.abs(current - onGross) < 0.05 || Math.abs(current - onTaxable) < 0.05 || previous.some(u => Math.abs(current - u) < 0.05)) return onTaxable
  return current
}

/**
 * The unpaid leave line holds the unpaid days from approved leave requests (plus any days HR added).
 * When the approved unpaid days change (leave approved, cancelled or changed), the line follows by the difference.
 */
export function unpaidLeaveAfterLeaveChange(current: number, prevDays: number | null | undefined, newDays: number, dailyRate: number): number {
  if (prevDays == null || !Number.isFinite(prevDays) || Math.abs(newDays - prevDays) < 0.001 || !(dailyRate > 0)) return current
  return round2(Math.max(0, current + (newDays - prevDays) * dailyRate))
}
