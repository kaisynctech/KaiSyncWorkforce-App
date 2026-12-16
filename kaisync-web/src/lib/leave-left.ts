import type { SupabaseClient } from '@supabase/supabase-js'

/** HR sets an employee's days left. Null days clears it (the calculated figure is used again). */
export async function setEmployeeLeaveLeft(
  supabase: SupabaseClient,
  employeeId: string,
  kind: 'annual' | 'sick',
  days: number | null,
  expiresOn?: string | null,
): Promise<{ ok: true } | { ok: false; message: string }> {
  const { error } = await supabase.rpc('hr_set_employee_leave_left' as never, {
    p_employee_id: employeeId,
    p_kind: kind,
    p_days: days,
    p_expires_on: kind === 'annual' ? (expiresOn || null) : null,
  } as never)
  if (error) return { ok: false, message: error.message }
  return { ok: true }
}

/** "30 Jun 2027", or "30 Jun 2027 (expired)" once the date has passed. */
export function leaveExpiryLabel(expiresOn: string | null | undefined, today = new Date().toISOString().slice(0, 10)): string | null {
  if (!expiresOn) return null
  const d = new Date(`${expiresOn}T00:00:00`)
  const shown = d.toLocaleDateString('en-ZA', { day: 'numeric', month: 'short', year: 'numeric' })
  return expiresOn < today ? `${shown} (expired)` : shown
}
