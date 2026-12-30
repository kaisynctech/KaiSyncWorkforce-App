'use client'

/**
 * Payroll › UIF (31 Dec 2026): the monthly UI-19 declaration from the payslips. HR checks it, downloads the PDF and
 * submits it on uFiling (or to the UIF), by the 7th of the next month.
 */
import { useCallback, useEffect, useState } from 'react'
import { createClient } from '@/lib/supabase/client'
import { resolveCurrentMember } from '@/lib/supabase/resolve-company'
import { PayrollTabs } from '@/components/payroll/PayrollTabs'
import { loadUi19, ui19EmployerIssues } from '@/lib/ui19-data'
import { UI19_NON_CONTRIBUTOR, UI19_TERMINATION_CODES, buildUi19Pdf, monthName, ui19Rows, type Ui19Employer, type Ui19Row } from '@/lib/ui19'

const pad = (n: number) => String(n).padStart(2, '0')
const R = (v: number) => `R${v.toLocaleString('en-ZA', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
const day = (d: string | null) => d ? new Date(`${d}T00:00:00`).toLocaleDateString('en-ZA', { day: 'numeric', month: 'short', year: 'numeric' }) : '—'

export default function PayrollUifPage() {
  const now = new Date()
  const prev = new Date(now.getFullYear(), now.getMonth() - 1, 1)
  const [month, setMonth] = useState(`${prev.getFullYear()}-${pad(prev.getMonth() + 1)}`)
  const [rows, setRows] = useState<Ui19Row[] | null>(null)
  const [employer, setEmployer] = useState<Ui19Employer | null>(null)
  const [error, setError] = useState<string | null>(null)

  const load = useCallback(async (m: string) => {
    setRows(null); setError(null)
    try {
      const supabase = createClient()
      const member = await resolveCurrentMember(supabase)
      if (!member) { setError('You are not linked to a company.'); return }
      const d = await loadUi19(supabase, member.companyId, m)
      setEmployer(d.employer); setRows(ui19Rows(d.people, d.slips, m))
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not load.') }
  }, [])
  useEffect(() => { void load(month) }, [load, month]) // eslint-disable-line react-hooks/set-state-in-effect

  const th = 'text-left px-2 py-1.5 text-[11.5px] font-semibold text-text-primary bg-primary/10 whitespace-nowrap'
  const td = 'px-2 py-1.5 text-[12.5px] border-b border-divider align-top'
  const empIssues = employer ? ui19EmployerIssues(employer) : []
  const rowIssues = (rows ?? []).filter(r => r.issues.length || (!r.contributor && !r.nonContributorReason))

  function setReason(id: string, v: number | null) { setRows(rs => rs ? rs.map(r => r.employeeId === id ? { ...r, nonContributorReason: v, issues: r.issues.filter(i => !i.startsWith('UIF exempt')) } : r) : rs) }

  return (
    <div className="h-full flex flex-col">
      <div className="px-4 pt-3 pb-3 border-b border-divider shrink-0 bg-surface">
        <h1 className="text-[18px] font-semibold text-text-primary">Payroll</h1>
        <PayrollTabs active="uif" />
      </div>
      <div className="flex-1 min-h-0 overflow-auto p-4 space-y-3">
        <div>
          <p className="text-[14px] font-semibold text-text-primary">UI-19: declaration to the UIF</p>
          <p className="text-[12px] text-text-secondary">Every month, by the 7th, the UIF needs each employee&apos;s pay and hours for the month before, and the last day and reason for anyone who left. This is made from the payslips: check it, download it, and submit it on uFiling (or sign the paper form). For someone leaving, their own UI-19 is on their profile (Employment).</p>
        </div>
        <label className="text-[12px] text-text-secondary">Month<br />
          <input type="month" aria-label="Month" value={month} onChange={e => e.target.value && setMonth(e.target.value)} className="h-8 rounded-md border border-border bg-surface px-2 text-[12.5px]" />
        </label>
        {error && <p className="text-[12.5px] text-[#991B1B]">{error}</p>}
        {!rows && !error && <p className="text-[12.5px] text-text-secondary">Loading…</p>}
        {empIssues.map(t => <p key={t} className="text-[12.5px] text-[#92400E]">{t}</p>)}
        {rows && (
          <>
            {rowIssues.length > 0 && <p className="text-[12.5px] text-[#92400E]">{rowIssues.length} {rowIssues.length === 1 ? 'person needs' : 'people need'} a look (see the last column).</p>}
            <div className="overflow-x-auto">
              <table className="border-collapse">
                <thead><tr>
                  <th className={th}>Person</th><th className={th}>ID number</th><th className={`${th} text-right`}>Gross pay</th><th className={`${th} text-right`}>Hours</th>
                  <th className={th}>Start</th><th className={th}>Last day</th><th className={th}>Reason</th><th className={th}>Contributor</th><th className={th}>Check</th>
                </tr></thead>
                <tbody>
                  {rows.map(r => (
                    <tr key={r.employeeId}>
                      <td className={td}>{r.surname}, {r.initials}</td>
                      <td className={td}>{r.idNumber || '—'}</td>
                      <td className={`${td} text-right whitespace-nowrap`}>{R(r.gross)}</td>
                      <td className={`${td} text-right`}>{r.hours}</td>
                      <td className={`${td} whitespace-nowrap`}>{day(r.started)}</td>
                      <td className={`${td} whitespace-nowrap`}>{day(r.ended)}</td>
                      <td className={td}>{r.reason ? `${r.reason} ${UI19_TERMINATION_CODES.find(([c]) => c === r.reason)?.[1] ?? ''}` : '—'}</td>
                      <td className={td}>
                        {r.contributor ? 'Yes' : (
                          <select aria-label={`Non-contributor reason for ${r.surname}`} className="h-7 rounded-md border border-border bg-surface px-1 text-[12px]" value={r.nonContributorReason ?? ''} onChange={e => setReason(r.employeeId, e.target.value ? Number(e.target.value) : null)}>
                            <option value="">No: choose why</option>
                            {UI19_NON_CONTRIBUTOR.map(([c, t]) => <option key={c} value={c}>No · {c} {t}</option>)}
                          </select>
                        )}
                      </td>
                      <td className={`${td} text-[12px] text-[#92400E]`}>{r.issues.join('; ')}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <button type="button" disabled={!employer || !rows.length} onClick={() => employer && buildUi19Pdf(employer, rows, month).save(`UI-19 ${monthName(month)}.pdf`)} className="h-8 px-3 rounded-md bg-primary text-white text-[12.5px] disabled:opacity-50">Download UI-19 for {monthName(month)} (PDF)</button>
          </>
        )}
      </div>
    </div>
  )
}
