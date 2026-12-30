'use client'

/**
 * Employment on the employee profile (29 Dec 2026): status, end employment (last day + UIF reason + note),
 * reactivate (undo a mistake, or rehire with a new start date), and the employment history.
 * Only HR and the owner see the actions and history (database rules); the functions are audited.
 */
import { useCallback, useEffect, useState } from 'react'
import { createClient } from '@/lib/supabase/client'
import { UIF_END_REASONS, employmentStatus, endErrorText, reasonLabel } from '@/lib/employment-end'
import { bceaNoticeWeeks, contractWarnings, type ContractPerson } from '@/lib/contract-details'
import { CertificateOfService } from '@/components/employees/CertificateOfService'
import { PersonUi19 } from '@/components/employees/PersonUi19'

type Person = ContractPerson & { id: string; company_id: string; is_active: boolean; employment_date: string | null; termination_date: string | null; termination_reason: number | null; termination_note: string | null }
type Event = { id: string; kind: 'ended' | 'end_changed' | 'reactivated' | 'rehired'; event_date: string; reason: number | null; note: string | null; previous: Record<string, unknown> | null; created_by_name: string | null; created_at: string }

const day = (d: string) => new Date(`${d.slice(0, 10)}T00:00:00`).toLocaleDateString('en-ZA', { day: 'numeric', month: 'short', year: 'numeric' })
const whenSaved = (ts: string) => new Date(ts).toLocaleDateString('en-ZA', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Africa/Johannesburg' })
const todayIso = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}` }
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const rpc = (fn: string, args: Record<string, unknown>) => (createClient().rpc as any)(fn, args) as Promise<{ error: { message: string } | null }>
const KIND: Record<Event['kind'], string> = { ended: 'End of employment recorded', end_changed: 'Last day or reason changed', reactivated: 'Reactivated (mistake undone)', rehired: 'Rehired' }

export function EmploymentCard({ employeeId, onChanged }: { employeeId: string; onChanged?: () => void }) {
  const [p, setP] = useState<Person | null>(null)
  const [events, setEvents] = useState<Event[]>([])
  const [mode, setMode] = useState<'end' | 'reactivate' | null>(null)
  const [lastDay, setLastDay] = useState('')
  const [reason, setReason] = useState('')
  const [note, setNote] = useState('')
  const [rehire, setRehire] = useState(false)
  const [start, setStart] = useState('')
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)
  const [canAct, setCanAct] = useState(false)
  const today = todayIso()

  const load = useCallback(async () => {
    const supabase = createClient()
    const [e, h] = await Promise.all([
      supabase.from('employees').select('id, company_id, name, surname, is_active, employment_date, termination_date, termination_reason, termination_note, employment_type, contract_end_date, fixed_term_reason, probation_end_date, notice_weeks, monthly_salary, hourly_rate, daily_rate, daily_hours, work_days_weekly, pay_by_hour, pay_basis, eti_domestic_worker').eq('id', employeeId).maybeSingle(),
      supabase.from('employee_employment_events' as never).select('id, kind, event_date, reason, note, previous, created_by_name, created_at').eq('employee_id', employeeId).order('created_at', { ascending: false }),
    ])
    const person = (e.data ?? null) as unknown as Person | null
    if (person) {
      const { data: role } = await supabase.rpc('get_my_role', { p_company_id: person.company_id })
      setCanAct(role === 'owner' || role === 'hr')
    }
    setP(person)
    setEvents(h.error ? [] : ((h.data ?? []) as unknown as Event[]))
  }, [employeeId])
  useEffect(() => { void load() }, [load]) // eslint-disable-line react-hooks/set-state-in-effect

  if (!p) return null
  const status = employmentStatus(p, today)

  function open(m: 'end' | 'reactivate') {
    setMsg(null); setMode(m); setNote('')
    if (m === 'end') {
      const ended = !p!.termination_date && p!.contract_end_date && p!.contract_end_date < today
      setLastDay(p!.termination_date ?? (ended ? p!.contract_end_date! : ''))
      setReason(p!.termination_reason ? String(p!.termination_reason) : ended ? '5' : '')
    }
    else { setRehire(false); setStart('') }
  }

  async function submit() {
    if (!p) return
    setBusy(true); setMsg(null)
    const { error } = mode === 'end'
      ? await rpc('hr_end_employment', { p_company_id: p.company_id, p_employee_id: p.id, p_last_day: lastDay, p_reason: Number(reason), p_note: note })
      : await rpc('hr_reactivate_employee', { p_company_id: p.company_id, p_employee_id: p.id, p_new_start: rehire ? start : null, p_note: note })
    setBusy(false)
    if (error) { setMsg({ ok: false, text: endErrorText(error.message) }); return }
    setMsg({ ok: true, text: mode === 'end' ? (lastDay > today ? `Saved. They stay active until ${day(lastDay)}.` : 'Employment ended. They are now inactive and can no longer sign in.') : 'Reactivated.' })
    setMode(null); await load(); onChanged?.()
  }

  const inp = 'h-8 rounded-md border border-border bg-surface px-2 text-[12.5px]'
  const th = 'text-left px-2 py-1.5 text-[11.5px] font-semibold text-text-primary bg-primary/10 whitespace-nowrap'
  const td = 'px-2 py-1.5 text-[12.5px] border-b border-divider align-top'
  const canSubmit = mode === 'end' ? !!lastDay && !!reason : (!rehire || !!start)

  return (
    <div className="bg-surface border border-divider rounded-lg overflow-hidden mt-3">
      <div className="px-4 py-3 border-b border-divider"><p className="text-[14px] font-semibold text-text-primary">Employment</p></div>
      <div className="p-4 space-y-2">
        <table className="border-collapse"><tbody>
          <tr><td className={`${td} text-text-secondary`}>Status</td><td className={`${td} font-medium`}>
            {status === 'active' && <span className="text-[#166534]">Active</span>}
            {status === 'leaving' && <span className="text-[#92400E]">Active · leaving on {day(p.termination_date!)}</span>}
            {status === 'left_still_active' && <span className="text-[#991B1B]">Last day was {day(p.termination_date!)}, still active: deactivate below</span>}
            {status === 'inactive' && <span className="text-text-secondary">Inactive</span>}
          </td></tr>
          <tr><td className={`${td} text-text-secondary`}>Started</td><td className={td}>{p.employment_date ? day(p.employment_date) : '—'}</td></tr>
          {p.contract_end_date && <tr><td className={`${td} text-text-secondary`}>Contract ends</td><td className={td}>{day(p.contract_end_date)}{p.fixed_term_reason ? ` · ${p.fixed_term_reason}` : ''}</td></tr>}
          {p.probation_end_date && <tr><td className={`${td} text-text-secondary`}>Probation ends</td><td className={td}>{day(p.probation_end_date)}</td></tr>}
          <tr><td className={`${td} text-text-secondary`}>Notice period</td><td className={td}>{p.notice_weeks ? `${p.notice_weeks} week${p.notice_weeks === 1 ? '' : 's'}` : `BCEA minimum (${bceaNoticeWeeks(p.employment_date, today, !!p.eti_domestic_worker)} week${bceaNoticeWeeks(p.employment_date, today, !!p.eti_domestic_worker) === 1 ? '' : 's'} now)`}</td></tr>
          {p.termination_date && <tr><td className={`${td} text-text-secondary`}>Last day</td><td className={td}>{day(p.termination_date)}</td></tr>}
          {p.termination_reason && <tr><td className={`${td} text-text-secondary`}>Reason</td><td className={td}>{reasonLabel(p.termination_reason)}{p.termination_note ? ` · ${p.termination_note}` : ''}</td></tr>}
        </tbody></table>

        {contractWarnings(p, today).map(w => <p key={w.text} className={`text-[12.5px] ${w.level === 'bad' ? 'text-[#991B1B]' : 'text-[#92400E]'}`}>{w.text}</p>)}
        {msg && <p className={`text-[12.5px] ${msg.ok ? 'text-[#166534]' : 'text-[#991B1B]'}`}>{msg.text}</p>}

        {canAct && !mode && (
          <div className="flex flex-wrap gap-2">
            {status !== 'inactive' && <button type="button" onClick={() => open('end')} className="h-8 px-3 rounded-md border border-border text-[12.5px]">{p.termination_date ? 'Change last day or reason' : 'End employment'}</button>}
            {status === 'left_still_active' && (
              <button type="button" disabled={busy} onClick={async () => {
                setBusy(true); const { error } = await rpc('set_employee_active', { p_company_id: p.company_id, p_employee_id: p.id, p_is_active: false }); setBusy(false)
                if (error) setMsg({ ok: false, text: endErrorText(error.message) }); else { setMsg({ ok: true, text: 'Deactivated.' }); await load(); onChanged?.() }
              }} className="h-8 px-3 rounded-md bg-[#B91C1C] text-white text-[12.5px] disabled:opacity-50">Deactivate now</button>
            )}
            {(status === 'inactive' || p.termination_date) && <button type="button" onClick={() => open('reactivate')} className="h-8 px-3 rounded-md border border-border text-[12.5px]">{status === 'inactive' ? 'Reactivate' : 'Cancel the leaving date'}</button>}
          </div>
        )}

        {canAct && !mode && p.termination_date && (
          <div className="space-y-2 border-t border-divider pt-2">
            <p className="text-[12.5px] font-semibold text-text-primary">Leaving documents</p>
            <CertificateOfService employeeId={p.id} />
            <PersonUi19 employeeId={p.id} companyId={p.company_id} lastDay={p.termination_date} name={`${(p as { name?: string | null }).name ?? ''} ${(p as { surname?: string | null }).surname ?? ''}`.trim() || 'Employee'} />
          </div>
        )}

        {mode === 'end' && (
          <div className="border-l-2 border-l-primary pl-3 space-y-2">
            <div className="flex flex-wrap items-end gap-3">
              <label className="text-[12px] text-text-secondary">Last day worked<br /><input type="date" aria-label="Last day worked" className={inp} value={lastDay} min={p.employment_date ?? undefined} onChange={e => setLastDay(e.target.value)} /></label>
              <label className="text-[12px] text-text-secondary">Reason (UIF)<br />
                <select aria-label="Reason (UIF)" className={`${inp} max-w-[260px]`} value={reason} onChange={e => setReason(e.target.value)}>
                  <option value="">Choose…</option>
                  {UIF_END_REASONS.map(([c, n]) => <option key={c} value={c}>{n}</option>)}
                </select>
              </label>
              <label className="text-[12px] text-text-secondary">Note (optional)<br /><input aria-label="Note" maxLength={500} className={`${inp} w-64`} value={note} onChange={e => setNote(e.target.value)} /></label>
            </div>
            <p className="text-[12px] text-text-secondary">{lastDay && lastDay > today ? `They stay active and are paid until ${day(lastDay)}. After that, deactivate them.` : 'They become inactive straight away and can no longer sign in. Payroll pays up to the last day.'}</p>
            <div className="flex gap-2">
              <button type="button" disabled={busy || !canSubmit} onClick={() => void submit()} className="h-8 px-3 rounded-md bg-primary text-white text-[12.5px] disabled:opacity-50">{busy ? 'Saving…' : 'Save'}</button>
              <button type="button" onClick={() => setMode(null)} className="text-[12.5px] text-text-secondary">Close</button>
            </div>
          </div>
        )}

        {mode === 'reactivate' && (
          <div className="border-l-2 border-l-primary pl-3 space-y-2">
            <label className="flex items-center gap-2 text-[12.5px]"><input type="radio" name="react" checked={!rehire} onChange={() => setRehire(false)} /> Undo a mistake (they never left; start date stays {p.employment_date ? day(p.employment_date) : '—'})</label>
            {status === 'inactive' && <label className="flex items-center gap-2 text-[12.5px]"><input type="radio" name="react" checked={rehire} onChange={() => setRehire(true)} /> Rehired after leaving</label>}
            {rehire && <label className="text-[12px] text-text-secondary block">New start date<br /><input type="date" aria-label="New start date" className={inp} value={start} min={p.termination_date ?? undefined} onChange={e => setStart(e.target.value)} /></label>}
            <label className="text-[12px] text-text-secondary block">Note (optional)<br /><input aria-label="Note" maxLength={500} className={`${inp} w-64`} value={note} onChange={e => setNote(e.target.value)} /></label>
            <p className="text-[12px] text-text-secondary">The last day and reason are cleared from the person and kept in the history below.</p>
            <div className="flex gap-2">
              <button type="button" disabled={busy || !canSubmit} onClick={() => void submit()} className="h-8 px-3 rounded-md bg-primary text-white text-[12.5px] disabled:opacity-50">{busy ? 'Saving…' : status === 'inactive' ? 'Reactivate' : 'Cancel the leaving date'}</button>
              <button type="button" onClick={() => setMode(null)} className="text-[12.5px] text-text-secondary">Close</button>
            </div>
          </div>
        )}

        {events.length > 0 && (
          <div className="overflow-x-auto pt-1">
            <p className="text-[12.5px] font-semibold text-text-primary mb-1">Employment history</p>
            <table className="w-full border-collapse">
              <thead><tr><th className={th}>What</th><th className={th}>Date</th><th className={th}>Reason / note</th><th className={th}>By</th></tr></thead>
              <tbody>{events.map(e => (
                <tr key={e.id}>
                  <td className={td}>{KIND[e.kind]}</td>
                  <td className={`${td} whitespace-nowrap`}>{e.kind === 'ended' || e.kind === 'end_changed' ? `Last day ${day(e.event_date)}` : e.kind === 'rehired' ? `Back from ${day(e.event_date)}` : day(e.event_date)}</td>
                  <td className={td}>{[reasonLabel(e.reason), e.note].filter(Boolean).join(' · ') || '—'}
                    {e.kind === 'rehired' && e.previous?.employment_date ? <div className="text-[11px] text-text-secondary">Previous start {day(String(e.previous.employment_date))}, last day {e.previous.termination_date ? day(String(e.previous.termination_date)) : '—'}</div> : null}
                  </td>
                  <td className={td}>{e.created_by_name ?? '—'}<div className="text-[11px] text-text-secondary">{whenSaved(e.created_at)}</div></td>
                </tr>
              ))}</tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  )
}
