'use client'

import { useEffect, useState } from 'react'
import { createClient } from '@/lib/supabase/client'
import { syncPayslipForDay } from '@/lib/payroll-attendance-sync'
import { manualTimesheetIsOvernight, submitManualTimesheet } from '@/lib/manual-timesheet'

export type TimesheetEmployee = {
  id: string
  name: string
  surname: string
  employee_number?: string | null
}

type Props = {
  companyId: string
  employeeId?: string
  employees?: TimesheetEmployee[]
  sessionToken?: string | null
  /** waiting: a worker's own timesheet was sent to HR and does not count yet. */
  onSaved: (workDate: string, waiting?: boolean) => void
}

export function ManualTimesheetForm({
  companyId,
  employeeId,
  employees,
  sessionToken,
  onSaved,
}: Props) {
  const [pickedId, setPickedId] = useState(employeeId ?? '')
  const [workDate, setWorkDate] = useState('')
  const [timeIn, setTimeIn] = useState('')
  const [timeOut, setTimeOut] = useState('')
  const [notes, setNotes] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [saved, setSaved] = useState<string | null>(null)

  const targetId = employees ? pickedId : (employeeId ?? '')
  // The worker's own form (no employee list): their timesheets go to HR first.
  const own = !employees
  const [listKey, setListKey] = useState(0)

  async function save() {
    setBusy(true)
    setError(null)
    setSaved(null)
    const supabase = createClient()
    const result = await submitManualTimesheet(supabase, {
      companyId,
      employeeId: targetId,
      workDate,
      timeIn,
      timeOut,
      notes,
      sessionToken,
    })
    setBusy(false)
    if (!result.ok) {
      setError(result.message)
      return
    }
    const when = `${workDate}, ${timeIn} to ${timeOut}${manualTimesheetIsOvernight(timeIn, timeOut) ? ' the next day' : ''}`
    setNotes('')
    if (result.waiting) {
      // Sent to HR: nothing changes in attendance or pay until HR approves it.
      setSaved(`Sent to HR for approval: ${when}. It counts once HR approves it.`)
      setListKey(k => k + 1)
      onSaved(workDate, true)
      return
    }
    setSaved(`Saved ${when}.`)
    // Pay follows attendance: refresh this person's pending payslip for that month (keeps HR's edits).
    void syncPayslipForDay(supabase, companyId, targetId, workDate)
    onSaved(workDate)
  }

  return (
    <form
      className="rounded-lg border border-divider bg-surface p-3 space-y-2"
      onSubmit={e => { e.preventDefault(); void save() }}
    >
      <div>
        <p className="text-[13px] font-semibold text-text-primary">{own ? 'Forgot to clock in?' : 'Add timesheet'}</p>
        <p className="text-[12px] text-text-secondary">
          {own
            ? 'Enter the day you worked with your time in and time out, and say why you could not clock in. It goes to HR and counts once HR approves it. '
            : 'Enter a date with a time in and time out. The day is added to attendance and payroll. '}
          For a night shift, enter the date it started; a time out earlier than the time in ends the next day.
        </p>
      </div>
      <div className="flex flex-wrap items-end gap-2">
        {employees && (
          <label className="flex flex-col gap-1 text-[11px] text-text-secondary min-w-[180px]">
            Employee
            <select
              value={pickedId}
              onChange={e => setPickedId(e.target.value)}
              className="h-9 px-2 border border-border rounded text-[13px] bg-background text-text-primary"
            >
              <option value="">Select</option>
              {employees.map(emp => (
                <option key={emp.id} value={emp.id}>
                  {emp.name} {emp.surname}{emp.employee_number ? ` · ${emp.employee_number}` : ''}
                </option>
              ))}
            </select>
          </label>
        )}
        <label className="flex flex-col gap-1 text-[11px] text-text-secondary">
          Date
          <input
            type="date"
            value={workDate}
            onChange={e => setWorkDate(e.target.value)}
            className="h-9 px-2 border border-border rounded text-[13px] bg-background text-text-primary"
          />
        </label>
        <label className="flex flex-col gap-1 text-[11px] text-text-secondary">
          Time in
          <input
            type="time"
            value={timeIn}
            onChange={e => setTimeIn(e.target.value)}
            className="h-9 px-2 border border-border rounded text-[13px] bg-background text-text-primary"
          />
        </label>
        <label className="flex flex-col gap-1 text-[11px] text-text-secondary">
          Time out
          <input
            type="time"
            value={timeOut}
            onChange={e => setTimeOut(e.target.value)}
            className="h-9 px-2 border border-border rounded text-[13px] bg-background text-text-primary"
          />
        </label>
        <label className="flex flex-col gap-1 text-[11px] text-text-secondary flex-1 min-w-[160px]">
          {own ? 'Reason' : 'Note'}
          <input
            value={notes}
            onChange={e => setNotes(e.target.value)}
            placeholder={own ? 'Why you could not clock in' : 'Optional'}
            maxLength={400}
            className="h-9 px-2 border border-border rounded text-[13px] bg-background text-text-primary"
          />
        </label>
        <button
          type="submit"
          disabled={busy}
          className="h-9 px-3 rounded-lg bg-primary text-white text-[13px] font-medium disabled:opacity-50"
        >
          {busy ? 'Saving…' : own ? 'Send to HR' : 'Save day'}
        </button>
      </div>
      {manualTimesheetIsOvernight(timeIn, timeOut) && (
        <p className="text-[12px] text-text-secondary">Ends the next day ({timeIn} to {timeOut}).</p>
      )}
      {error && <p className="text-[12px] text-error">{error}</p>}
      {saved && <p className="text-[12px] text-text-primary">{saved}</p>}
      {own && employeeId && <MyTimesheetRequests key={listKey} companyId={companyId} employeeId={employeeId} sessionToken={sessionToken ?? null} />}
    </form>
  )
}

