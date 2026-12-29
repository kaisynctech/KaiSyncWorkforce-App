'use client'

/**
 * Payroll › SARS (23 Dec 2026): what to fix before filing, the EMP201 for a month (download as PDF or Excel),
 * a record that it was filed and paid (PRN, date, amount; locks the month), each person's figures and the
 * filing history for the tax year.
 */

import { useCallback, useEffect, useMemo, useState } from 'react'
import Link from 'next/link'
import { createClient } from '@/lib/supabase/client'
import { resolveCurrentMember } from '@/lib/supabase/resolve-company'
import { loadPayrollSettings } from '@/lib/payroll-settings'
import { SarsCodesCard } from '@/components/payroll/SarsCodesCard'
import { BeforeKaisync } from '@/components/payroll/BeforeKaisync'
import { SarsChecks } from '@/components/payroll/SarsChecks'
import { companyLetterhead } from '@/lib/letterhead'
import { buildEmp201Pdf } from '@/lib/sars-pdf'
import {
  emp201DueDate, emp201Totals, sarsReadiness, sarsTaxYear, taxYearMonths,
  type ReadinessIssue, type SarsSlip, type TypedCodes, filingStatus, slipPaye, typedPayeLines } from '@/lib/sars'

type Person = { name: string; surname: string; employee_number: string | null; tax_number: string | null; id_number: string | null; address: string | null; worker_type: string | null }
type Row = SarsSlip & { employee: Person | null }
type Filing = {
  id: string; period_start: string; period_end: string; prn: string; paid_on: string; amount_paid: number
  paye: number; sdl: number; uif: number; eti: number; total_due: number; payslip_count: number; recorded_at: string
}

const n = (v: unknown) => { const x = Number(v ?? 0); return Number.isFinite(x) ? x : 0 }
const R = (v: number) => `R ${v.toLocaleString('en-ZA', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
const N = (v: number) => v.toLocaleString('en-ZA', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
const monthLabel = (iso: string) => new Date(`${iso.slice(0, 7)}-01T00:00:00`).toLocaleDateString('en-ZA', { month: 'long', year: 'numeric' })
const dayLabel = (iso: string) => new Date(`${iso}T00:00:00`).toLocaleDateString('en-ZA', { day: 'numeric', month: 'short', year: 'numeric' })
const monthEnd = (start: string) => { const [y, m] = start.split('-').map(Number); return `${start.slice(0, 8)}${String(new Date(Date.UTC(y, m, 0)).getUTCDate()).padStart(2, '0')}` }
const todayIso = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}` }
const personName = (r: Row) => r.employee ? `${r.employee.name} ${r.employee.surname}`.trim() : 'Unknown'

const ERRORS: Record<string, string> = {
  NOT_ALLOWED: 'Only HR or the owner can record SARS filings.',
  PENDING_PAYSLIPS: 'Some payslips for this month are still pending. Approve or reject them first, so the filed amounts can\u2019t change.',
  NO_PAYSLIPS: 'There are no approved payslips for this month.',
  BAD_PRN: 'Type the payment reference number (PRN) from eFiling.',
  BAD_DATE: 'The date paid can\u2019t be in the future.',
  BAD_AMOUNT: 'Type the amount you paid.',
  REASON_REQUIRED: 'Type why you are removing this record.',
}
const errorText = (m: string) => {
  const key = Object.keys(ERRORS).find(k => m.includes(k))
  if (key) return ERRORS[key]
  if (/payroll_sars_filings|hr_record_sars_filing|schema cache/i.test(m)) return 'The SARS records are not set up yet (database change still to run).'
  return m
}

