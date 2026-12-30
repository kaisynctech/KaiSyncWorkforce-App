'use client'

/**
 * Attendance › Overtime (31 Dec 2026): clocked overtime per person per day, to approve (all or part) or decline.
 * With the payroll setting "Pay overtime only when approved" on, only approved hours are paid. BCEA s10 warnings.
 */
import Link from 'next/link'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { createClient } from '@/lib/supabase/client'
import { syncPayslipForDay } from '@/lib/payroll-attendance-sync'
import { loadOvertimeMonth, type OtDay, type OtMonth, matchesPerson } from '@/lib/overtime-days'
import { bceaOvertimeWarnings, overtimeStatus, type OvertimeStatus } from '@/lib/payroll/overtime-approval'

const thisMonth = () => new Date().toISOString().slice(0, 7)
const shift = (m: string, d: number) => new Date(Date.UTC(Number(m.slice(0, 4)), Number(m.slice(5, 7)) - 1 + d, 1)).toISOString().slice(0, 7)
const monthLabel = (m: string) => new Date(`${m}-01T00:00:00Z`).toLocaleString('en-ZA', { month: 'long', year: 'numeric', timeZone: 'UTC' })
const dayLabel = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString('en-ZA', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' })
const time = (d: Date | null, tz: string) => d ? d.toLocaleTimeString('en-ZA', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: tz }) : '—'
const H = (n: number) => n.toFixed(2)
const PAGE = 200
const STATUS: Record<OvertimeStatus, { label: string; cls: string }> = {
  waiting: { label: 'Waiting', cls: 'bg-amber-100 text-amber-800' },
  approved: { label: 'Approved', cls: 'bg-green-100 text-green-700' },
  part: { label: 'Part approved', cls: 'bg-blue-100 text-blue-700' },
  declined: { label: 'Declined', cls: 'bg-red-100 text-red-700' },
  changed: { label: 'Clock changed', cls: 'bg-purple-100 text-purple-700' },
}

type Row = OtDay & { key: string; status: OvertimeStatus; approved: number | null; note: string | null; closed: string | null; warnings: string[] }

