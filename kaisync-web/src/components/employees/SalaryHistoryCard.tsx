'use client'

/**
 * Salary history on the employee profile (29 Dec 2026). Only HR and the owner can see it (database rule).
 * Rows are recorded automatically when pay rates change; HR can correct the date a change counts from, and the note.
 */
import { useCallback, useEffect, useState } from 'react'
import { createClient } from '@/lib/supabase/client'
import { salaryViews, type SalaryRow, type SalaryView } from '@/lib/salary-history'

const COLS = 'id, effective_date, created_at, kind, monthly_salary, hourly_rate, daily_rate, pay_by_hour, pay_basis, changed_by_name, note'
const day = (d: string) => new Date(`${d.slice(0, 10)}T00:00:00`).toLocaleDateString('en-ZA', { day: 'numeric', month: 'short', year: 'numeric' })
const whenSaved = (ts: string) => new Date(ts).toLocaleDateString('en-ZA', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Africa/Johannesburg' })
const ERRORS: Record<string, string> = { NOT_ALLOWED: 'Only HR or the owner can change this.', BAD_DATE: 'Check the date.', BASELINE_DATE: 'The first row is the pay on the day history started: its date can\'t change.' }

export function SalaryHistoryCard({ employeeId, refreshKey = 0 }: { employeeId: string; refreshKey?: number }) {
  const [rows, setRows] = useState<SalaryView[] | null>(null)
  const [edit, setEdit] = useState<{ id: string; date: string; note: string } | null>(null)
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)
  const [busy, setBusy] = useState(false)

  const load = useCallback(async () => {
    const { data, error } = await createClient().from('employee_salary_history' as never).select(COLS).eq('employee_id', employeeId)
    if (error) { setRows([]); return }
    setRows(salaryViews((data ?? []) as unknown as SalaryRow[]))
  }, [employeeId])
  useEffect(() => { void load() }, [load, refreshKey]) // eslint-disable-line react-hooks/set-state-in-effect

  async function save() {
    if (!edit) return
    setBusy(true); setMsg(null)
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const { error } = await (createClient().rpc as any)('hr_update_salary_history', { p_id: edit.id, p_effective_date: edit.date, p_note: edit.note })
    setBusy(false)
    if (error) { const k = Object.keys(ERRORS).find(x => error.message.includes(x)); setMsg({ ok: false, text: k ? ERRORS[k] : error.message }); return }
    setMsg({ ok: true, text: 'Saved.' }); setEdit(null); await load()
  }

  if (!rows || !rows.length) return null
  const th = 'text-left px-2 py-1.5 text-[11.5px] font-semibold text-text-primary bg-primary/10 whitespace-nowrap'
  const td = 'px-2 py-1.5 text-[12.5px] border-b border-divider align-top'
  const inp = 'h-7 rounded-md border border-border bg-surface px-1.5 text-[12px]'

  return (
    <div className="bg-surface border border-divider rounded-lg overflow-hidden mt-3">
      <div className="px-4 py-3 border-b border-divider">
        <p className="text-[14px] font-semibold text-text-primary">Salary history</p>
        <p className="text-[12px] text-text-secondary">Recorded each time pay is changed. Set the date a change counts from if it isn&apos;t the day it was entered.</p>
      </div>
      <div className="p-4 overflow-x-auto">
        {msg && <p className={`text-[12.5px] mb-2 ${msg.ok ? 'text-[#166534]' : 'text-[#991B1B]'}`}>{msg.text}</p>}
        <table className="w-full border-collapse">
          <thead><tr><th className={th}>From</th><th className={th}>Pay</th><th className={th}>Change</th><th className={th}>Changed by</th><th className={th}>Note</th><th className={th}></th></tr></thead>
          <tbody>
            {rows.map(r => (
              <tr key={r.id}>
                <td className={`${td} whitespace-nowrap`}>{edit?.id === r.id && r.kind !== 'baseline'
                  ? <input type="date" aria-label="Effective from" className={inp} value={edit.date} onChange={e => setEdit({ ...edit, date: e.target.value })} />
                  : day(r.effective_date)}</td>
                <td className={`${td} whitespace-nowrap`}>{r.pay}</td>
                <td className={td}>{r.kind === 'baseline' ? <span className="text-text-secondary">Pay when history started</span> : r.kind === 'start' ? <span className="text-text-secondary">Starting pay</span> : r.change ?? '—'}</td>
                <td className={td}>{r.changed_by_name ?? '—'}<div className="text-[11px] text-text-secondary">{whenSaved(r.created_at)}</div></td>
                <td className={td}>{edit?.id === r.id
                  ? <input aria-label="Note" className={`${inp} w-56`} maxLength={300} placeholder="e.g. Annual increase" value={edit.note} onChange={e => setEdit({ ...edit, note: e.target.value })} />
                  : (r.note ?? '')}</td>
                <td className={`${td} whitespace-nowrap`}>{edit?.id === r.id ? (
                  <span className="inline-flex gap-2">
                    <button type="button" disabled={busy || !edit.date} onClick={() => void save()} className="h-7 px-2.5 rounded-md bg-primary text-white text-[12px] disabled:opacity-50">Save</button>
                    <button type="button" onClick={() => setEdit(null)} className="text-[12px] text-text-secondary">Close</button>
                  </span>
                ) : <button type="button" className="text-[12px] text-primary underline" onClick={() => { setMsg(null); setEdit({ id: r.id, date: r.effective_date, note: r.note ?? '' }) }}>Edit</button>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  )
}
