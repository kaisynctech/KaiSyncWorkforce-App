/**
 * Overtime approval (31 Dec 2026). With the payroll setting "Pay overtime only when approved" on, a day's overtime is
 * paid only as far as HR approved it: approved hours cap what the clock (after any late offset) gives; a day with no
 * decision pays no overtime. With the setting off, nothing changes. Used by the payslip screen, the Overtime list and
 * the payroll function (copied there as _shared/payroll/overtime-approval.ts), so they always agree. No imports.
 */

export type OvertimeRule = {
  /** The company pays overtime only when approved. */
  needed: boolean
  /** Approved hours by day (YYYY-MM-DD); 0 = declined. Days missing = not decided. */
  approved: Record<string, number>
}

const r2 = (n: number) => Math.round(n * 100) / 100

/** Overtime hours to pay for a day. */
export function approvedOvertimeHours(day: string, payableHours: number, rule?: OvertimeRule | null): number {
  const payable = Math.max(0, Number(payableHours) || 0)
  if (!rule || !rule.needed) return r2(payable)
  const a = rule.approved[day]
  if (a === undefined || a === null || !Number.isFinite(Number(a))) return 0
  return r2(Math.min(payable, Math.max(0, Number(a))))
}

export type OvertimeDecisionRow = { employee_id: string; day: string; clocked_hours: number | string; approved_hours: number | string }

/** One person's rule from the company setting and their decisions. */
export function overtimeRuleFor(needed: boolean, decisions: OvertimeDecisionRow[], employeeId: string): OvertimeRule {
  const approved: Record<string, number> = {}
  for (const d of decisions) if (d.employee_id === employeeId) approved[String(d.day).slice(0, 10)] = Number(d.approved_hours) || 0
  return { needed, approved }
}

export type OvertimeStatus = 'waiting' | 'approved' | 'part' | 'declined' | 'changed'

/** Where a day stands. "changed": the clock times changed after HR decided (the approved hours still apply). */
export function overtimeStatus(clockedHours: number, decision?: { clocked_hours: number | string; approved_hours: number | string } | null): OvertimeStatus {
  if (!decision) return 'waiting'
  const clockedThen = Number(decision.clocked_hours) || 0, approved = Number(decision.approved_hours) || 0
  if (Math.abs(clockedThen - clockedHours) >= 0.01) return 'changed'
  if (approved <= 0) return 'declined'
  return approved + 0.005 >= clockedThen ? 'approved' : 'part'
}

/** Monday of the week (YYYY-MM-DD). */
export function weekOf(day: string): string {
  const t = Date.UTC(Number(day.slice(0, 4)), Number(day.slice(5, 7)) - 1, Number(day.slice(8, 10)))
  const wd = new Date(t).getUTCDay() // 0 = Sunday
  return new Date(t - ((wd + 6) % 7) * 86400000).toISOString().slice(0, 10)
}

/**
 * BCEA s10: overtime may not be more than 3 hours a day or 10 hours a week (unless a collective agreement allows more).
 * Warnings per person per day, from the hours given (clocked, or approved once decided).
 */
export function bceaOvertimeWarnings(rows: { employee_id: string; day: string; hours: number }[]): Map<string, string[]> {
  const out = new Map<string, string[]>()
  const add = (k: string, t: string) => out.set(k, [...(out.get(k) ?? []), t])
  const weeks = new Map<string, number>()
  for (const r of rows) weeks.set(`${r.employee_id}|${weekOf(r.day)}`, (weeks.get(`${r.employee_id}|${weekOf(r.day)}`) ?? 0) + Math.max(0, r.hours))
  for (const r of rows) {
    const k = `${r.employee_id}|${r.day}`
    if (r.hours > 3 + 0.005) add(k, 'More than 3 hours overtime in a day (BCEA s10)')
    const w = weeks.get(`${r.employee_id}|${weekOf(r.day)}`) ?? 0
    if (w > 10 + 0.005) add(k, `${r2(w)} hours overtime in the week from ${weekOf(r.day)}: more than 10 (BCEA s10)`)
  }
  return out
}