export function OvertimeApprovals({ companyId, timeZone }: { companyId: string; timeZone: string }) {
  const [month, setMonth] = useState(thisMonth())
  const [data, setData] = useState<OtMonth | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [filter, setFilter] = useState<'open' | 'all' | OvertimeStatus>('open')
  const [search, setSearch] = useState('')
  const [picked, setPicked] = useState<Set<string>>(new Set())
  const [part, setPart] = useState<{ key: string; hours: string; note: string } | null>(null)
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)
  // A busy month can have well over a thousand days: show them in pages so phones stay quick.
  const [limit, setLimit] = useState(PAGE)

  const load = useCallback(async () => {
    setLoading(true); setError(null)
    try { setData(await loadOvertimeMonth(createClient(), companyId, month)) } catch (e) { setError(e instanceof Error ? e.message : 'Could not load overtime.') }
    setLoading(false)
  }, [companyId, month])
  useEffect(() => { setPicked(new Set()); void load() }, [load]) // eslint-disable-line react-hooks/set-state-in-effect

  const rows: Row[] = useMemo(() => {
    if (!data) return []
    const dec = new Map(data.decisions.map(d => [`${d.employee_id}|${String(d.day).slice(0, 10)}`, d]))
    const warn = bceaOvertimeWarnings(data.days.map(d => ({ employee_id: d.person.id, day: d.day, hours: d.hours })))
    return data.days.map(d => {
      const key = `${d.person.id}|${d.day}`, x = dec.get(key)
      const slip = data.slipStatus.get(d.person.id)
      const closed = data.locked ? 'Month locked' : slip === 'approved' || slip === 'paid' ? 'Payslip approved' : null
      return { ...d, key, status: overtimeStatus(d.hours, x), approved: x ? Number(x.approved_hours) : null, note: x?.note ?? null, closed, warnings: warn.get(key) ?? [] }
    })
  }, [data])
  const shown = rows.filter(r => (filter === 'all' || (filter === 'open' ? (r.status === 'waiting' || r.status === 'changed') : r.status === filter))
    && matchesPerson(r.person, search))
  const counts = useMemo(() => {
    const c: Record<string, number> = { open: 0, all: rows.length }
    for (const r of rows) { c[r.status] = (c[r.status] ?? 0) + 1; if (r.status === 'waiting' || r.status === 'changed') c.open++ }
    return c
  }, [rows])
  const totals = { clocked: rows.reduce((t, r) => t + r.hours, 0), approved: rows.reduce((t, r) => t + (r.approved !== null ? Math.min(r.approved, r.hours) : 0), 0) }

  async function decide(list: { row: Row; hours: number; note?: string }[]) {
    if (!list.length) return
    setBusy(true); setMsg(null)
    const sb = createClient()
    const { error: e } = await sb.rpc('hr_decide_overtime' as never, {
      p_company_id: companyId,
      p_items: list.map(x => ({ employee_id: x.row.person.id, day: x.row.day, clocked_hours: x.row.hours, approved_hours: Math.round(x.hours * 100) / 100, note: x.note ?? null })),
    } as never)
    if (e) { setBusy(false); setMsg({ ok: false, text: e.message.includes('NOT_ALLOWED') ? 'Only HR can approve overtime.' : e.message }); return }
    // The payslips follow (pending ones only; approved payslips are never changed).
    if (data?.needed) for (const pid of new Set(list.map(x => x.row.person.id))) await syncPayslipForDay(sb, companyId, pid, list.find(x => x.row.person.id === pid)!.row.day)
    setBusy(false); setPicked(new Set()); setPart(null)
    setMsg({ ok: true, text: `${list.length} day${list.length === 1 ? '' : 's'} saved${data?.needed ? '; payslips updated' : ''}.` })
    await load()
  }
  async function undo(r: Row) {
    setBusy(true); setMsg(null)
    const sb = createClient()
    const { error: e } = await sb.rpc('hr_clear_overtime_decision' as never, { p_company_id: companyId, p_employee_id: r.person.id, p_day: r.day } as never)
    if (!e && data?.needed) await syncPayslipForDay(sb, companyId, r.person.id, r.day)
    setBusy(false)
    if (e) { setMsg({ ok: false, text: e.message }); return }
    setMsg({ ok: true, text: 'Back to waiting.' })
    await load()
  }

  const visible = shown.slice(0, limit)
  // "Choose all" chooses only the rows on screen, never ones the user cannot see.
  const pickable = visible.filter(r => !r.closed)
  const th = 'px-2 py-1.5 text-[11px] font-semibold text-text-secondary text-left', td = 'px-2 py-1.5 text-[12px] align-top'
  const btn = 'h-7 px-2 rounded-sm border text-[12px] font-medium disabled:opacity-50'

  return (
    <div className="bg-surface border border-divider rounded-lg overflow-hidden">
      <div className="flex flex-wrap items-center gap-2 px-3 py-2 border-b border-divider">
        <button type="button" aria-label="Previous month" onClick={() => { setMonth(m => shift(m, -1)); setLimit(PAGE) }} className="h-8 w-8 rounded-sm border border-border"><span className="material-icons text-[18px] align-middle">chevron_left</span></button>
        <span className="text-[13px] font-semibold min-w-[120px] text-center">{monthLabel(month)}</span>
        <button type="button" aria-label="Next month" onClick={() => { setMonth(m => shift(m, 1)); setLimit(PAGE) }} className="h-8 w-8 rounded-sm border border-border"><span className="material-icons text-[18px] align-middle">chevron_right</span></button>
        {(['open', 'approved', 'part', 'declined', 'all'] as const).map(f => (
          <button key={f} type="button" onClick={() => { setFilter(f); setLimit(PAGE) }} className={`h-7 px-2.5 rounded-full border text-[12px] font-medium ${filter === f ? 'bg-blue-50 border-blue-300 text-blue-700' : 'border-divider text-text-secondary'}`}>
            {f === 'open' ? 'To decide' : f === 'all' ? 'All' : STATUS[f].label} ({counts[f] ?? 0})
          </button>
        ))}
        <input type="search" aria-label="Search" placeholder="Search person…" value={search} onChange={e => { setSearch(e.target.value); setLimit(PAGE) }} className="h-8 rounded-sm border border-border bg-surface px-2 text-[12.5px] min-w-[150px]" />
      </div>
      {data && (
        <p className={`px-3 py-2 text-[12px] ${data.needed ? 'text-text-secondary' : 'text-[#92400E]'}`}>
          {data.needed
            ? <>Overtime is paid only when approved. {H(totals.approved)} of {H(totals.clocked)} clocked hours approved this month. A day nobody decides pays no overtime.</>
            : <>Overtime is paid as clocked, without approval. Decisions here are only used once you switch on &quot;Pay overtime only when approved&quot; in <Link href="/dashboard/payroll/settings" className="text-primary hover:underline">Payroll settings</Link>.</>}
        </p>
      )}
      {msg && <p className={`px-3 pb-2 text-[12px] ${msg.ok ? 'text-success' : 'text-error'}`}>{msg.text}</p>}
      {error && <p className="px-3 py-2 text-[12px] text-error">{error}</p>}
      {pickable.length > 0 && (
        <div className="flex flex-wrap items-center gap-2 px-3 pb-2">
          <span className="text-[12px] text-text-secondary">{picked.size} chosen</span>
          <button type="button" disabled={busy || !picked.size} className={`${btn} border-green-300 text-green-700`} onClick={() => void decide(rows.filter(r => picked.has(r.key)).map(r => ({ row: r, hours: r.hours })))}>Approve chosen</button>
          <button type="button" disabled={busy || !picked.size} className={`${btn} border-red-300 text-red-700`} onClick={() => void decide(rows.filter(r => picked.has(r.key)).map(r => ({ row: r, hours: 0 })))}>Decline chosen</button>
        </div>
      )}
      {loading ? <p className="px-3 py-6 text-[13px] text-text-secondary">Loading…</p> : (
        <div className="overflow-x-auto">
          <table className="w-full" style={{ minWidth: 860 }}>
            <thead><tr className="border-b border-divider">
              <th className="w-8 px-2"><input type="checkbox" aria-label="Choose all" checked={pickable.length > 0 && pickable.every(r => picked.has(r.key))} onChange={e => setPicked(e.target.checked ? new Set(pickable.map(r => r.key)) : new Set())} /></th>
              <th className={th}>Day</th><th className={th}>Person</th><th className={th}>In – out</th>
              <th className={`${th} text-right`}>Overtime clocked</th><th className={`${th} text-right`}>Approved</th><th className={th}>Status</th><th className={th}></th>
            </tr></thead>
            <tbody>
              {visible.map(r => (
                <tr key={r.key} className="border-b border-divider last:border-0">
                  <td className="px-2 py-1.5 align-top">{!r.closed && <input type="checkbox" aria-label={`Choose ${r.person.surname} ${r.day}`} checked={picked.has(r.key)} onChange={e => { const n = new Set(picked); if (e.target.checked) n.add(r.key); else n.delete(r.key); setPicked(n) }} />}</td>
                  <td className={td}>{dayLabel(r.day)}</td>
                  <td className={td}><span className="font-medium">{r.person.surname}, {r.person.name}</span><span className="block text-[10.5px] text-text-secondary">{[r.person.employee_number, r.person.department].filter(Boolean).join(' · ')}</span></td>
                  <td className={td}>{time(r.clockIn, timeZone)} – {time(r.clockOut, timeZone)}{r.lateMinutes > 0 && <span className="block text-[10.5px] text-text-secondary">{r.lateMinutes} min late</span>}</td>
                  <td className={`${td} text-right tabular-nums`}>{H(r.hours)}{r.warnings.map(w => <span key={w} className="block text-[10.5px] text-[#92400E]">{w}</span>)}</td>
                  <td className={`${td} text-right tabular-nums`}>{r.approved === null ? '—' : H(r.approved)}{r.note && <span className="block text-[10.5px] text-text-secondary">{r.note}</span>}</td>
                  <td className={td}><span className={`text-[10px] font-bold uppercase px-1.5 py-0.5 rounded ${STATUS[r.status].cls}`}>{STATUS[r.status].label}</span>{r.closed && <span className="block text-[10.5px] text-text-secondary mt-0.5">{r.closed}</span>}</td>
                  <td className={`${td} whitespace-nowrap`}>
                    {!r.closed && (part?.key === r.key ? (
                      <span className="flex flex-wrap items-center gap-1">
                        <input type="number" aria-label="Hours to approve" min="0" max={r.hours} step="0.25" value={part.hours} onChange={e => setPart({ ...part, hours: e.target.value })} className="h-7 w-16 rounded-sm border border-border px-1 text-right text-[12px]" />
                        <input aria-label="Note" placeholder="Note" maxLength={300} value={part.note} onChange={e => setPart({ ...part, note: e.target.value })} className="h-7 w-28 rounded-sm border border-border px-1 text-[12px]" />
                        <button type="button" disabled={busy || !(Number(part.hours) >= 0 && Number(part.hours) <= r.hours)} className={`${btn} border-blue-300 text-blue-700`} onClick={() => void decide([{ row: r, hours: Number(part.hours), note: part.note }])}>Save</button>
                        <button type="button" className="text-[12px] text-text-secondary" onClick={() => setPart(null)}>Cancel</button>
                      </span>
                    ) : (
                      <span className="flex gap-1">
                        {r.status !== 'approved' && <button type="button" disabled={busy} className={`${btn} border-green-300 text-green-700`} onClick={() => void decide([{ row: r, hours: r.hours }])}>Approve</button>}
                        <button type="button" disabled={busy} className={`${btn} border-blue-300 text-blue-700`} onClick={() => setPart({ key: r.key, hours: H(r.approved ?? r.hours), note: r.note ?? '' })}>Part</button>
                        {r.status !== 'declined' && <button type="button" disabled={busy} className={`${btn} border-red-300 text-red-700`} onClick={() => void decide([{ row: r, hours: 0 }])}>Decline</button>}
                        {r.status !== 'waiting' && <button type="button" disabled={busy} className={`${btn} border-border text-text-secondary`} onClick={() => void undo(r)}>Undo</button>}
                      </span>
                    ))}
                  </td>
                </tr>
              ))}
              {shown.length > visible.length && (
                <tr><td colSpan={8} className="px-3 py-2 text-center">
                  <button type="button" onClick={() => setLimit(l => l + PAGE)} className="h-7 px-3 rounded-sm border border-border text-[12px] font-medium">Show {Math.min(PAGE, shown.length - visible.length)} more ({shown.length - visible.length} not shown)</button>
                </td></tr>
              )}
              {shown.length === 0 && <tr><td colSpan={8} className="px-3 py-6 text-center text-[13px] text-text-secondary">{rows.length ? 'Nothing here for this filter.' : `No clocked overtime in ${monthLabel(month)}.`}</td></tr>}
            </tbody>
          </table>
        </div>
      )}
      <p className="px-3 py-2 border-t border-divider text-[11px] text-text-secondary">Overtime is the time clocked after the shift&apos;s overtime start, worked out like the payslip. &quot;Clock changed&quot;: the clock times changed after you decided; the approved hours still apply. BCEA s10: at most 3 hours overtime a day and 10 a week unless a collective agreement allows more.</p>
    </div>
  )
}