type MyRequest = { id: string; work_date: string; time_in: string; time_out: string; reason: string | null; status: string; hr_note: string | null }
const REQ_STATUS: Record<string, { label: string; cls: string }> = {
  waiting: { label: 'Waiting for HR', cls: 'text-amber-700' },
  approved: { label: 'Approved', cls: 'text-emerald-700' },
  declined: { label: 'Declined', cls: 'text-red-700' },
}
const hm = (iso: string) => new Date(iso).toLocaleTimeString('en-ZA', { hour: '2-digit', minute: '2-digit', hour12: false })

/** The worker's own timesheets sent to HR in the last 60 days, with HR's answer. */
function MyTimesheetRequests({ companyId, employeeId, sessionToken }: { companyId: string; employeeId: string; sessionToken: string | null }) {
  const [rows, setRows] = useState<MyRequest[] | null>(null)
  useEffect(() => {
    let alive = true
    createClient().rpc('employee_timesheet_requests' as never, {
      p_company_id: companyId, p_employee_id: employeeId, p_session_token: sessionToken,
    } as never).then(({ data, error }) => { if (alive) setRows(error ? [] : ((data ?? []) as MyRequest[])) })
    return () => { alive = false }
  }, [companyId, employeeId, sessionToken])
  if (!rows || rows.length === 0) return null
  return (
    <div className="pt-1">
      <p className="text-[12px] font-semibold text-text-primary mb-1">Sent to HR</p>
      <table className="w-full text-[12px]">
        <tbody>
          {rows.map(r => (
            <tr key={r.id} className="border-t border-divider">
              <td className="py-1 pr-2 whitespace-nowrap">{r.work_date}</td>
              <td className="py-1 pr-2 whitespace-nowrap">{hm(r.time_in)}–{hm(r.time_out)}</td>
              <td className={`py-1 font-medium ${REQ_STATUS[r.status]?.cls ?? ''}`}>
                {REQ_STATUS[r.status]?.label ?? r.status}{r.hr_note ? ` · ${r.hr_note}` : ''}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}
