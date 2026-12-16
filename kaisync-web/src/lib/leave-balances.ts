import type { SupabaseClient } from '@supabase/supabase-js'

export type LeaveBalance = {
  /** Days per year for this person. */
  annual: number
  /** Share of the year's days earned so far (monthly build-up or new starter), 1 = all. */
  factor: number
  /** annual × factor */
  entitled: number
  /** Days carried over from last leave year that still count. */
  carried: number
  carriedExpiresOn: string | null
  usedBefore: number
  approved: number
  used: number
  remaining: number
  expiresOn: string | null
  /** True when HR has saved a row for this person and type. */
  custom: boolean
}

export const balanceKey = (employeeId: string, leaveType: string) => `${employeeId}|${leaveType.trim().toLowerCase()}`

/** Balance from the server, or the plain company figure when there is none. */
export function computeBalance(server: LeaveBalance | undefined, defaultAnnual: number): LeaveBalance {
  if (server) return server
  return { annual: defaultAnnual, factor: 1, entitled: defaultAnnual, carried: 0, carriedExpiresOn: null, usedBefore: 0, approved: 0, used: 0, remaining: defaultAnnual, expiresOn: null, custom: false }
}

/** The balance after HR saves new Annual / Used-before (same maths as the server). */
export function withSaved(b: LeaveBalance, annual: number, usedBefore: number, expiresOn: string | null): LeaveBalance {
  const entitled = round2(annual * b.factor)
  const used = round2(usedBefore + b.approved)
  return { ...b, annual, entitled, usedBefore, used, remaining: round2(entitled + b.carried - used), expiresOn, custom: true }
}

export function round2(n: number): number {
  return Math.round(n * 100) / 100
}

/**
 * Every active employee's balance for each leave type that is on, worked out by the server
 * (leave year, monthly build-up, carried days). Only HR can read this; for others it comes back empty.
 */
export async function loadLeaveBalances(
  supabase: SupabaseClient,
  companyId: string,
  employeeId?: string,
): Promise<{ balances: Map<string, LeaveBalance>; years: Map<string, { start: string; end: string }>; error: string | null }> {
  const { data, error } = await supabase.rpc('hr_leave_summary' as never, { p_company_id: companyId, p_employee_id: employeeId ?? null } as never)
  const balances = new Map<string, LeaveBalance>()
  const years = new Map<string, { start: string; end: string }>()
  type R = {
    employee_id: string; leave_type: string; annual_days: number; factor: number; entitled: number; carried: number
    carried_expires_on: string | null; carried_eff: number; used_before: number; approved: number; used: number
    remaining: number; expires_on: string | null; has_row: boolean; year_start: string; year_end: string
  }
  for (const r of ((data ?? []) as unknown as R[])) {
    balances.set(balanceKey(r.employee_id, r.leave_type), {
      annual: Number(r.annual_days), factor: Number(r.factor), entitled: Number(r.entitled), carried: Number(r.carried_eff),
      carriedExpiresOn: Number(r.carried) > 0 ? r.carried_expires_on : null, usedBefore: Number(r.used_before),
      approved: Number(r.approved), used: Number(r.used), remaining: Number(r.remaining), expiresOn: r.expires_on, custom: !!r.has_row,
    })
    years.set(r.employee_id, { start: r.year_start, end: r.year_end })
  }
  return { balances, years, error: error?.message ?? null }
}

/** Import rows from the Excel template in one call. */
export async function importLeaveBalances(
  supabase: SupabaseClient,
  companyId: string,
  rows: { employee_id: string; leave_type: string; annual_days: number; used_before: number; expires_on: string | null }[],
): Promise<{ count: number } | { error: string }> {
  const { data, error } = await supabase.rpc('hr_import_leave_balances' as never, { p_company_id: companyId, p_rows: rows } as never)
  if (error) return { error: error.message }
  return { count: Number(data ?? 0) }
}

/** Save leave settings (merged into the company's leave settings). */
export async function saveLeaveSettingsPatch(
  supabase: SupabaseClient,
  companyId: string,
  patch: Record<string, unknown>,
): Promise<string | null> {
  const { error } = await supabase.rpc('hr_save_leave_settings' as never, { p_company_id: companyId, p_patch: patch } as never)
  return error?.message ?? null
}

export async function saveLeaveBalance(
  supabase: SupabaseClient,
  employeeId: string,
  leaveType: string,
  annual: number,
  usedBefore: number,
  expiresOn: string | null,
): Promise<string | null> {
  const { error } = await supabase.rpc('hr_save_leave_balance' as never, {
    p_employee_id: employeeId, p_leave_type: leaveType, p_annual_days: annual, p_used_before: usedBefore, p_expires_on: expiresOn,
  } as never)
  return error?.message ?? null
}

/** Payslip box: HR types Remaining (null goes back to the calculated balance). */
export async function setLeaveRemaining(
  supabase: SupabaseClient,
  employeeId: string,
  leaveType: string,
  remaining: number | null,
  defaultAnnual: number,
  expiresOn: string | null,
): Promise<string | null> {
  const { error } = await supabase.rpc('hr_set_leave_remaining' as never, {
    p_employee_id: employeeId, p_leave_type: leaveType, p_remaining: remaining, p_default_annual: defaultAnnual, p_expires_on: expiresOn,
  } as never)
  return error?.message ?? null
}

/** Set one expiry date for many people and leave types. defaults: leave type → company days. */
export async function setLeaveExpiry(
  supabase: SupabaseClient,
  companyId: string,
  defaults: Record<string, number>,
  employeeIds: string[] | null,
  expiresOn: string | null,
): Promise<{ count: number } | { error: string }> {
  const { data, error } = await supabase.rpc('hr_set_leave_expiry' as never, {
    p_company_id: companyId, p_defaults: defaults, p_employee_ids: employeeIds, p_expires_on: expiresOn,
  } as never)
  if (error) return { error: error.message }
  return { count: Number(data ?? 0) }
}

/** The edit HR made in one cell, turned into what is stored. */
export function applyBalanceEdit(
  b: LeaveBalance,
  field: 'annual' | 'used' | 'remaining',
  value: number,
): { annual: number; usedBefore: number } | { error: string } {
  if (!Number.isFinite(value) || value < 0 || value > 366) return { error: 'Days must be a number from 0 to 366.' }
  if (field === 'annual') return { annual: round2(value), usedBefore: b.usedBefore }
  if (field === 'used') {
    const before = round2(value - b.approved)
    if (before < 0) return { error: `Used can't be less than the ${b.approved} day(s) already approved this year.` }
    return { annual: b.annual, usedBefore: before }
  }
  const before = round2(b.entitled + b.carried - b.approved - value)
  if (before >= 0) return { annual: b.annual, usedBefore: before }
  // More days left than this person has: raise their days per year to match.
  const needed = value + b.approved - b.carried
  const annual = round2(b.factor > 0 ? needed / b.factor : needed)
  if (annual > 366) return { error: 'That is more than 366 days a year.' }
  return { annual, usedBefore: 0 }
}

export function fmtDays(n: number): string {
  return Number.isInteger(n) ? String(n) : n.toFixed(1).replace(/\.0$/, '')
}
