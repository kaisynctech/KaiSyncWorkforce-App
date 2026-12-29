'use client'

/**
 * Transfers / job changes on the employee profile (30 Dec 2026): branch, department, position and manager moves,
 * recorded by the database whenever they change. HR can set the date a move counts from, and a note. HR / owner only.
 */
import { useCallback, useEffect, useState } from 'react'
import { createClient } from '@/lib/supabase/client'

type Change = { from: string | null; to: string | null }
type Row = { id: string; effective_date: string; created_at: string; changes: Record<string, Change>; note: string | null; changed_by_name: string | null }

const day = (d: string) => new Date(`${d.slice(0, 10)}T00:00:00`).toLocaleDateString('en-ZA', { day: 'numeric', month: 'short', year: 'numeric' })
const whenSaved = (ts: string) => new Date(ts).toLocaleDateString('en-ZA', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Africa/Johannesburg' })
const LABEL: Record<string, string> = { branch: 'Branch', department: 'Department', position: 'Position', manager: 'Manager' }
const ERRORS: Record<string, string> = { NOT_ALLOWED: 'Only HR or the owner can change this.', BAD_DATE: 'Check the date.' }

export function JobChangesCard({ employeeId, refreshKey = '' }: { employeeId: string; refreshKey?: string }) {
  const [rows, setRows] = useState<Row[] | null>(null)
  const [edit, setEdit] = useState<{ id: string; date: string; note: string } | null>(null)
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)
  const [busy, setBusy] = useState(false)

  const load = useCallback(async () => {
    const { data, error } = await createClient().from('employee_job_changes' as never).select('id, effective_date, created_at, changes, note, changed_by_name').eq('employee_id', employeeId)
    if (error) { setRows([]); return }
    setRows(((data ?? []) as unknown as Row[]).sort((a, b) => b.effective_date.localeCompare(a.effective_date) || b.created_at.localeCompare(a.created_at)))
  }, [employeeId])
  useEffect(() => { void load() }, [load, refreshKey]) // eslint-disable-line react-hooks/set-state-in-effect

  async function save() {
    if (!edit) return
    setBusy(true); setMsg(null)
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const { error } = await (createClient().rpc as any)('hr_update_job_change', { p_id: edit.id, p_effective_date: edit.date, p_note: edit.note })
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
        <p className="text-[14px] font-semibold text-text-primary">Transfers and job changes</p>
        <p className="text-[12px] text-text-secondary">Recorded each time the branch, department, position or manager changes. Set the date a move counts from if it isn&apos;t the day it was entered.</p>
      </div>
      <div className="p-4 overflow-x-auto">
        {msg && <p className={`text-[12.5px] mb-2 ${msg.ok ? 'text-[#166534]' : 'text-[#991B1B]'}`}>{msg.text}</p>}
        <table className="w-full border-collapse">
          <thead><tr><th className={th}>From</th><th className={th}>What changed</th><th className={th}>Changed by</th><th className={th}>Note</th><th className={th}></th></tr></thead>
          <tbody>
            {rows.map(r => (
              <tr key={r.id}>
                <td className={`${td} whitespace-nowrap`}>{edit?.id === r.id
                  ? <input type="date" aria-label="Counts from" className={inp} value={edit.date} onChange={e => setEdit({ ...edit, date: e.target.value })} />
                  : day(r.effective_date)}</td>
                <td className={td}>{Object.entries(r.changes ?? {}).map(([k, c]) => (
                  <div key={k}><span className="text-text-secondary">{LABEL[k] ?? k}:</span> {c.from ?? '—'} → <span className="font-medium">{c.to ?? '—'}</span></div>
                ))}</td>
                <td className={td}>{r.changed_by_name ?? '—'}<div className="text-[11px] text-text-secondary">{whenSaved(r.created_at)}</div></td>
                <td className={td}>{edit?.id === r.id
                  ? <input aria-label="Note" className={`${inp} w-56`} maxLength={300} placeholder="e.g. Moved to the Durban site" value={edit.note} onChange={e => setEdit({ ...edit, note: e.target.value })} />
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
