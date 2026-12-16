import type { SupabaseClient } from '@supabase/supabase-js'

/** One row of employee_leave_balances (HR-set). */
export type LeaveBalanceRow = {
  employee_id: string
  leave_type: string
  annual_days: number
  used_before: number
  expires_on: string | null
}

export type LeaveBalance = {
  annual: number
  usedBefore: number
  approved: number
  used: number
  remaining: number
  expiresOn: string | null
  /** True when HR has saved a row for this person and type. */
  custom: boolean
}

export const balanceKey = (employeeId: string, leaveType: string) => `${employeeId}|${leaveType.trim().toLowerCase()}`

export function computeBalance(row: LeaveBalanceRow | undefined, defaultAnnual: number, approved: number): LeaveBalance {
  const annual = row ? Number(row.annual_days) : defaultAnnual
  const usedBefore = row ? Number(row.used_before) : 0
  const used = round2(usedBefore + approved)
  return { annual, usedBefore, approved, used, remaining: round2(annual - used), expiresOn: row?.expires_on ?? null, custom: !!row }
}

export function round2(n: number): number {
  return Math.round(n * 100) / 100
}

/**
 * HR balances and approved leave in each employee's current leave year (the leave year comes from Leave settings).
 * Only HR can read this; for others it comes back empty.
 */
export async function loadLeaveBalances(
  supabase: SupabaseClient,
  companyId: string,
  employeeId?: string,
): Promise<{ rows: Map<string, LeaveBalanceRow>; approved: Map<string, number>; years: Map<string, { start: string; end: string }>; error: string | null }> {
  const { data, error } = await supabase.rpc('hr_leave_summary' as never, { p_company_id: companyId, p_employee_id: employeeId ?? null } as never)
  const rows = new Map<string, LeaveBalanceRow>()
  const approved = new Map<string, number>()
  const years = new Map<string, { start: string; end: string }>()
  type R = { employee_id: string; leave_type: string; approved: number; annual_days: number | null; used_before: number; expires_on: string | null; has_row: boolean; year_start: string; year_end: string }
  for (const r of ((data ?? []) as unknown as R[])) {
    const k = balanceKey(r.employee_id, r.leave_type)
    if (r.has_row) rows.set(k, { employee_id: r.employee_id, leave_type: r.leave_type, annual_days: Number(r.annual_days ?? 0), used_before: Number(r.used_before ?? 0), expires_on: r.expires_on })
    if (Number(r.approved) > 0) approved.set(k, round2(Number(r.approved)))
    years.set(r.employee_id, { start: r.year_start, end: r.year_end })
  }
  return { rows, approved, years, error: error?.message ?? null }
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
  const before = round2(b.annual - b.approved - value)
  if (before < 0) return { annual: round2(value + b.approved), usedBefore: 0 }
  return { annual: b.annual, usedBefore: before }
}

export function fmtDays(n: number): string {
  return Number.isInteger(n) ? String(n) : n.toFixed(1).replace(/\.0$/, '')
}
