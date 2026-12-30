'use client'

/**
 * Final pay on the payslip for the month of a person's last day (30 Dec 2026). BCEA s40: leave not taken is paid out
 * (SARS: annual payment, code 3605, taxed with the bonus method); s38: notice pay when the notice is not worked
 * (normal income, 3601); s41: minimum severance on retrenchment (needs a SARS tax directive: added with "Add a lump sum with a directive", code 3901).
 * HR / owner can see and use it; the lines go on the payslip as income lines and are saved with it.
 */
import { useCallback, useEffect, useState } from 'react'
import { createClient } from '@/lib/supabase/client'
import { FINAL_PAY_LEAVE_ID, FINAL_PAY_NOTICE_ID, bceaRates, completedYears, type RatePerson } from '@/lib/payroll/final-pay'
import { bceaNoticeWeeks } from '@/lib/contract-details'
import { reasonLabel } from '@/lib/employment-end'
import type { PayslipExtraLine } from '@/lib/payslip-extra-lines'

type Person = RatePerson & { employment_date: string | null; termination_date: string | null; termination_reason: number | null; notice_weeks: number | null; eti_domestic_worker: boolean | null }
type Owed = { year_start: string; year_end: string; mode: string; annual_days: number; share: number; earned: number; carried: number; carried_expired: boolean; used_before: number; taken: number; owed: number }

