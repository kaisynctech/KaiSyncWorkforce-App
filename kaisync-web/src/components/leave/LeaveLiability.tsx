'use client'

/** Leave liability (31 Dec 2026): annual leave owed to staff in rands, as final pay would work it out. */
import { useCallback, useEffect, useMemo, useState } from 'react'
import { createClient } from '@/lib/supabase/client'
import { groupTotals, liabilityRows, matchesOrg, type LeaveOwed, type LeavePerson, type LiabilityRow } from '@/lib/leave-reports'

const PEOPLE_COLS = 'id, name, surname, employee_number, department, branch, monthly_salary, hourly_rate, daily_rate, daily_hours, work_days_weekly, pay_by_hour, pay_basis'
const R = (n: number) => `R ${n.toLocaleString('en-ZA', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
const D = (n: number) => n.toLocaleString('en-ZA', { maximumFractionDigits: 2 })

export async function loadLiability(companyId: string, asAt: string): Promise<{ rows: LiabilityRow[]; people: LeavePerson[] }> {
  const sb = createClient()
  const [o, p] = await Promise.all([
    sb.rpc('hr_leave_liability' as never, { p_company_id: companyId, p_as_at: asAt } as never),
    sb.from('employees').select(PEOPLE_COLS).eq('company_id', companyId).limit(5000),
  ])
  if (o.error) throw new Error(o.error.message)
  if (p.error) throw new Error(p.error.message)
  const owed = new Map(((o.data ?? []) as unknown as { employee_id: string; owed: LeaveOwed }[]).map(x => [x.employee_id, x.owed]))
  const people = (p.data ?? []) as unknown as LeavePerson[]
  return { rows: liabilityRows(people, owed), people }
}

export function LeaveLiability({ companyId }: { companyId: string }) {
  const [asAt, setAsAt] = useState(new Date().toISOString().slice(0, 10))
  const [rows, setRows] = useState<LiabilityRow[]>([])
  const [people, setPeople] = useState<LeavePerson[]>([])
  const [branch, setBranch] = useState('')
  const [department, setDepartment] = useState('')
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  const load = useCallback(async () => {
    setLoading(true); setError(null)
    try { const r = await loadLiability(companyId, asAt); setRows(r.rows); setPeople(r.people) }
    catch (e) { setError(e instanceof Error ? e.message : 'Could not work out the liability.') }
    setLoading(false)
  }, [companyId, asAt])
  useEffect(() => { void load() }, [load]) // eslint-disable-line react-hooks/set-state-in-effect

  const byId = useMemo(() => new Map(people.map(p => [p.id, p])), [people])
  const shown = useMemo(() => rows.filter(r => { const p = byId.get(r.employee_id); return p ? matchesOrg(p, { branch, department }) : true }), [rows, byId, branch, department])
  const branches = useMemo(() => [...new Set(rows.map(r => r.branch).filter(Boolean))].sort(), [rows])
  const departments = useMemo(() => [...new Set(rows.map(r => r.department).filter(Boolean))].sort(), [rows])
  const total = shown.reduce((t, r) => t + r.value, 0), days = shown.reduce((t, r) => t + r.days, 0)
  const byDept = useMemo(() => groupTotals(shown, 'department', ['days', 'value']), [shown])
  const noRate = shown.filter(r => r.days > 0 && r.daily <= 0)
  const th = 'px-3 py-1.5 text-[11px] font-semibold text-text-secondary', td = 'px-3 py-1.5 text-[12px]'
  const sel = 'h-8 rounded-sm border border-border bg-surface px-2 text-[12.5px]'

  return (
    <div className="space-y-3">
      <div className="bg-surface border border-divider rounded-lg">
        <div className="flex flex-wrap items-end gap-3 px-3 py-2 border-b border-divider">
          <label className="text-[11px] text-text-secondary">As at<br /><input type="date" aria-label="As at" className={sel} value={asAt} onChange={e => e.target.value && setAsAt(e.target.value)} /></label>
          {branches.length > 0 && <label className="text-[11px] text-text-secondary">Site<br /><select aria-label="Site" className={sel} value={branch} onChange={e => setBranch(e.target.value)}><option value="">All sites</option>{branches.map(b => <option key={b}>{b}</option>)}</select></label>}
          {departments.length > 0 && <label className="text-[11px] text-text-secondary">Department<br /><select aria-label="Department" className={sel} value={department} onChange={e => setDepartment(e.target.value)}><option value="">All departments</option>{departments.map(d => <option key={d}>{d}</option>)}</select></label>}
          <div className="flex-1" />
          <div className="text-right">
            <p className="text-[11px] text-text-secondary">Annual leave owed</p>
            <p className="text-[18px] font-semibold tabular-nums">{loading ? '…' : R(total)}</p>
            <p className="text-[11px] text-text-secondary">{loading ? '' : `${D(days)} days · ${shown.length} people`}</p>
          </div>
        </div>
        <p className="px-3 py-2 text-[11.5px] text-text-secondary">What the company would have to pay for annual leave if everyone left on this day: days earned so far this leave year, plus carried days, minus days taken, at each person&apos;s daily rate (BCEA s35). The same rule as final pay. For your books; not paid to anyone.</p>
        {noRate.length > 0 && <p className="px-3 pb-2 text-[11.5px] text-[#92400E]">No pay rate for {noRate.length} {noRate.length === 1 ? 'person' : 'people'} with leave owed ({noRate.slice(0, 3).map(r => r.name).join(', ')}{noRate.length > 3 ? '…' : ''}): their leave counts as R0.</p>}
      </div>
      {error && <p className="text-[12px] text-error">{error}</p>}
      {!loading && !error && (
        <>
          <div className="bg-surface border border-divider rounded-lg overflow-x-auto">
            <table className="w-full" style={{ minWidth: 420 }}>
              <thead><tr className="border-b border-divider"><th className={`${th} text-left`}>Department</th><th className={`${th} text-right`}>People</th><th className={`${th} text-right`}>Days owed</th><th className={`${th} text-right`}>Value</th></tr></thead>
              <tbody>{byDept.map(g => <tr key={String(g.name)} className="border-b border-divider last:border-0"><td className={td}>{g.name}</td><td className={`${td} text-right`}>{g.people}</td><td className={`${td} text-right tabular-nums`}>{D(Number(g.days))}</td><td className={`${td} text-right tabular-nums`}>{R(Number(g.value))}</td></tr>)}</tbody>
            </table>
          </div>
          <div className="bg-surface border border-divider rounded-lg overflow-x-auto">
            <table className="w-full" style={{ minWidth: 760 }}>
              <thead><tr className="border-b border-divider">
                <th className={`${th} text-left`}>Person</th><th className={`${th} text-right`}>Earned</th><th className={`${th} text-right`}>Carried</th><th className={`${th} text-right`}>Taken</th>
                <th className={`${th} text-right`}>Owed (days)</th><th className={`${th} text-right`}>Daily rate</th><th className={`${th} text-right`}>Value</th>
              </tr></thead>
              <tbody>
                {shown.map(r => (
                  <tr key={r.employee_id} className="border-b border-divider last:border-0">
                    <td className={td}><span className="font-medium">{r.name}</span><span className="block text-[10.5px] text-text-secondary">{[r.code, r.department, r.branch].filter(Boolean).join(' · ')}</span></td>
                    <td className={`${td} text-right tabular-nums`}>{D(r.earned)}</td><td className={`${td} text-right tabular-nums`}>{D(r.carried)}</td><td className={`${td} text-right tabular-nums`}>{D(r.taken)}</td>
                    <td className={`${td} text-right tabular-nums font-medium`}>{D(r.days)}</td>
                    <td className={`${td} text-right tabular-nums`} title={r.basis}>{R(r.daily)}</td>
                    <td className={`${td} text-right tabular-nums font-medium`}>{R(r.value)}</td>
                  </tr>
                ))}
                {shown.length === 0 && <tr><td colSpan={7} className="px-3 py-6 text-center text-[13px] text-text-secondary">Nobody to show.</td></tr>}
              </tbody>
            </table>
          </div>
        </>
      )}
    </div>
  )
}
