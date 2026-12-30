'use client'

/** Team leave calendar (31 Dec 2026): one row per person, one column per day; approved and waiting leave. */
import Link from 'next/link'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { createClient } from '@/lib/supabase/client'
import { loadPublicHolidays } from '@/lib/leave-policy'
import { loadLeaveSettings, resolveLeaveTypeOptions } from '@/lib/leave-settings'
import { calendarRows, matchesOrg, monthDays, personName, typeShort, type LeavePerson, type LeaveReq } from '@/lib/leave-reports'

const PEOPLE_COLS = 'id, name, surname, employee_number, department, branch, is_active, employment_date, termination_date, worker_type'
const thisMonth = () => new Date().toISOString().slice(0, 7)
const shift = (m: string, d: number) => { const t = new Date(Date.UTC(Number(m.slice(0, 4)), Number(m.slice(5, 7)) - 1 + d, 1)); return t.toISOString().slice(0, 7) }
const monthLabel = (m: string) => new Date(`${m}-01T00:00:00Z`).toLocaleString('en-ZA', { month: 'long', year: 'numeric', timeZone: 'UTC' })

export function LeaveCalendar({ companyId }: { companyId: string }) {
  const [month, setMonth] = useState(thisMonth())
  const [people, setPeople] = useState<LeavePerson[]>([])
  const [reqs, setReqs] = useState<LeaveReq[]>([])
  const [holidays, setHolidays] = useState<Set<string>>(new Set())
  const [colors, setColors] = useState<Map<string, string>>(new Map())
  const [branch, setBranch] = useState('')
  const [department, setDepartment] = useState('')
  const [everyone, setEveryone] = useState(false)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  const load = useCallback(async () => {
    setLoading(true); setError(null)
    const sb = createClient()
    const days = monthDays(month), first = days[0], last = days[days.length - 1]
    const [p, r, h, s] = await Promise.all([
      sb.from('employees').select(PEOPLE_COLS).eq('company_id', companyId).order('surname').limit(5000),
      sb.from('leave_requests').select('id, employee_id, leave_type, start_date, end_date, total_days, status, half_day_start, half_day_end')
        .eq('company_id', companyId).in('status', ['approved', 'pending']).lte('start_date', last).gte('end_date', first).limit(5000),
      loadPublicHolidays(sb),
      loadLeaveSettings(sb, companyId),
    ])
    if (p.error || r.error) { setError((p.error ?? r.error)!.message); setLoading(false); return }
    const all = (p.data ?? []) as unknown as (LeavePerson & { worker_type?: string | null })[]
    setPeople(all.filter(x => !['contractor', 'subcontractor'].includes(String(x.worker_type ?? '').toLowerCase())
      && (!x.employment_date || x.employment_date <= last) && (!x.termination_date ? x.is_active !== false : x.termination_date >= first)))
    setReqs((r.data ?? []) as unknown as LeaveReq[])
    setHolidays(h ?? new Set())
    setColors(new Map(resolveLeaveTypeOptions(s.ok ? s.data : null).map(t => [t.key.toLowerCase(), t.color])))
    setLoading(false)
  }, [companyId, month])
  useEffect(() => { void load() }, [load]) // eslint-disable-line react-hooks/set-state-in-effect

  const branches = useMemo(() => [...new Set(people.map(p => p.branch).filter(Boolean) as string[])].sort(), [people])
  const departments = useMemo(() => [...new Set(people.map(p => p.department).filter(Boolean) as string[])].sort(), [people])
  const shown = useMemo(() => people.filter(p => matchesOrg(p, { branch, department })), [people, branch, department])
  const { days, rows } = useMemo(() => calendarRows(month, shown, reqs, { everyone }), [month, shown, reqs, everyone])
  const today = new Date().toISOString().slice(0, 10)
  const usedTypes = useMemo(() => [...new Set(rows.flatMap(r => r.cells.filter(Boolean).map(c => c!.type)))].sort(), [rows])
  const colorOf = (t: string) => colors.get(t.toLowerCase()) ?? '#64748B'
  const sel = 'h-8 rounded-sm border border-border bg-surface px-2 text-[12.5px]'

  return (
    <div className="bg-surface border border-divider rounded-lg overflow-hidden">
      <div className="flex flex-wrap items-center gap-2 px-3 py-2 border-b border-divider">
        <button type="button" aria-label="Previous month" onClick={() => setMonth(m => shift(m, -1))} className="h-8 w-8 rounded-sm border border-border"><span className="material-icons text-[18px] align-middle">chevron_left</span></button>
        <span className="text-[13px] font-semibold min-w-[120px] text-center">{monthLabel(month)}</span>
        <button type="button" aria-label="Next month" onClick={() => setMonth(m => shift(m, 1))} className="h-8 w-8 rounded-sm border border-border"><span className="material-icons text-[18px] align-middle">chevron_right</span></button>
        {month !== thisMonth() && <button type="button" onClick={() => setMonth(thisMonth())} className="text-[12px] text-primary">This month</button>}
        {branches.length > 0 && <select aria-label="Site" className={sel} value={branch} onChange={e => setBranch(e.target.value)}><option value="">All sites</option>{branches.map(b => <option key={b}>{b}</option>)}</select>}
        {departments.length > 0 && <select aria-label="Department" className={sel} value={department} onChange={e => setDepartment(e.target.value)}><option value="">All departments</option>{departments.map(d => <option key={d}>{d}</option>)}</select>}
        <label className="flex items-center gap-1.5 text-[12px] text-text-secondary"><input type="checkbox" checked={everyone} onChange={e => setEveryone(e.target.checked)} /> Show everyone</label>
      </div>
      {error && <p className="px-3 py-2 text-[12px] text-error">{error}</p>}
      {loading ? <p className="px-3 py-6 text-[13px] text-text-secondary">Loading…</p> : (
        <div className="overflow-x-auto">
          <table className="border-collapse" style={{ minWidth: 180 + days.length * 26 }}>
            <thead>
              <tr className="border-b border-divider">
                <th className="sticky left-0 z-10 bg-surface text-left px-3 py-1.5 text-[11px] font-semibold text-text-secondary min-w-[170px]">Person</th>
                {days.map(d => {
                  const wd = new Date(`${d}T00:00:00Z`).getUTCDay()
                  const off = wd === 0 || wd === 6 || holidays.has(d)
                  return (
                    <th key={d} title={holidays.has(d) ? 'Public holiday' : undefined} className={`w-[26px] px-0 py-1 text-center text-[10px] font-medium ${off ? 'text-text-disabled' : 'text-text-secondary'} ${d === today ? 'text-primary' : ''}`}>
                      <span className="block">{'SMTWTFS'[wd]}</span><span className={`block ${d === today ? 'font-bold' : ''}`}>{Number(d.slice(8))}</span>
                      {holidays.has(d) && <span className="block text-[8px] text-amber-700">PH</span>}
                    </th>
                  )
                })}
                <th className="px-2 text-right text-[11px] font-semibold text-text-secondary">Days</th>
              </tr>
            </thead>
            <tbody>
              {rows.map(r => (
                <tr key={r.person.id} className="border-b border-divider last:border-0">
                  <td className="sticky left-0 z-10 bg-surface px-3 py-1 text-[12px]">
                    <Link href={`/dashboard/employees/${r.person.id}?tab=leave`} className="font-medium text-text-primary hover:underline">{personName(r.person)}</Link>
                    {(r.person.department || r.person.branch) && <span className="block text-[10.5px] text-text-secondary">{[r.person.department, r.person.branch].filter(Boolean).join(' · ')}</span>}
                  </td>
                  {r.cells.map((c, i) => {
                    const d = days[i], wd = new Date(`${d}T00:00:00Z`).getUTCDay(), off = wd === 0 || wd === 6 || holidays.has(d)
                    if (!c) return <td key={d} className={`border-l border-divider ${off ? 'bg-[repeating-linear-gradient(45deg,transparent,transparent_3px,#E5E7EB_3px,#E5E7EB_4px)]' : ''}`} />
                    const col = colorOf(c.type)
                    return (
                      <td key={d} className="border-l border-divider p-[2px]" title={`${c.type}${c.status === 'pending' ? ' (waiting for approval)' : ''}${c.half ? ', half day' : ''}`}>
                        <span className="flex h-6 items-center justify-center rounded-[3px] text-[9.5px] font-bold"
                          style={c.status === 'approved' ? { background: col, color: '#fff', opacity: c.half ? 0.6 : 1 } : { border: `1.5px dashed ${col}`, color: col }}>
                          {typeShort(c.type)}
                        </span>
                      </td>
                    )
                  })}
                  <td className="px-2 text-right text-[12px] tabular-nums">{r.days}</td>
                </tr>
              ))}
              {rows.length === 0 && <tr><td colSpan={days.length + 2} className="px-3 py-6 text-center text-[13px] text-text-secondary">Nobody is on leave in {monthLabel(month)}{branch || department ? ' for this filter' : ''}.</td></tr>}
            </tbody>
          </table>
        </div>
      )}
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 px-3 py-2 border-t border-divider text-[11px] text-text-secondary">
        {usedTypes.map(t => <span key={t} className="flex items-center gap-1"><span className="inline-block w-3 h-3 rounded-[2px]" style={{ background: colorOf(t) }} />{typeShort(t)} {t}</span>)}
        <span className="flex items-center gap-1"><span className="inline-block w-3 h-3 rounded-[2px] border border-dashed border-text-secondary" />Waiting for approval</span>
        <span>Faded: half day · Striped: weekend or public holiday (PH)</span>
      </div>
    </div>
  )
}
