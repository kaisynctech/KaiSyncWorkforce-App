'use client'

/**
 * Back pay on a payslip (30 Dec 2026): a pay increase recorded in Salary history with a "counts from" date in the past
 * is paid for the earlier months that were approved at the old rate. Months in this tax year go on the payslip as one
 * "Back pay" line (IRP5 3601, PAYE the SARS way: see lib/payroll/back-pay.ts). Months in an earlier tax year need a SARS
 * tax directive and are only shown. HR / owner can see and use it.
 */
import { useCallback, useEffect, useState } from 'react'
import { createClient } from '@/lib/supabase/client'
import {
  BACK_PAY_PREFIX, backPayLabel, backPayLineId, backPayOf, backPayTax, taxYearOf, workOutBackPay,
  type BackPayMonth, type HistoryRow, type PastSlip,
} from '@/lib/payroll/back-pay'
import type { PayslipExtraLine } from '@/lib/payslip-extra-lines'

const R = (v: number) => `R${v.toLocaleString('en-ZA', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
const monthName = (m: string) => new Date(`${m}-01T00:00:00`).toLocaleDateString('en-ZA', { month: 'short', year: 'numeric' })
const r2 = (n: number) => Math.round(n * 100) / 100

export function BackPayPanel({ employeeId, paymentId, periodStart, periodEnd, editable, extraEarnings, calcMonthly, onApply }: {
  employeeId: string; paymentId: string; periodStart: string; periodEnd: string; editable: boolean
  extraEarnings: PayslipExtraLine[]
  /** SARS monthly PAYE on an amount, with this payslip's tax tables and the person's age and credits. */
  calcMonthly: (pay: number) => number
  onApply: (earnings: PayslipExtraLine[]) => void
}) {
  const [history, setHistory] = useState<HistoryRow[] | null>(null)
  const [slips, setSlips] = useState<PastSlip[]>([])
  const [paidElsewhere, setPaidElsewhere] = useState<Map<string, string>>(new Map())
  const [overtime, setOvertime] = useState(true)
  const [err, setErr] = useState<string | null>(null)

  const load = useCallback(async () => {
    const supabase = createClient()
    const [h, s, o] = await Promise.all([
      supabase.from('employee_salary_history' as never).select('effective_date, created_at, kind, monthly_salary, hourly_rate, daily_rate, pay_by_hour, pay_basis').eq('employee_id', employeeId),
      supabase.from('payment_approvals').select('id, period_start, period_end, status, approved_at, created_at, regular_pay, overtime_pay, gross_pay, deductions_breakdown, payslip_lines, audit_log').eq('employee_id', employeeId).in('status', ['approved', 'paid']).lt('period_start', periodStart).order('period_start', { ascending: false }).limit(36),
      supabase.from('payment_approvals').select('id, period_start, payslip_lines').eq('employee_id', employeeId).neq('id', paymentId).neq('status', 'rejected'),
    ])
    if (h.error || s.error) { setErr((h.error ?? s.error)!.message); return }
    setHistory((h.data ?? []) as unknown as HistoryRow[])
    setSlips((s.data ?? []) as unknown as PastSlip[])
    // Months already paid as back pay on another payslip of this person.
    const elsewhere = new Map<string, string>()
    for (const row of (o.data ?? []) as { period_start: string; payslip_lines: { extraEarnings?: PayslipExtraLine[] } | null }[]) {
      for (const m of backPayOf(row.payslip_lines?.extraEarnings ?? []).months) elsewhere.set(m, monthName(row.period_start.slice(0, 7)))
    }
    setPaidElsewhere(elsewhere)
  }, [employeeId, paymentId, periodStart])
  useEffect(() => { void load() }, [load]) // eslint-disable-line react-hooks/set-state-in-effect

  const onSlip = extraEarnings.find(l => l.id.startsWith(BACK_PAY_PREFIX))
  if (err) return <div className="card px-4 py-3 text-[12.5px] text-[#991B1B]">Back pay: {err}</div>
  if (!history) return null

  const months = workOutBackPay({ history, slips, beforePeriodStart: periodStart, includeOvertime: overtime })
  if (months.length === 0 && !onSlip) return null

  const thisYear = taxYearOf(periodEnd)
  const due = (m: BackPayMonth) => m.backPay > 0 && !paidElsewhere.has(m.month)
  const current = months.filter(m => m.taxYear === thisYear && due(m))
  const earlier = months.filter(m => m.taxYear < thisYear && due(m))
  const total = r2(current.reduce((t, m) => t + m.backPay, 0))
  const tax = backPayTax(current, calcMonthly)
  const onSlipNow = onSlip ? backPayOf([onSlip]) : null
  const same = !!onSlipNow && Math.abs(onSlipNow.amount - total) < 0.005 && onSlipNow.months.join() === current.map(m => m.month).join()

  function apply(on: boolean) {
    const rest = extraEarnings.filter(l => !l.id.startsWith(BACK_PAY_PREFIX))
    if (!on || current.length === 0) { onApply(rest); return }
    const ms = current.map(m => m.month)
    onApply([...rest, { id: backPayLineId(tax, ms), label: backPayLabel(ms), amount: total }])
  }

  const th = 'text-left px-2 py-1.5 text-[11.5px] font-semibold text-text-primary bg-primary/10 whitespace-nowrap'
  const td = 'px-2 py-1.5 text-[12.5px] border-b border-divider align-top whitespace-nowrap'
  const btn = 'h-8 px-3 rounded-md text-[12.5px] disabled:opacity-50'
  const per = (m: BackPayMonth) => (m.unit === 'month' ? '' : ` / ${m.unit}`)

  return (
    <div className="card px-4 py-3 space-y-3 border-l-2 border-l-primary">
      <div>
        <p className="section-label">BACK PAY</p>
        <p className="text-[12.5px] text-text-secondary">A pay change in Salary history counts from a date before these months were worked out, so they were paid at the old rate. The difference is worked out on what was paid (salary or hours, less unpaid leave{overtime ? ', with overtime' : ''}).</p>
      </div>
      <div className="overflow-x-auto">
        <table className="border-collapse">
          <thead><tr>
            <th className={th}>Month</th><th className={`${th} text-right`}>Rate paid</th><th className={`${th} text-right`}>Rate now</th>
            <th className={`${th} text-right`}>Pay counted</th><th className={`${th} text-right`}>Back pay</th><th className={th}>Note</th>
          </tr></thead>
          <tbody>
            {months.map(m => (
              <tr key={m.month}>
                <td className={td}>{monthName(m.month)}</td>
                <td className={`${td} text-right`}>{R(m.oldRate)}{per(m)}</td>
                <td className={`${td} text-right`}>{R(m.newRate)}{per(m)}</td>
                <td className={`${td} text-right`}>{m.counted ? R(m.counted) : '—'}</td>
                <td className={`${td} text-right font-medium`}>{m.backPay ? R(m.backPay) : '—'}</td>
                <td className={`${td} whitespace-normal text-text-secondary`}>
                  {paidElsewhere.has(m.month) ? `Already paid on the ${paidElsewhere.get(m.month)} payslip` : m.note ?? (m.taxYear < thisYear ? 'Earlier tax year: needs a SARS directive' : '')}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <label className="flex items-center gap-2 text-[12.5px]"><input type="checkbox" checked={overtime} disabled={!editable} onChange={e => setOvertime(e.target.checked)} /> Include overtime (it was paid at the old rate too)</label>

      <div className="flex flex-wrap items-center gap-2">
        <span className="text-[12.5px]">This tax year: <span className="font-semibold">{R(total)}</span>{total > 0 ? ` · PAYE on it ${R(tax)}` : ''}</span>
        {editable && total > 0 && !same && <button type="button" onClick={() => apply(true)} className={`${btn} bg-primary text-white`}>{onSlip ? 'Update on payslip' : 'Add to payslip'}</button>}
        {editable && onSlip && <button type="button" onClick={() => apply(false)} className={`${btn} border border-border`}>Remove</button>}
      </div>
      <p className="text-[11.5px] text-text-secondary">
        On the payslip as &quot;Back pay&quot; (IRP5 code 3601). PAYE is the SARS way: the tax on this month&apos;s pay plus the extra tax each month would have had.
        {onSlip ? ` Now on the payslip: ${R(onSlip.amount)}.` : ''}
      </p>
      {earlier.length > 0 && (
        <p className="text-[12.5px] text-[#92400E]">Earlier tax year: {R(r2(earlier.reduce((t, m) => t + m.backPay, 0)))} for {earlier.map(m => monthName(m.month)).join(', ')}. SARS needs a tax directive for this. When SARS has issued it, add it with &quot;Add a lump sum with a directive&quot; (back pay for earlier tax years, code 3623).</p>
      )}
    </div>
  )
}
