/**
 * Payroll follows attendance: when someone's times change, their pending payslip is worked out again
 * (keeping HR's own edits), so pay always matches the clock records.
 *  - syncPayslipForDay: right after HR fixes a day (Needs attention, Correct, add a timesheet).
 *  - refreshChangedPayslips: when payroll or a payslip is opened, catches every other change
 *    (worker clock-ins, team punch, approved finish times) using the database's record of what changed when.
 * Approved / paid payslips and locked months are never changed.
 */

import type { SupabaseClient } from '@supabase/supabase-js'
import { refreshPayslipFromAttendance } from '@/lib/payroll'

type Pending = { id: string; employee_id: string; period_start: string; period_end: string }

export async function syncPayslipForDay(supabase: SupabaseClient, companyId: string, employeeId: string, day: string): Promise<boolean> {
  if (!employeeId || !day) return false
  const { data } = await supabase
    .from('payment_approvals')
    .select('id, employee_id, period_start, period_end')
    .eq('company_id', companyId)
    .eq('employee_id', employeeId)
    .eq('status', 'pending')
    .lte('period_start', day)
    .gte('period_end', day)
    .limit(1)
    .maybeSingle()
  if (!data) return false
  const r = await refreshPayslipFromAttendance(supabase, companyId, data as Pending)
  return r.ok && r.data
}

type Change = { payment_id: string; employee_id: string; period_start: string; period_end: string; changed_at: string | null; worked_out_at: string | null }

/** Pending payslips this month whose attendance changed after they were worked out. */
export async function changedPayslips(supabase: SupabaseClient, companyId: string, periodStart: string, employeeId?: string): Promise<Change[]> {
  const { data, error } = await supabase.rpc('payroll_attendance_changes', { p_company_id: companyId, p_period_start: periodStart })
  if (error || !Array.isArray(data)) return []
  return (data as Change[]).filter(c =>
    (!employeeId || c.employee_id === employeeId)
    && !!c.changed_at && (!c.worked_out_at || new Date(c.changed_at).getTime() > new Date(c.worked_out_at).getTime()))
}

/** Refresh every changed pending payslip (one at a time). Returns how many were updated. */
export async function refreshChangedPayslips(
  supabase: SupabaseClient,
  companyId: string,
  periodStart: string,
  opts?: { employeeId?: string; onProgress?: (done: number, total: number) => void },
): Promise<number> {
  const list = await changedPayslips(supabase, companyId, periodStart, opts?.employeeId)
  let done = 0
  for (const c of list) {
    const r = await refreshPayslipFromAttendance(supabase, companyId, c)
    if (r.ok && r.data) done++
    opts?.onProgress?.(done, list.length)
  }
  return done
}