const R = (v: number) => `R${v.toLocaleString('en-ZA', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
const day = (d: string) => new Date(`${d.slice(0, 10)}T00:00:00`).toLocaleDateString('en-ZA', { day: 'numeric', month: 'short', year: 'numeric' })
const r2 = (n: number) => Math.round(n * 100) / 100
const num = (s: string) => { const n = Number(String(s).replace(',', '.')); return Number.isFinite(n) && n >= 0 ? n : 0 }

export function FinalPayPanel({ employeeId, paymentId, periodStart, periodEnd, editable, extraEarnings, onApply }: {
  employeeId: string; paymentId: string; periodStart: string; periodEnd: string; editable: boolean
  extraEarnings: PayslipExtraLine[]; onApply: (earnings: PayslipExtraLine[]) => void
}) {
  const [p, setP] = useState<Person | null>(null)
  const [owed, setOwed] = useState<Owed | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const [days, setDays] = useState('')
  const [noticeOn, setNoticeOn] = useState(false)
  const [weeks, setWeeks] = useState('')
  const [elsewhere, setElsewhere] = useState<string[]>([])

  const load = useCallback(async () => {
    const supabase = createClient()
    const { data } = await supabase.from('employees').select('employment_date, termination_date, termination_reason, notice_weeks, eti_domestic_worker, monthly_salary, hourly_rate, daily_rate, daily_hours, work_days_weekly, pay_by_hour, pay_basis' as never).eq('id', employeeId).maybeSingle()
    const person = (data ?? null) as unknown as Person | null
    setP(person)
    if (!person?.termination_date || person.termination_date < periodStart || person.termination_date > periodEnd) return
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const { data: o, error } = await (supabase.rpc as any)('hr_annual_leave_owed', { p_employee_id: employeeId, p_last_day: person.termination_date })
    if (error) { setErr(error.message.includes('NOT_ALLOWED') ? null : error.message); return }
    setOwed(o as Owed)
    // Leave already paid out on another payslip of this person.
    const { data: others } = await supabase.from('payment_approvals').select('id, period_start, earnings_breakdown').eq('employee_id', employeeId).neq('id', paymentId).neq('status', 'rejected')
    setElsewhere(((others ?? []) as { period_start: string; earnings_breakdown: unknown }[])
      .filter(s => Array.isArray(s.earnings_breakdown) && (s.earnings_breakdown as { label?: string }[]).some(l => /^leave paid out\b/i.test(String(l.label ?? ''))))
      .map(s => new Date(`${s.period_start}T00:00:00`).toLocaleDateString('en-ZA', { month: 'long', year: 'numeric' })))
  }, [employeeId, paymentId, periodStart, periodEnd])
  useEffect(() => { void load() }, [load]) // eslint-disable-line react-hooks/set-state-in-effect

  const leaveLine = extraEarnings.find(l => l.id === FINAL_PAY_LEAVE_ID)
  const noticeLine = extraEarnings.find(l => l.id === FINAL_PAY_NOTICE_ID)
  useEffect(() => {
    if (!owed || !p) return
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setDays(d => d || (leaveLine ? (leaveLine.label.match(/\(([\d.]+) days?\)/)?.[1] ?? String(owed.owed)) : String(owed.owed)))
    setNoticeOn(n => n || !!noticeLine)
    setWeeks(w => w || (noticeLine ? (noticeLine.label.match(/\(([\d.]+) weeks?\)/)?.[1] ?? '') : String(p.notice_weeks ?? bceaNoticeWeeks(p.employment_date, p.termination_date!, !!p.eti_domestic_worker))))
  }, [owed, p, leaveLine, noticeLine])

  if (!p?.termination_date || p.termination_date < periodStart || p.termination_date > periodEnd) return null
  if (!owed) return err ? <div className="card px-4 py-3 text-[12.5px] text-[#991B1B]">Final pay: {err}</div> : null

  const rates = bceaRates(p)
  const leaveDays = num(days)
  const leaveAmount = r2(leaveDays * rates.daily)
  const noticeWeeks = num(weeks)
  const noticeAmount = r2(noticeWeeks * rates.weekly)
  const minNotice = bceaNoticeWeeks(p.employment_date, p.termination_date, !!p.eti_domestic_worker)
  const years = completedYears(p.employment_date, p.termination_date)

  function apply(which: 'leave' | 'notice', on: boolean) {
    const rest = extraEarnings.filter(l => l.id !== (which === 'leave' ? FINAL_PAY_LEAVE_ID : FINAL_PAY_NOTICE_ID))
    if (!on) { onApply(rest); return }
    const line: PayslipExtraLine = which === 'leave'
      ? { id: FINAL_PAY_LEAVE_ID, label: `Leave paid out (${leaveDays} day${leaveDays === 1 ? '' : 's'})`, amount: leaveAmount }
      : { id: FINAL_PAY_NOTICE_ID, label: `Notice pay (${noticeWeeks} week${noticeWeeks === 1 ? '' : 's'})`, amount: noticeAmount }
    onApply([...rest, line])
  }

  const th = 'text-left px-2 py-1.5 text-[11.5px] font-semibold text-text-primary bg-primary/10 whitespace-nowrap'
  const td = 'px-2 py-1.5 text-[12.5px] border-b border-divider align-top'
  const inp = 'h-8 w-24 rounded-md border border-border bg-surface px-2 text-[12.5px]'
  const btn = 'h-8 px-3 rounded-md text-[12.5px] disabled:opacity-50'

  return (
    <div className="card px-4 py-3 space-y-3 border-l-2 border-l-primary">
      <div>
        <p className="section-label">FINAL PAY</p>
        <p className="text-[12.5px] text-text-secondary">Last day {day(p.termination_date)}{p.termination_reason ? ` · ${reasonLabel(p.termination_reason)}` : ''}. Leave not taken must be paid out (BCEA s40). Daily rate: {R(rates.daily)} ({rates.basis}).</p>
      </div>
      {elsewhere.length > 0 && <p className="text-[12.5px] text-[#991B1B]">Leave was already paid out on the {elsewhere.join(', ')} payslip. Check before paying it again.</p>}

      <div className="overflow-x-auto">
        <table className="border-collapse"><thead><tr><th className={th}>Annual leave, leave year {day(owed.year_start)} – {day(owed.year_end)}</th><th className={`${th} text-right`}>Days</th></tr></thead>
          <tbody>
            <tr><td className={td}>Built up to the last day ({owed.annual_days} days a year × {Math.round(owed.share * 1000) / 10}%{owed.mode === 'monthly' ? ', full months' : ''})</td><td className={`${td} text-right`}>{owed.earned}</td></tr>
            {owed.carried > 0 && <tr><td className={td}>Carried from last year{owed.carried_expired ? ' (the part used before they expired)' : ''}</td><td className={`${td} text-right`}>{owed.carried}</td></tr>}
            {owed.used_before > 0 && <tr><td className={td}>Taken before KaiSync this year</td><td className={`${td} text-right`}>−{owed.used_before}</td></tr>}
            <tr><td className={td}>Approved leave taken up to the last day</td><td className={`${td} text-right`}>−{owed.taken}</td></tr>
            <tr><td className={`${td} font-semibold`}>Owed</td><td className={`${td} text-right font-semibold`}>{owed.owed}</td></tr>
          </tbody>
        </table>
      </div>
      <div className="flex flex-wrap items-end gap-2">
        <label className="text-[12px] text-text-secondary">Days to pay out<br /><input aria-label="Leave days to pay out" className={inp} inputMode="decimal" value={days} disabled={!editable} onChange={e => setDays(e.target.value)} /></label>
        <span className="text-[12.5px] pb-1.5">× {R(rates.daily)} = <span className="font-semibold">{R(leaveAmount)}</span></span>
        {editable && <button type="button" disabled={!(leaveAmount > 0)} onClick={() => apply('leave', true)} className={`${btn} bg-primary text-white`}>{leaveLine ? 'Update on payslip' : 'Add to payslip'}</button>}
        {editable && leaveLine && <button type="button" onClick={() => apply('leave', false)} className={`${btn} border border-border`}>Remove</button>}
      </div>
      <p className="text-[11.5px] text-text-secondary">On the payslip as &quot;Leave paid out&quot;. Taxed like a bonus (annual payment, IRP5 code 3605).{leaveLine ? ` Now on the payslip: ${R(leaveLine.amount)}.` : ''}</p>

      <div className="border-t border-divider pt-2 space-y-1.5">
        <label className="flex items-center gap-2 text-[12.5px]"><input type="checkbox" checked={noticeOn} disabled={!editable} onChange={e => { setNoticeOn(e.target.checked); if (!e.target.checked && noticeLine) apply('notice', false) }} /> Notice is not worked: pay notice instead (BCEA s38)</label>
        {noticeOn && (
          <div className="flex flex-wrap items-end gap-2">
            <label className="text-[12px] text-text-secondary">Weeks<br /><input aria-label="Notice weeks" className={inp} inputMode="decimal" value={weeks} disabled={!editable} onChange={e => setWeeks(e.target.value)} /></label>
            <span className="text-[12.5px] pb-1.5">× {R(rates.weekly)} a week = <span className="font-semibold">{R(noticeAmount)}</span></span>
            {editable && <button type="button" disabled={!(noticeAmount > 0)} onClick={() => apply('notice', true)} className={`${btn} bg-primary text-white`}>{noticeLine ? 'Update on payslip' : 'Add to payslip'}</button>}
          </div>
        )}
        {noticeOn && noticeWeeks > 0 && noticeWeeks < minNotice && <p className="text-[12px] text-[#92400E]">The legal minimum notice is {minNotice} week{minNotice === 1 ? '' : 's'} for this person.</p>}
        {noticeOn && <p className="text-[11.5px] text-text-secondary">Taxed as normal pay (IRP5 code 3601).</p>}
      </div>

      {p.termination_reason === 11 && (
        <p className="text-[12.5px] text-[#92400E] border-t border-divider pt-2">Retrenchment: the legal minimum severance pay is one week&apos;s pay per completed year of service (BCEA s41): {years} year{years === 1 ? '' : 's'} × {R(rates.weekly)} = {R(r2(years * rates.weekly))}. Severance needs a SARS tax directive (IRP3(a) on eFiling). When SARS has issued it, add it below with &quot;Add a lump sum with a directive&quot; (severance, code 3901).</p>
      )}
    </div>
  )
}
