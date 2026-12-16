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

/** HR balances and this year's approved leave, keyed by employee + leave type. */
export async function loadLeaveBalances(
  supabase: SupabaseClient,
  companyId: string,
  employeeId?: string,
): Promise<{ rows: Map<string, LeaveBalanceRow>; approved: Map<string, number>; error: string | null }> {
  const yearStart = `${new Date().getFullYear()}-01-01`
  const yearEnd = `${new Date().getFullYear()}-12-31`
  let balancesQ = supabase.from('employee_leave_balances' as never)
    .select('employee_id, leave_type, annual_days, used_before, expires_on')
    .eq('company_id', companyId)
  let approvedQ = supabase.from('leave_requests')
    .select('employee_id, leave_type, total_days')
    .eq('company_id', companyId)
    .eq('status', 'approved')
    .gte('start_date', yearStart)
    .lte('start_date', yearEnd)
  if (employeeId) {
    balancesQ = balancesQ.eq('employee_id', employeeId)
    approvedQ = approvedQ.eq('employee_id', employeeId)
  }
  const [b, a] = await Promise.all([balancesQ.limit(5000), approvedQ.limit(10000)])
  const rows = new Map<string, LeaveBalanceRow>()
  for (const r of ((b.data ?? []) as unknown as LeaveBalanceRow[])) rows.set(balanceKey(r.employee_id, r.leave_type), r)
  const approved = new Map<string, number>()
  for (const r of ((a.data ?? []) as { employee_id: string; leave_type: string; total_days: number | null }[])) {
    const k = balanceKey(r.employee_id, r.leave_type)
    approved.set(k, round2((approved.get(k) ?? 0) + Number(r.total_days ?? 0)))
  }
  return { rows, approved, error: b.error?.message ?? a.error?.message ?? null }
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
