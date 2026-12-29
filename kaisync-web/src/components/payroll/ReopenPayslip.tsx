'use client'

/**
 * Reopen an approved payslip for correction (30 Dec 2026). HR / owner give a reason; the database refuses when the
 * pay period is locked or an IRP5 is issued, and needs a promise of a corrected EMP201 if that month's EMP201 is
 * recorded. The payslip goes back to pending and is hidden from the employee; everything is in the audit trail.
 */
import { useState } from 'react'
import { createClient } from '@/lib/supabase/client'

type Check = { status: string; released: boolean; period_locked: boolean; certificate: string | null; emp201_recorded: boolean; xero: boolean }
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const rpc = (fn: string, args: Record<string, unknown>) => (createClient().rpc as any)(fn, args) as Promise<{ data: unknown; error: { message: string } | null }>
const ERRORS: Record<string, string> = {
  NOT_ALLOWED: 'Only HR or the owner can reopen a payslip.', NOT_APPROVED: 'This payslip is not approved, so it can be edited already.',
  REASON_REQUIRED: 'Give the reason (at least 5 characters).', PERIOD_LOCKED: 'This pay period is locked. Unlock it on the Payroll page first.',
  CERTIFICATE_ISSUED: 'An IRP5 / IT3(a) is issued for this person and tax year. Cancel it on the SARS tab first, then reissue it after the correction.',
  EMP201_RECORDED: 'This month\'s EMP201 is recorded. Tick that you will submit a corrected EMP201.',
}
const errText = (m: string) => { const k = Object.keys(ERRORS).find(x => m.includes(x)); return k ? ERRORS[k] : m }

export function ReopenPayslip({ paymentId, monthLabel, onDone }: { paymentId: string; monthLabel: string; onDone: () => void }) {
  const [check, setCheck] = useState<Check | null>(null)
  const [reason, setReason] = useState('')
  const [emp201, setEmp201] = useState(false)
  const [paid, setPaid] = useState<'' | 'yes' | 'no'>('')
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<string | null>(null)

  async function start() {
    setBusy(true); setMsg(null)
    const { data, error } = await rpc('hr_payslip_reopen_check', { p_payslip_id: paymentId })
    setBusy(false)
    if (error) { setMsg(errText(error.message)); return }
    setCheck(data as Check); setReason(''); setEmp201(false); setPaid('')
  }

  async function reopen() {
    setBusy(true); setMsg(null)
    const { error } = await rpc('hr_reopen_payslip', { p_payslip_id: paymentId, p_reason: reason, p_emp201_will_correct: emp201, p_money_paid: paid === 'yes' })
    setBusy(false)
    if (error) { setMsg(errText(error.message)); return }
    onDone()
  }

  const blocked = !!check && (check.period_locked || !!check.certificate)
  const ready = !!check && !blocked && reason.trim().length >= 5 && paid !== '' && (!check.emp201_recorded || emp201)

  if (!check) return (
    <div className="flex flex-col items-end gap-1">
      <button type="button" disabled={busy} onClick={() => void start()} className="h-9 px-4 rounded-md border border-border bg-surface text-[13px] font-medium text-text-primary hover:border-primary disabled:opacity-50">{busy ? 'Checking…' : 'Reopen for correction'}</button>
      {msg && <p className="text-[12px] text-[#991B1B]">{msg}</p>}
    </div>
  )

  return (
    <div className="card px-4 py-3 space-y-2 border-l-2 border-l-primary">
      <p className="text-[13px] font-semibold text-text-primary">Reopen this payslip for correction</p>
      <p className="text-[12.5px] text-text-secondary">It goes back to Pending{check.released ? ' and is hidden from the employee' : ''}. You correct it, then approve and release it again. The reopen, the reason and who did it are kept in the audit trail.</p>
      {check.period_locked && <p className="text-[12.5px] text-[#991B1B]">{ERRORS.PERIOD_LOCKED}</p>}
      {check.certificate && <p className="text-[12.5px] text-[#991B1B]">{ERRORS.CERTIFICATE_ISSUED} (certificate {check.certificate})</p>}
      {!blocked && (
        <>
          {check.emp201_recorded && (
            <label className="flex items-start gap-2 text-[12.5px] text-[#92400E]">
              <input type="checkbox" className="mt-0.5" checked={emp201} onChange={e => setEmp201(e.target.checked)} />
              <span>The EMP201 for {monthLabel} is recorded as submitted to SARS. If the correction changes PAYE, UIF or SDL, I will submit a corrected EMP201 for {monthLabel} (the SARS tab will show the difference).</span>
            </label>
          )}
          {check.xero && <p className="text-[12.5px] text-[#92400E]">This payslip was sent to Xero. Update or reverse the journal in Xero after the correction.</p>}
          <div className="text-[12.5px]">
            <p className="text-text-primary">Has the pay for this payslip already been paid into the employee&apos;s account?</p>
            <label className="mr-4"><input type="radio" name="reopen-paid" checked={paid === 'no'} onChange={() => setPaid('no')} /> No</label>
            <label><input type="radio" name="reopen-paid" checked={paid === 'yes'} onChange={() => setPaid('yes')} /> Yes</label>
            {paid === 'yes' && <p className="text-[#92400E] mt-1">The money has gone already. It is usually better to leave this payslip as it is and put the correction on next month&apos;s payslip (an extra line). Reopen only if you will pay or recover the difference now.</p>}
          </div>
          <label className="block text-[12px] text-text-secondary">Reason (kept in the audit trail)
            <textarea aria-label="Reason for reopening" maxLength={500} rows={2} value={reason} onChange={e => setReason(e.target.value)} placeholder="e.g. Overtime on 12 Dec was not included" className="mt-1 w-full rounded-md border border-border bg-surface px-2 py-1 text-[12.5px] text-text-primary" />
          </label>
        </>
      )}
      {msg && <p className="text-[12.5px] text-[#991B1B]">{msg}</p>}
      <div className="flex gap-2">
        {!blocked && <button type="button" disabled={busy || !ready} onClick={() => void reopen()} className="h-8 px-3 rounded-md bg-primary text-white text-[12.5px] disabled:opacity-50">{busy ? 'Reopening…' : 'Reopen payslip'}</button>}
        <button type="button" onClick={() => { setCheck(null); setMsg(null) }} className="text-[12.5px] text-text-secondary">Close</button>
      </div>
    </div>
  )
}
