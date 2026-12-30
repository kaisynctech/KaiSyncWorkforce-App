'use client'

/**
 * On a pending payslip (30 Dec 2026): salary history now gives a different rate for this month than when the payslip
 * was worked out. "Update payslips" moves an automatic salary line to the new rate; a salary line a person typed stays.
 */
import { useEffect, useState } from 'react'
import { createClient } from '@/lib/supabase/client'
import { linesWorkedOutAt, rateChangedSince } from '@/lib/payroll/back-pay'

const R = (v: number) => `R${v.toLocaleString('en-ZA', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`

export function SalaryChangedNote({ employeeId, periodEnd, basis, auditLog, approvedAt, createdAt }: {
  employeeId: string; periodEnd: string; basis: string | null; auditLog: unknown; approvedAt: string | null; createdAt: string | null
}) {
  const [change, setChange] = useState<{ was: number; now: number } | null>(null)
  useEffect(() => {
    let live = true
    void (async () => {
      const { data } = await createClient().from('employee_salary_history' as never).select('effective_date, created_at, kind, monthly_salary, hourly_rate, daily_rate').eq('employee_id', employeeId)
      if (!live || !data) return
      const rows = (data as unknown as { effective_date: string; created_at: string; kind: string | null; monthly_salary: number | null; hourly_rate: number | null; daily_rate: number | null }[])
        .map(r => ({ ...r, monthly_salary: Number(r.monthly_salary) || 0, hourly_rate: Number(r.hourly_rate) || 0, daily_rate: Number(r.daily_rate) || 0 }))
      setChange(rateChangedSince({ history: rows, periodEnd, basis, linesAt: linesWorkedOutAt({ audit_log: auditLog, approved_at: approvedAt, created_at: createdAt }) }))
    })()
    return () => { live = false }
  }, [employeeId, periodEnd, basis, auditLog, approvedAt, createdAt])
  if (!change) return null
  const unit = String(basis ?? '').includes('hour') ? ' an hour' : String(basis ?? '').includes('da') ? ' a day' : ' a month'
  return (
    <div className="card px-4 py-3 text-[12.5px] text-[#92400E] border-l-2 border-l-[#F59E0B]">
      Pay changed in Salary history after this payslip was worked out: {R(change.was)} to {R(change.now)}{unit}. Press &quot;Update payslips&quot; on the Payroll page to use the new pay (a salary line someone typed stays as it is).
    </div>
  )
}
