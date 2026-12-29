'use client'

/**
 * Payroll › SARS › Year-end checks (29 Dec 2026): everyone's IRP5 / IT3(a) figures for the tax year
 * (Before KaiSync + KaiSync payslips), the EMP501 reconciliation and a list of what SARS would reject.
 * Read-only: nothing is changed here. Runs when HR asks, so the SARS tab stays quick.
 */
import { Fragment, useState } from 'react'
import { SarsDetailsPersonCard } from '@/components/employees/SarsDetailsPersonCard'
import { createClient } from '@/lib/supabase/client'
import { loadPayrollSettings } from '@/lib/payroll-settings'
import { codeLabel, parseSarsDetails, sarsDetailsIssues } from '@/lib/sars-codes'
import { incomeTotal } from '@/lib/irp5-figures'
import { yearChecks, type CheckFiling, type CheckPerson, type CheckResult, type CheckSlip, type OpeningAmount, type OpeningEmp201, type OpeningPerson } from '@/lib/sars-checks'

const R = (v: number) => v.toLocaleString('en-ZA', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
const monthName = (m: string) => new Date(`${m.slice(0, 7)}-01T00:00:00`).toLocaleDateString('en-ZA', { month: 'short', year: 'numeric' })
const day = (d: string) => new Date(`${d}T00:00:00`).toLocaleDateString('en-ZA', { day: 'numeric', month: 'short', year: 'numeric' })
const todayIso = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}` }
const tone = { bad: 'text-[#991B1B]', warn: 'text-[#92400E]', ok: 'text-[#166534]' } as const

export function SarsChecks({ companyId, taxYear }: { companyId: string; taxYear: number }) {
  const [result, setResult] = useState<CheckResult | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [onlyProblems, setOnlyProblems] = useState(true)
  const [open, setOpen] = useState<Record<string, boolean>>({})
  const [ranAt, setRanAt] = useState<string>('')

  async function run() {
    setBusy(true); setError(null)
    try {
      const supabase = createClient()
      const start = `${taxYear - 1}-03-01`, end = new Date(Date.UTC(taxYear, 2, 0)).toISOString().slice(0, 10)
      const slips: CheckSlip[] = []
      for (let from = 0; ; from += 1000) {
        const { data, error: e } = await supabase.from('payment_approvals')
          .select('id, employee_id, status, period_start, period_end, gross_pay, paye_amount, uif_employee, uif_employer, sdl_amount, eti_amount, earnings_breakdown, deductions_breakdown, payslip_lines, pay_items, sunday_holiday')
          .eq('company_id', companyId).gte('period_start', start).lte('period_start', end).order('period_start').order('id').range(from, from + 999)
        if (e) throw new Error(e.message)
        slips.push(...((data ?? []) as unknown as CheckSlip[]))
        if ((data ?? []).length < 1000) break
      }
      const [emp, ppl, amt, e201, fil, settings, company] = await Promise.all([
        supabase.from('employees').select('id, name, surname, employee_number, id_number, tax_number, date_of_birth, address, bank_account, bank_branch_code, account_type, worker_type, employment_date, termination_date, id_type, passport_country, res_unit, res_complex, res_street_number, res_street, res_suburb, res_city, res_postal_code, res_country').eq('company_id', companyId),
        supabase.from('payroll_opening_people' as never).select('employee_id, period_from, period_to, interim_certificate, import:payroll_opening_imports!inner(removed_at)').eq('company_id', companyId).eq('tax_year', taxYear).is('import.removed_at', null),
        supabase.from('payroll_opening_amounts' as never).select('employee_id, code, amount, import:payroll_opening_imports!inner(removed_at)').eq('company_id', companyId).eq('tax_year', taxYear).is('import.removed_at', null),
        supabase.from('payroll_opening_emp201' as never).select('month, paye, sdl, uif, eti, paid_amount, import:payroll_opening_imports!inner(removed_at)').eq('company_id', companyId).eq('tax_year', taxYear).is('import.removed_at', null),
        supabase.from('payroll_sars_filings' as never).select('period_start, paye, sdl, uif, eti, total_due, amount_paid').eq('company_id', companyId).gte('period_start', start).lte('period_start', end),
        loadPayrollSettings(supabase, companyId),
        supabase.from('companies').select('name').eq('id', companyId).maybeSingle(),
      ])
      const err = [emp, ppl, amt, e201, fil].find(r => r.error)?.error
      if (err) throw new Error(err.message)
      if (!settings.ok) throw new Error(settings.message)
      const s = settings.settings
      const num = (v: unknown) => Number(v ?? 0)
      setResult(yearChecks({
        taxYear, today: todayIso(), slips,
        people: (emp.data ?? []) as CheckPerson[],
        codes: s.sars_codes,
        opening: {
          people: (ppl.data ?? []) as unknown as OpeningPerson[],
          amounts: ((amt.data ?? []) as unknown as OpeningAmount[]).map(a => ({ ...a, amount: num(a.amount) })),
          emp201: ((e201.data ?? []) as unknown as OpeningEmp201[]).map(e => ({ ...e, paye: num(e.paye), sdl: num(e.sdl), uif: num(e.uif), eti: num(e.eti), paid_amount: e.paid_amount === null ? null : num(e.paid_amount) })),
        },
        filings: (fil.data ?? []) as unknown as CheckFiling[],
        refs: { paye: s.paye_reference, uif: s.uif_reference, sdl: s.sdl_reference, sdlRegistered: s.sdl_registered },
        detailsIssues: sarsDetailsIssues(parseSarsDetails(s.sars_details), ((company.data as { name?: string } | null)?.name) ?? ''),
      }))
      setRanAt(new Date().toLocaleTimeString('en-ZA', { hour: '2-digit', minute: '2-digit' }))
    } catch (e) {
      setError(e instanceof Error ? e.message : 'The checks could not run.')
    } finally {
      setBusy(false)
    }
  }

  const th = 'text-left px-2 py-1.5 text-[11.5px] font-semibold text-text-primary bg-primary/10 whitespace-nowrap'
  const td = 'px-2 py-1.5 text-[12.5px] border-b border-divider align-top'
  const people = result ? result.people.filter(p => !onlyProblems || p.problems.length) : []

  return (
    <section className="card px-3 py-2.5">
      <p className="section-label mb-1">YEAR-END CHECKS · IRP5 / IT3(A) AND EMP501 · TAX YEAR {taxYear}</p>
      <p className="text-[12px] text-text-secondary mb-2">Works out every person&apos;s IRP5 figures for the tax year (Before KaiSync plus KaiSync payslips), checks them against the EMP201s and lists what SARS would reject. Nothing is changed.</p>
      <div className="flex flex-wrap items-center gap-3 mb-2">
        <button type="button" disabled={busy} onClick={() => void run()} className="h-8 px-3 rounded-md bg-primary text-white text-[12.5px] disabled:opacity-50">{busy ? 'Checking…' : result ? 'Check again' : 'Check the tax year'}</button>
        {result && <span className={`text-[12.5px] font-semibold ${result.bad ? tone.bad : result.warn ? tone.warn : tone.ok}`}>{result.bad || result.warn ? `${result.bad} to fix · ${result.warn} to check` : 'All clear'}</span>}
        {ranAt && <span className="text-[11.5px] text-text-secondary">Checked at {ranAt}</span>}
      </div>
      {error && <p className={`text-[12.5px] ${tone.bad}`}>{error}</p>}

      {result && (
        <>
          {result.company.length > 0 && (
            <div className="mb-3">
              <p className="text-[12.5px] font-semibold text-text-primary">Company</p>
              <ul className="mt-1">
                {result.company.map((i, k) => (
                  <li key={k} className="text-[12.5px] mb-1.5">
                    <span className={`font-semibold ${tone[i.level]}`}>{i.level === 'bad' ? 'Fix' : 'Check'}: {i.title}</span>
                    {i.detail && <span className="text-text-secondary"> {i.detail}</span>}
                    {i.items && i.items.length > 0 && (
                      <>
                        {' '}<button type="button" className="text-primary underline text-[12px]" onClick={() => setOpen(o => ({ ...o, [k]: !o[k] }))}>{open[k] ? 'Hide' : `See the list (${i.items.length})`}</button>
                        {open[k] && <ul className="list-disc pl-5 text-[12px] text-text-secondary mt-0.5">{i.items.slice(0, 200).map(x => <li key={x}>{x}</li>)}</ul>}
                      </>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          )}

          <p className="text-[12.5px] font-semibold text-text-primary">Months · EMP201s</p>
          <div className="overflow-x-auto mb-3">
            <table className="w-full border-collapse">
              <thead><tr><th className={th}>Month</th><th className={th}>From</th><th className={`${th} text-right`}>PAYE on payslips</th><th className={`${th} text-right`}>PAYE declared</th><th className={`${th} text-right`}>UIF declared</th><th className={`${th} text-right`}>Paid</th><th className={th}>Status</th></tr></thead>
              <tbody>
                {result.months.map(m => (
                  <tr key={m.month}>
                    <td className={td}>{monthName(m.month)}</td>
                    <td className={`${td} text-text-secondary`}>{m.source === 'kaisync' ? `KaiSync · ${m.payslips} payslips` : m.source === 'before' ? 'Before KaiSync' : '—'}</td>
                    <td className={`${td} text-right`}>{m.certificates ? R(m.certificates.paye) : ''}</td>
                    <td className={`${td} text-right`}>{m.declared ? R(m.declared.paye) : ''}</td>
                    <td className={`${td} text-right`}>{m.declared ? R(m.declared.uif) : ''}</td>
                    <td className={`${td} text-right`}>{m.paid !== null ? R(m.paid) : ''}</td>
                    <td className={`${td} ${tone[m.level]}`}>{m.status.replace(/\(was due (\d{4}-\d{2}-\d{2})\)|\(due (\d{4}-\d{2}-\d{2})\)/, (_, a, b) => `(${a ? 'was due' : 'due'} ${day(a ?? b)})`)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <p className="text-[12.5px] font-semibold text-text-primary">Year totals · IRP5s against EMP201s</p>
          <div className="overflow-x-auto mb-1">
            <table className="border-collapse">
              <thead><tr><th className={th}>Code</th><th className={`${th} text-right`}>On the IRP5s</th><th className={`${th} text-right`}>On the EMP201s</th><th className={`${th} text-right`}>Difference</th></tr></thead>
              <tbody>
                {result.recon.map(r => (
                  <tr key={r.code}>
                    <td className={td}>{r.code} {r.label}</td>
                    <td className={`${td} text-right`}>{R(r.certificates)}</td>
                    <td className={`${td} text-right`}>{R(r.declared)}</td>
                    <td className={`${td} text-right ${Math.abs(r.diff) >= 0.01 ? (result.reconComplete ? tone.bad : tone.warn) : ''}`}>{R(r.diff)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {!result.reconComplete && <p className="text-[11.5px] text-text-secondary mb-3">Some months are not declared yet, so a difference is expected until every EMP201 is filed or entered.</p>}

          <div className="flex flex-wrap items-center gap-3 mt-3">
            <p className="text-[12.5px] font-semibold text-text-primary">People · {result.people.length} certificate{result.people.length === 1 ? '' : 's'}</p>
            <label className="text-[12px] flex items-center gap-1"><input type="checkbox" checked={onlyProblems} onChange={e => setOnlyProblems(e.target.checked)} />Only people with something to fix ({result.people.filter(p => p.problems.length).length})</label>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full border-collapse">
              <thead><tr><th className={th}>Person</th><th className={th}>Period</th><th className={`${th} text-right`}>Income</th><th className={`${th} text-right`}>PAYE</th><th className={`${th} text-right`}>UIF</th><th className={th}>To fix</th></tr></thead>
              <tbody>
                {people.slice(0, 500).map(p => (
                  <Fragment key={p.id}>
                  <tr>
                    <td className={td}>
                      <button type="button" className="text-left text-primary underline" onClick={() => setOpen(o => ({ ...o, [`p:${p.id}`]: !o[`p:${p.id}`] }))}>{p.name}</button>
                      {open[`p:${p.id}`] && (
                        <table className="mt-1 border-collapse"><tbody>
                          {Object.entries(p.codes).sort(([a], [b]) => a.localeCompare(b)).map(([c, a]) => <tr key={c}><td className="pr-3 text-[11.5px] text-text-secondary">{codeLabel(c) === c ? c : codeLabel(c)}</td><td className="text-[11.5px] text-right">{R(a)}</td></tr>)}
                        </tbody></table>
                      )}
                    </td>
                    <td className={`${td} whitespace-nowrap`}>{day(p.from)} – {day(p.to)}</td>
                    <td className={`${td} text-right`}>{R(incomeTotal(p.codes))}</td>
                    <td className={`${td} text-right`}>{R(p.codes['4102'] ?? 0)}</td>
                    <td className={`${td} text-right`}>{R(p.codes['4141'] ?? 0)}</td>
                    <td className={td}>
                      {p.problems.length ? p.problems.map(x => <div key={x.text} className={tone[x.level]}>{x.text}</div>) : <span className={tone.ok}>Ready</span>}
                      {p.problems.some(x => x.fixable) && (
                        <button type="button" className="text-[12px] text-primary underline mt-0.5" onClick={() => setOpen(o => ({ ...o, [`fix:${p.id}`]: !o[`fix:${p.id}`] }))}>{open[`fix:${p.id}`] ? 'Close' : 'Fix SARS details'}</button>
                      )}
                    </td>
                  </tr>
                  {open[`fix:${p.id}`] && (
                    <tr><td colSpan={6} className="px-2 py-2 border-b border-divider border-l-2 border-l-primary">
                      <SarsDetailsPersonCard employeeId={p.id} onSaved={() => void run()} />
                    </td></tr>
                  )}
                  </Fragment>
                ))}
              </tbody>
            </table>
            {people.length > 500 && <p className="text-[11.5px] text-text-secondary mt-1">Showing the first 500 of {people.length}.</p>}
          </div>
        </>
      )}
    </section>
  )
}