export function SarsTab() {
  const [companyId, setCompanyId] = useState<string | null>(null)
  const [companyName, setCompanyName] = useState('')
  const [taxYear, setTaxYear] = useState(() => sarsTaxYear(todayIso()).year)
  const [rows, setRows] = useState<Row[]>([])
  const [filings, setFilings] = useState<Filing[]>([])
  const [filingsReady, setFilingsReady] = useState(true)
  const [prefs, setPrefs] = useState({ sdl: false, paye: '', uif: '', sdlRef: '' })
  const [codes, setCodes] = useState<TypedCodes | null>(null)
  const [month, setMonth] = useState<string>('')
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [msg, setMsg] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [form, setForm] = useState<{ prn: string; paidOn: string; amount: string } | null>(null)
  const [removing, setRemoving] = useState<string | null>(null)
  const [openList, setOpenList] = useState<string | null>(null)

  const load = useCallback(async () => {
    setLoading(true); setError(null)
    const supabase = createClient()
    const member = await resolveCurrentMember(supabase)
    if (!member) { setError('Your account is not linked to a company.'); setLoading(false); return }
    const cid = member.companyId
    setCompanyId(cid)
    const ty = { start: `${taxYear - 1}-03-01`, end: `${taxYear}-02-${String(new Date(Date.UTC(taxYear, 2, 0)).getUTCDate()).padStart(2, '0')}` }
    const all: Row[] = []
    for (let from = 0; ; from += 1000) {
      const { data, error: e } = await supabase.from('payment_approvals')
        .select('id, employee_id, status, period_start, period_end, gross_pay, paye_amount, uif_employee, uif_employer, sdl_amount, eti_amount, payslip_lines, employee:employees(name, surname, employee_number, tax_number, id_number, address, worker_type)')
        .eq('company_id', cid).gte('period_start', ty.start).lte('period_start', ty.end)
        .order('period_start').order('id').range(from, from + 999)
      if (e) { setError(e.message); setLoading(false); return }
      all.push(...((data ?? []) as unknown as Row[]))
      if ((data ?? []).length < 1000) break
    }
    const [settings, company, filingRes] = await Promise.all([
      loadPayrollSettings(supabase, cid),
      supabase.from('companies').select('name').eq('id', cid).maybeSingle(),
      supabase.from('payroll_sars_filings' as never).select('*').eq('company_id', cid).gte('period_start', ty.start).lte('period_start', ty.end),
    ])
    if (settings.ok) {
      const s = settings.settings as unknown as Record<string, unknown>
      setPrefs({ sdl: Boolean(s.sdl_registered), paye: String(s.paye_reference ?? ''), uif: String(s.uif_reference ?? ''), sdlRef: String(s.sdl_reference ?? '') })
      setCodes(settings.settings.sars_codes)
    }
    setCompanyName(((company.data as { name?: string } | null)?.name) ?? '')
    if (filingRes.error) { setFilings([]); setFilingsReady(false) } else { setFilings((filingRes.data ?? []) as unknown as Filing[]); setFilingsReady(true) }
    setRows(all)
    const months = [...new Set(all.map(r => r.period_start.slice(0, 7) + '-01'))].sort()
    setMonth(current => current && months.includes(current) ? current : (months[months.length - 1] ?? ''))
    setLoading(false)
  }, [taxYear])

  useEffect(() => { void load() }, [load])

  const live = useMemo(() => rows.filter(r => r.status !== 'rejected'), [rows])
  const byMonth = useMemo(() => {
    const m = new Map<string, Row[]>()
    for (const r of live) { const k = r.period_start.slice(0, 7) + '-01'; m.set(k, [...(m.get(k) ?? []), r]) }
    return m
  }, [live])
  const monthsWithSlips = useMemo(() => [...byMonth.keys()].sort(), [byMonth])
  const filingFor = (m: string) => filings.find(f => f.period_start.slice(0, 7) === m.slice(0, 7)) ?? null

  const slips = byMonth.get(month) ?? []
  const totals = emp201Totals(slips, codes)
  const filing = month ? filingFor(month) : null
  const periodEnd = slips[0]?.period_end ?? (month ? monthEnd(month) : '')
  const due = periodEnd ? emp201DueDate(periodEnd) : ''

  const issues: ReadinessIssue[] = useMemo(() => {
    const avg = monthsWithSlips.length ? monthsWithSlips.reduce((t, m) => t + (byMonth.get(m) ?? []).reduce((s, r) => s + n(r.gross_pay), 0), 0) / monthsWithSlips.length : 0
    const seen = new Map<string, Row>()
    for (const r of live) seen.set(r.employee_id, r)
    // Typed lines that look like PAYE but whose code is not confirmed are not in the EMP201 yet (no guessing).
    const unconfirmed = live.flatMap(r => typedPayeLines(r, codes).filter(l => !l.confirmed).map(l => ({ r, l })))
    const typed: ReadinessIssue[] = unconfirmed.length ? [{
      key: 'typed-paye', level: 'bad',
      title: `${unconfirmed.length} typed payslip line${unconfirmed.length === 1 ? ' looks' : 's look'} like PAYE but ${unconfirmed.length === 1 ? 'is' : 'are'} not in the EMP201`,
      detail: 'If the line is PAYE taken from the employee (e.g. missed last month), confirm its code as 4102 PAYE under "SARS codes on payslips" below. Then it is added to the EMP201 PAYE.',
      people: unconfirmed.map(({ r, l }) => `${personName(r)} · ${monthLabel(r.period_start)} · "${l.label}" ${R(l.amount)}`),
    }] : []
    return [...typed, ...sarsReadiness({
      sdlRegistered: prefs.sdl, payeReference: prefs.paye, uifReference: prefs.uif, sdlReference: prefs.sdlRef,
      averageMonthlyGross: avg,
      people: [...seen.values()].map(r => ({ id: r.employee_id, name: personName(r), tax_number: r.employee?.tax_number, id_number: r.employee?.id_number, address: r.employee?.address, worker_type: r.employee?.worker_type })),
    })]
  }, [live, byMonth, monthsWithSlips, prefs, codes])

  function statusOf(m: string): { text: string; tone: 'ok' | 'warn' | 'bad' | 'blue' } {
    const f = filingFor(m)
    const st = filingStatus({
      dueNow: emp201Totals(byMonth.get(m) ?? [], codes).due,
      filedTotal: f ? Number(f.total_due) : null,
      dueDate: emp201DueDate((byMonth.get(m) ?? [])[0]?.period_end ?? monthEnd(m)),
      today: todayIso(),
    })
    if (st.kind === 'changed') return { text: `Changed since filed: ${st.diff > 0 ? '+' : '\u2212'}${R(Math.abs(st.diff))}`, tone: 'bad' }
    if (st.kind === 'filed') return { text: 'Filed and paid', tone: 'ok' }
    if (st.kind === 'overdue') return { text: `Not recorded \u00b7 was due ${dayLabel(st.dueDate)}`, tone: 'warn' }
    return { text: `Not filed \u00b7 due ${dayLabel(st.dueDate)}`, tone: 'warn' }
  }

  const people = [...slips].sort((a, b) => personName(a).localeCompare(personName(b)))

  async function downloadPdf() {
    if (!companyId) return
    const supabase = createClient()
    const lh = await companyLetterhead(supabase, companyId, companyName)
    const doc = buildEmp201Pdf({
      letterhead: lh, monthLabel: monthLabel(month), dueLabel: dayLabel(due), payeReference: prefs.paye, totals,
      people: people.map(r => ({ name: personName(r), taxNumber: r.employee?.tax_number ?? '', status: r.status, gross: n(r.gross_pay), paye: slipPaye(r, codes), uifEmployee: n(r.uif_employee), uifEmployer: n(r.uif_employer), sdl: n(r.sdl_amount), eti: n(r.eti_amount) })),
      filing: filing ? { prn: filing.prn, paidOn: dayLabel(filing.paid_on), amount: Number(filing.amount_paid) } : null,
    })
    doc.save(`EMP201 ${month.slice(0, 7)} ${companyName}.pdf`.trim())
  }

  async function downloadExcel() {
    const XLSX = await import('xlsx')
    const wb = XLSX.utils.book_new()
    const summary = [
      ['EMP201', monthLabel(month)], ['Company', companyName], ['PAYE reference', prefs.paye], ['Due', dayLabel(due)], [],
      ['What', 'Amount (R)'], ['PAYE', totals.paye], ['SDL', totals.sdl], ['UIF employee', totals.uifEmployee], ['UIF company', totals.uifEmployer],
      ['UIF total', totals.uif], ['Less ETI', totals.eti], ['Pay to SARS', totals.due], [],
      ['Approved or paid payslips', totals.count], ['Still pending (not included)', totals.pending],
      ...(filing ? [[], ['Filed and paid'], ['PRN', filing.prn], ['Date paid', filing.paid_on], ['Amount paid', Number(filing.amount_paid)]] : []),
    ]
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(summary), 'EMP201')
    const per = [['Person', 'Employee number', 'Tax number', 'Status', 'Gross pay', 'PAYE', 'UIF employee', 'UIF company', 'SDL', 'ETI'],
      ...people.map(r => [personName(r), r.employee?.employee_number ?? '', r.employee?.tax_number ?? '', r.status, n(r.gross_pay), slipPaye(r, codes), n(r.uif_employee), n(r.uif_employer), n(r.sdl_amount), n(r.eti_amount)])]
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(per), 'Per person')
    XLSX.writeFile(wb, `EMP201 ${month.slice(0, 7)} ${companyName}.xlsx`.trim())
  }

  async function saveFiling() {
    if (!companyId || !form) return
    setBusy(true); setError(null); setMsg(null)
    const amount = Number(form.amount.replace(/\s/g, '').replace(',', '.'))
    const { error: e } = await createClient().rpc('hr_record_sars_filing' as never, {
      p_company_id: companyId, p_period_start: month, p_period_end: periodEnd, p_prn: form.prn, p_paid_on: form.paidOn, p_amount_paid: Number.isFinite(amount) ? amount : -1,
    } as never)
    setBusy(false)
    if (e) { setError(errorText(e.message)); return }
    setForm(null); setMsg(`${monthLabel(month)} is recorded as filed and paid. The month's payroll is now locked.`)
    await load()
  }

  async function removeFiling(reason: string) {
    if (!companyId) return
    setBusy(true); setError(null); setMsg(null)
    const { error: e } = await createClient().rpc('hr_remove_sars_filing' as never, { p_company_id: companyId, p_period_start: month, p_reason: reason } as never)
    setBusy(false)
    if (e) { setError(errorText(e.message)); return }
    setRemoving(null); setMsg('The filing record was removed. The month stays locked; unlock it on Payslips if you need to change payslips.')
    await load()
  }

  const tone = { ok: 'bg-emerald-50 text-emerald-700', warn: 'bg-amber-50 text-amber-700', bad: 'bg-red-50 text-red-700', blue: 'bg-blue-50 text-blue-700' }
  const th = 'text-left px-2 py-1.5 text-[11.5px] font-semibold text-text-primary bg-primary/10 whitespace-nowrap'
  const td = 'px-2 py-1.5 text-[12.5px] border-b border-divider whitespace-nowrap'
  const months = taxYearMonths(taxYear)
  const firstMonth = monthsWithSlips[0]
  const beforeKaisync = firstMonth ? months.filter(m => m < firstMonth) : []

  if (loading) return <p className="p-4 text-[13px] text-text-secondary">Loading SARS figures…</p>

  return (
    <div className="flex-1 overflow-y-auto p-3 sm:p-4 space-y-3 max-w-5xl">
      {error && <p className="text-[12.5px] text-red-700 border-l-4 border-red-600 pl-2">{error}</p>}
      {msg && <p className="text-[12.5px] text-emerald-700 border-l-4 border-emerald-600 pl-2">{msg}</p>}

      <div className="flex items-center gap-2 text-[12px] text-text-secondary">
        Tax year
        <select value={taxYear} onChange={e => setTaxYear(Number(e.target.value))} className="h-8 px-2 rounded-md border border-border bg-surface text-[12px] text-text-primary">
          {[sarsTaxYear(todayIso()).year, sarsTaxYear(todayIso()).year - 1].map(y => <option key={y} value={y}>{`${y} (Mar ${y - 1} \u2013 Feb ${y})`}</option>)}
        </select>
      </div>

      {issues.length > 0 && (
        <section className="card px-3 py-2.5">
          <p className="section-label mb-1.5">Before you file · {issues.length} {issues.length === 1 ? 'thing' : 'things'} to fix</p>
          {issues.map(i => (
            <div key={i.key} className={`border-l-4 ${i.level === 'bad' ? 'border-red-600' : 'border-amber-500'} pl-2.5 py-1 my-1.5`}>
              <p className={`text-[12.5px] font-semibold ${i.level === 'bad' ? 'text-red-700' : 'text-text-primary'}`}>{i.title}</p>
              <p className="text-[12px] text-text-secondary">
                {i.detail}{' '}
                {(i.key === 'sdl' || i.key === 'refs') && <Link href="/dashboard/payroll/settings" className="text-primary underline">Payroll settings</Link>}
                {i.people && (
                  <button type="button" onClick={() => setOpenList(openList === i.key ? null : i.key)} className="text-primary underline">
                    {openList === i.key ? 'Hide the list' : 'See the list'}
                  </button>
                )}
              </p>
              {openList === i.key && i.people && <p className="text-[11.5px] text-text-secondary mt-1">{i.people.join(', ')}</p>}
            </div>
          ))}
        </section>
      )}

      {monthsWithSlips.length === 0 ? (
        <section className="card px-3 py-3 text-[12.5px] text-text-secondary">No payslips in this tax year yet.</section>
      ) : (
        <>
          <section className="card px-3 py-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
              <p className="section-label">EMP201 · Monthly declaration</p>
              <div className="flex items-center gap-2">
                <select value={month} onChange={e => { setMonth(e.target.value); setForm(null); setRemoving(null) }} className="h-8 px-2 rounded-md border border-border bg-surface text-[12px] text-text-primary">
                  {[...monthsWithSlips].reverse().map(m => <option key={m} value={m}>{monthLabel(m)}</option>)}
                </select>
                {month && <span className={`text-[10.5px] font-semibold px-2 py-0.5 rounded-full ${tone[statusOf(month).tone]}`}>{statusOf(month).text}</span>}
              </div>
            </div>
            <div className="overflow-x-auto">
              <table className="border-collapse min-w-[320px] w-full max-w-[560px]">
                <thead><tr><th className={th}>What</th><th className={`${th} text-right`}>Amount</th>{filing && <th className={`${th} text-right`}>Filed</th>}</tr></thead>
                <tbody>
                  <tr><td className={td}>PAYE</td><td className={`${td} text-right`}>{R(totals.paye)}</td>{filing && <td className={`${td} text-right text-text-secondary`}>{R(Number(filing.paye))}</td>}</tr>
                  <tr><td className={td}>SDL</td><td className={`${td} text-right`}>{R(totals.sdl)}</td>{filing && <td className={`${td} text-right text-text-secondary`}>{R(Number(filing.sdl))}</td>}</tr>
                  <tr><td className={`${td} whitespace-normal`}>UIF (employee {R(totals.uifEmployee)} + company {R(totals.uifEmployer)})</td><td className={`${td} text-right`}>{R(totals.uif)}</td>{filing && <td className={`${td} text-right text-text-secondary`}>{R(Number(filing.uif))}</td>}</tr>
                  <tr><td className={td}>Less ETI</td><td className={`${td} text-right`}>{R(totals.eti)}</td>{filing && <td className={`${td} text-right text-text-secondary`}>{R(Number(filing.eti))}</td>}</tr>
                  <tr><td className={`${td} font-semibold`}>Pay to SARS</td><td className={`${td} text-right font-semibold`}>{R(totals.due)}</td>{filing && <td className={`${td} text-right font-semibold text-text-secondary`}>{R(Number(filing.total_due))}</td>}</tr>
                </tbody>
              </table>
            </div>
            <p className="text-[11.5px] text-text-secondary mt-2">
              From {totals.count} approved or paid payslip{totals.count === 1 ? '' : 's'} for {monthLabel(month)}.
              {totals.pending > 0 && <span className="text-amber-700"> {totals.pending} still pending and not included: approve or reject them first so the amounts don&apos;t change.</span>}
              {filing && <> Filed and paid: PRN <b className="text-text-primary">{filing.prn}</b>, {dayLabel(filing.paid_on)}, {R(Number(filing.amount_paid))}.</>}
            </p>
            <div className="flex flex-wrap gap-2 mt-2">
              <button type="button" onClick={() => void downloadPdf()} className="h-8 px-3 rounded-md border border-border bg-surface text-[12px] text-text-primary">Download PDF</button>
              <button type="button" onClick={() => void downloadExcel()} className="h-8 px-3 rounded-md border border-border bg-surface text-[12px] text-text-primary">Download Excel</button>
              {filingsReady && !form && (
                <button type="button" onClick={() => setForm({ prn: filing?.prn ?? '', paidOn: filing?.paid_on ?? todayIso(), amount: (filing ? Number(filing.amount_paid) : totals.due).toFixed(2) })}
                  className="h-8 px-3 rounded-md bg-primary text-white text-[12px] font-medium">
                  {filing ? 'Change filing record' : 'Mark as filed and paid'}
                </button>
              )}
              {filing && !removing && <button type="button" onClick={() => setRemoving('')} className="h-8 px-2 text-[12px] text-red-700 underline">Remove record</button>}
            </div>
            {!filingsReady && <p className="text-[11.5px] text-text-secondary mt-2">Recording filings needs a database change that hasn&apos;t been run yet.</p>}

            {form && (
              <div className="mt-3 border-t border-divider pt-2.5">
                <p className="section-label mb-1.5">{filing ? 'Change' : 'Mark'} {monthLabel(month)} as filed and paid</p>
                <div className="flex flex-wrap items-end gap-2">
                  <label className="text-[11.5px] text-text-secondary">SARS payment reference (PRN)
                    <input value={form.prn} onChange={e => setForm({ ...form, prn: e.target.value })} placeholder="From eFiling" className="mt-0.5 block h-8 w-52 px-2 rounded-md border border-border bg-surface text-[12px] text-text-primary" />
                  </label>
                  <label className="text-[11.5px] text-text-secondary">Date paid
                    <input type="date" value={form.paidOn} max={todayIso()} onChange={e => setForm({ ...form, paidOn: e.target.value })} className="mt-0.5 block h-8 px-2 rounded-md border border-border bg-surface text-[12px] text-text-primary" />
                  </label>
                  <label className="text-[11.5px] text-text-secondary">Amount paid (R)
                    <input value={form.amount} inputMode="decimal" onChange={e => setForm({ ...form, amount: e.target.value })} className="mt-0.5 block h-8 w-28 px-2 rounded-md border border-border bg-surface text-[12px] text-text-primary text-right" />
                  </label>
                  <button type="button" disabled={busy} onClick={() => void saveFiling()} className="h-8 px-3 rounded-md bg-primary text-white text-[12px] font-medium disabled:opacity-50">{busy ? 'Saving…' : 'Save'}</button>
                  <button type="button" disabled={busy} onClick={() => setForm(null)} className="h-8 px-2 text-[12px] text-text-secondary">Cancel</button>
                </div>
                <p className="text-[11.5px] text-text-secondary mt-1.5">Once saved, {monthLabel(month)}&apos;s payroll is locked. If a payslip changes after that, this month shows &ldquo;Changed since filed&rdquo;.</p>
              </div>
            )}

            {removing !== null && (
              <div className="mt-3 border-t border-divider pt-2.5 flex flex-wrap items-end gap-2">
                <label className="text-[11.5px] text-text-secondary">Why are you removing this record?
                  <input value={removing} onChange={e => setRemoving(e.target.value)} className="mt-0.5 block h-8 w-72 px-2 rounded-md border border-border bg-surface text-[12px] text-text-primary" />
                </label>
                <button type="button" disabled={busy} onClick={() => void removeFiling(removing)} className="h-8 px-3 rounded-md border border-red-300 text-red-700 text-[12px]">Remove</button>
                <button type="button" onClick={() => setRemoving(null)} className="h-8 px-2 text-[12px] text-text-secondary">Cancel</button>
              </div>
            )}
          </section>

          <section className="card px-3 py-2.5">
            <p className="section-label mb-1.5">Per person · {monthLabel(month)}</p>
            <div className="overflow-x-auto">
              <table className="border-collapse w-full" style={{ minWidth: 760 }}>
                <thead><tr>
                  <th className={th}>Person</th><th className={th}>Tax number</th>
                  <th className={`${th} text-right`}>Gross pay</th><th className={`${th} text-right`}>PAYE</th>
                  <th className={`${th} text-right`}>UIF (emp.)</th><th className={`${th} text-right`}>UIF (co.)</th>
                  <th className={`${th} text-right`}>SDL</th><th className={`${th} text-right`}>ETI</th>
                </tr></thead>
                <tbody>
                  {people.map(r => (
                    <tr key={r.id}>
                      <td className={td}>{personName(r)}{r.status === 'pending' && <span className={`ml-1.5 text-[10px] font-semibold px-1.5 py-0.5 rounded-full ${tone.warn}`}>pending</span>}</td>
                      <td className={td}>{r.employee?.tax_number?.trim() ? r.employee.tax_number : <span className={`text-[10px] font-semibold px-1.5 py-0.5 rounded-full ${tone.bad}`}>missing</span>}</td>
                      <td className={`${td} text-right`}>{N(n(r.gross_pay))}</td><td className={`${td} text-right`}>{N(slipPaye(r, codes))}</td>
                      <td className={`${td} text-right`}>{N(n(r.uif_employee))}</td><td className={`${td} text-right`}>{N(n(r.uif_employer))}</td>
                      <td className={`${td} text-right`}>{N(n(r.sdl_amount))}</td><td className={`${td} text-right`}>{N(n(r.eti_amount))}</td>
                    </tr>
                  ))}
                  <tr className="font-semibold">
                    <td className={td}>{totals.count} approved or paid</td><td className={td} />
                    <td className={`${td} text-right`}>{N(totals.gross)}</td><td className={`${td} text-right`}>{N(totals.paye)}</td>
                    <td className={`${td} text-right`}>{N(totals.uifEmployee)}</td><td className={`${td} text-right`}>{N(totals.uifEmployer)}</td>
                    <td className={`${td} text-right`}>{N(totals.sdl)}</td><td className={`${td} text-right`}>{N(totals.eti)}</td>
                  </tr>
                </tbody>
              </table>
            </div>
          </section>

          <section className="card px-3 py-2.5">
            <p className="section-label mb-1.5">Filing history · tax year {taxYear} (Mar {taxYear - 1} – Feb {taxYear})</p>
            <div className="overflow-x-auto">
              <table className="border-collapse w-full" style={{ minWidth: 560 }}>
                <thead><tr><th className={th}>Month</th><th className={`${th} text-right`}>Due to SARS</th><th className={th}>Status</th><th className={th}>PRN</th><th className={th}>Paid on</th></tr></thead>
                <tbody>
                  {[...monthsWithSlips].reverse().map(m => {
                    const f = filingFor(m); const s = statusOf(m)
                    return (
                      <tr key={m} className="cursor-pointer" onClick={() => setMonth(m)}>
                        <td className={`${td} ${m === month ? 'font-semibold' : ''}`}>{monthLabel(m)}</td>
                        <td className={`${td} text-right`}>{R(emp201Totals(byMonth.get(m) ?? [], codes).due)}</td>
                        <td className={td}><span className={`text-[10.5px] font-semibold px-2 py-0.5 rounded-full ${tone[s.tone]}`}>{s.text}</span></td>
                        <td className={td}>{f?.prn ?? '—'}</td><td className={td}>{f ? dayLabel(f.paid_on) : '—'}</td>
                      </tr>
                    )
                  })}
                  {beforeKaisync.length > 0 && (
                    <tr>
                      <td className={td}>{monthLabel(beforeKaisync[0]).split(' ')[0]} – {monthLabel(beforeKaisync[beforeKaisync.length - 1])}</td>
                      <td className={`${td} text-right text-text-secondary`}>Before KaiSync</td>
                      <td className={td}><span className={`text-[10.5px] font-semibold px-2 py-0.5 rounded-full ${tone.blue}`}>From your old payroll</span></td>
                      <td className={td}>—</td><td className={td}>—</td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
            {beforeKaisync.length > 0 && <p className="text-[11.5px] text-text-secondary mt-1.5">Add the months before KaiSync from your old payroll under Before KaiSync below.</p>}
          </section>
        </>
      )}

      {companyId && <SarsCodesCard companyId={companyId} taxYear={taxYear} onSaved={() => void load()} />}
      {companyId && !loading && <BeforeKaisync companyId={companyId} taxYear={taxYear} firstKaisyncMonth={firstMonth ?? null} payeReference={prefs.paye} />}
      {companyId && !loading && <SarsChecks companyId={companyId} taxYear={taxYear} />}

      <section className="card px-3 py-2.5">
        <p className="section-label mb-1">IRP5 / IT3(a) and EMP501</p>
        <p className="text-[12.5px] text-text-primary">Coming before SARS&apos;s annual filing opens on <b>1 April 2027</b>: an IRP5 or IT3(a) for each person, and the EMP501 file for SARS e@syFile.</p>
        <p className="text-[11.5px] text-text-secondary mt-0.5">KaiSync can&apos;t send these to SARS for you: you file them on eFiling / e@syFile with the figures and files from here.</p>
      </section>
    </div>
  )
}
