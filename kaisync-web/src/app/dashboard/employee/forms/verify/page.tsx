'use client'

import Link from 'next/link'
import { useCallback, useEffect, useState } from 'react'
import { useEmployeeModuleGate } from '@/lib/employee-module-gate'
import { useWorker } from '@/components/forms/useWorker'
import { Card, StatusPill } from '@/components/forms/FormBits'
import { DailyCheckView, VerifyPanel } from '@/components/forms/DailyCheckView'
import { dayLabel, formError, formsRpc, timeOf, workerArgs, type FormRecord, type TeamRow } from '@/lib/digital-forms'

/** Supervisor on the phone: the team's PPE checks for a day; open one to verify. */
export default function VerifyPage() {
  const allowed = useEmployeeModuleGate('paperless')
  const { ids, ready } = useWorker(allowed === true)
  const [day, setDay] = useState('')
  const [rows, setRows] = useState<TeamRow[] | null>(null)
  const [open, setOpen] = useState<FormRecord | null>(null)
  const [err, setErr] = useState<string | null>(null)

  const load = useCallback(async () => {
    const { data, error } = await formsRpc<TeamRow[]>('employee_team_daily_checks', { ...workerArgs(ids()), p_day: day || null })
    if (error) setErr(formError(error))
    setRows(Array.isArray(data) ? data : [])
  }, [ids, day])

  // eslint-disable-next-line react-hooks/set-state-in-effect -- load on ready (same as other portal screens)
  useEffect(() => { if (ready) void load() }, [ready, load])

  async function openRow(r: TeamRow) {
    if (!r.submission_id) return
    const { data, error } = await formsRpc<FormRecord>('employee_get_form', { ...workerArgs(ids()), p_submission_id: r.submission_id })
    if (error) { setErr(formError(error)); return }
    setOpen(data)
  }

  if (allowed === false) return null

  if (open) {
    return (
      <div className="flex h-full flex-col">
        <div className="flex shrink-0 items-center gap-2 border-b border-slate-200 bg-white px-4 py-3">
          <button type="button" onClick={() => setOpen(null)} className="material-icons-outlined text-[22px] text-slate-500" aria-label="Back">arrow_back</button>
          <h1 className="flex-1 text-[16px] font-semibold text-slate-900">{open.data.employee?.name ?? 'PPE check'}</h1>
        </div>
        <div className="flex-1 overflow-y-auto">
          <div className="mx-auto max-w-lg space-y-3 p-4 pb-10">
            <DailyCheckView rec={open} />
            {open.status === 'to_verify' && (
              <VerifyPanel rec={open} onSave={async (answers, comment, signature) => {
                const { error } = await formsRpc('employee_verify_daily_check', {
                  ...workerArgs(ids()), p_submission_id: open.id, p_answers: answers, p_comment: comment, p_signature: signature,
                })
                if (error) return formError(error)
                setOpen(null)
                void load()
                return null
              }} />
            )}
          </div>
        </div>
      </div>
    )
  }

  const toVerify = rows?.filter(r => r.status === 'to_verify').length ?? 0
  return (
    <div className="flex h-full flex-col">
      <div className="flex shrink-0 items-center gap-2 border-b border-slate-200 bg-white px-4 py-3">
        <Link href="/dashboard/employee/forms" className="material-icons-outlined text-[22px] text-slate-500" aria-label="Back">arrow_back</Link>
        <h1 className="flex-1 text-[16px] font-semibold text-slate-900">PPE checks · my team</h1>
        <input type="date" value={day} onChange={e => setDay(e.target.value)} className="h-8 rounded-lg border border-slate-300 px-2 text-[12px]" />
      </div>
      <div className="flex-1 overflow-y-auto">
        <div className="mx-auto max-w-2xl space-y-3 p-4">
          {err && <p className="text-[12.5px] text-red-700">{err}</p>}
          <p className="text-[12.5px] text-slate-600">{dayLabel(day || new Date().toISOString())} · {toVerify} to verify</p>
          <Card className="!p-0 overflow-hidden">
            {rows === null ? <p className="p-4 text-[13px] text-slate-500">Loading…</p> : rows.length === 0 ? (
              <p className="p-4 text-[13px] text-slate-500">Nobody reports to you in KaiSync. HR sets supervisors on each employee.</p>
            ) : (
              <table className="w-full text-[12px]">
                <thead className="border-b border-slate-200 bg-slate-50 text-left text-[11px] text-slate-700">
                  <tr><th className="px-2.5 py-1.5">Employee</th><th className="px-2 py-1.5">In</th><th className="px-2 py-1.5">Check</th><th className="px-2 py-1.5">Failed</th><th className="px-2.5 py-1.5 text-right">Status</th></tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {rows.map(r => (
                    <tr key={r.employee_id} onClick={() => void openRow(r)} className={r.submission_id ? 'cursor-pointer hover:bg-slate-50' : ''}>
                      <td className="px-2.5 py-1.5"><div className="font-medium text-slate-900">{r.name}</div><div className="text-[10.5px] text-slate-500">{r.number ?? ''}</div></td>
                      <td className="px-2 py-1.5">{timeOf(r.clocked_in_at)}</td>
                      <td className="px-2 py-1.5">{timeOf(r.submitted_at)}</td>
                      <td className={`px-2 py-1.5 ${r.failed_items.length ? 'font-semibold text-red-700' : 'text-slate-500'}`}>{r.failed_items.length ? r.failed_items.join(', ') : r.submission_id ? 'none' : '—'}</td>
                      <td className="px-2.5 py-1.5 text-right">{r.status === 'to_verify' ? <span className="rounded-md bg-[#1E3A5F] px-2 py-1 text-[11px] font-semibold text-white">Verify</span> : <StatusPill status={r.submission_id ? r.status : null} />}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </Card>
        </div>
      </div>
    </div>
  )
}
