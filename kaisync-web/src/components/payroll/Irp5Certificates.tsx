'use client'

/**
 * Payroll › SARS › IRP5 / IT3(a) certificates (29 Dec 2026). Prepares each person's certificate from the year
 * figures (same data as the year-end checks), shows drafts, issues them into the register (numbers are made by the
 * database and never reused), PDFs in black (SARS rule), cancel with a reason, release to employees after SARS
 * accepts the EMP501 (or one leaver early).
 */
import { useState } from 'react'
import { createClient } from '@/lib/supabase/client'
import { loadYearData, type YearData } from '@/lib/sars-year-data'
import { yearChecks } from '@/lib/sars-checks'
import { slipFigures } from '@/lib/irp5-figures'
import { buildCertificate, IT3A_REASONS, type CertDraft } from '@/lib/irp5-certificate'
import { buildCertificatesPdf, type CertificateForPdf } from '@/lib/irp5-pdf'
import { buildEmp501, type Emp501Cert } from '@/lib/emp501'
import { buildEmp501Pdf, downloadEmp501Excel } from '@/lib/emp501-files'
import { companyLetterhead } from '@/lib/letterhead'
import { buildEasyFile, type EasyFileOut, type FileCert, type FileEtiSlip } from '@/lib/easyfile-export'
import { parseSarsDetails } from '@/lib/sars-codes'

type Issued = CertificateForPdf & { id: string; employee_id: string | null; status: 'issued' | 'cancelled'; issued_at: string; released_at: string | null; cancel_reason: string | null }
type Row = { draft: CertDraft; name: string; leftOn: string | null }

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const rpc = (fn: string, args: Record<string, unknown>) => (createClient().rpc as any)(fn, args) as Promise<{ data: unknown; error: { message: string } | null }>
const R = (v: number) => v.toLocaleString('en-ZA', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
const day = (d: string) => new Date(`${d.slice(0, 10)}T00:00:00`).toLocaleDateString('en-ZA', { day: 'numeric', month: 'short', year: 'numeric' })
const todayIso = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}` }
const ERRORS: Record<string, string> = {
  NOT_ALLOWED: 'Only HR or the owner can issue certificates.', NO_PAYE_REFERENCE: 'Add the PAYE reference in Payroll settings first.',
  BAD_PAYE_REFERENCE: 'The PAYE reference in Payroll settings does not pass the SARS check.', ALREADY_ISSUED: 'Someone already has a certificate for this year: cancel it first.',
  IRP5_WITHOUT_PAYE: 'An IRP5 needs PAYE.', IT3A_WITH_PAYE: 'An IT3(a) cannot have PAYE.', BAD_REASON: 'Choose the IT3(a) reason.', BAD_PERIOD: 'A period is outside the tax year.',
  NUMBER_USED: 'That certificate number was used before.', BAD_KEEP_NUMBER: 'The old payroll certificate number does not match.', REASON_REQUIRED: 'Give a reason.',
  ALREADY_CANCELLED: 'Already cancelled.', BAD_DATE: 'Check the date (not in the future).', CANCELLED: 'This certificate is cancelled.',
}
const errText = (m: string) => { const k = Object.keys(ERRORS).find(x => m.includes(x)); return k ? ERRORS[k] : m }

export function Irp5Certificates({ companyId, taxYear }: { companyId: string; taxYear: number }) {
  const [data, setData] = useState<YearData | null>(null)
  const [rows, setRows] = useState<Row[]>([])
  const [issued, setIssued] = useState<Issued[]>([])
  const [accepted, setAccepted] = useState<string | null>(null)
  const [reason, setReason] = useState<Record<string, number>>({})
  const [picked, setPicked] = useState<Set<string>>(new Set())
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)
  const [acting, setActing] = useState<{ id: string; kind: 'cancel' | 'release'; text: string } | null>(null)
  const [acceptDate, setAcceptDate] = useState('')
  const [fileMode, setFileMode] = useState<'TEST' | 'LIVE'>('TEST')
  const [fileOut, setFileOut] = useState<EasyFileOut | null>(null)
  const yearEnd = new Date(Date.UTC(taxYear, 2, 0)).toISOString().slice(0, 10)

  async function load(keepMsg = false) {
    setBusy(true); if (!keepMsg) setMsg(null)
    try {
      const supabase = createClient()
      const d = await loadYearData(supabase, companyId, taxYear)
      const [reg, acc] = await Promise.all([
        supabase.from('payroll_certificates' as never).select('id, employee_id, certificate_number, cert_type, reason_code, tax_year, period_from, period_to, codes, person, employer, status, issued_at, released_at, cancel_reason').eq('company_id', companyId).eq('tax_year', taxYear).order('issued_at'),
        supabase.from('payroll_emp501_acceptance' as never).select('accepted_on').eq('company_id', companyId).eq('tax_year', taxYear).maybeSingle(),
      ])
      if (reg.error) throw new Error(reg.error.message)
      const checks = yearChecks({ taxYear, today: todayIso(), slips: d.slips, people: d.people, codes: d.codes, opening: d.opening, filings: d.filings, refs: d.refs, detailsIssues: d.detailsIssues })
      const byPerson = new Map(d.people.map(p => [p.id, p]))
      const done = d.slips.filter(s => s.status === 'approved' || s.status === 'paid')
      const out: Row[] = []
      for (const r of checks.people) {
        const p = byPerson.get(r.id)
        if (!p) continue
        const slips = done.filter(s => s.employee_id === r.id).map(s => { const f = slipFigures(s, d.codes); return { period_start: s.period_start, period_end: s.period_end, paye: f.codes['4102'] ?? 0, medicalAid: f.codes['4005'] ?? 0 } })
        const op = d.opening.people.find(x => x.employee_id === r.id)
        const draft = buildCertificate({ taxYear, today: todayIso(), payeReference: d.employer.paye_reference, person: p, codes: r.codes, directives: r.directives, from: r.from, to: r.to, slips, interimCertificate: op?.interim_certificate ?? null, tables: d.tables })
        out.push({ draft, name: r.name, leftOn: p.termination_date && p.termination_date <= yearEnd ? p.termination_date : null })
      }
      setData(d); setRows(out); setIssued((reg.data ?? []) as unknown as Issued[]); setAccepted(((acc.data as { accepted_on?: string } | null)?.accepted_on) ?? null); setPicked(new Set())
    } catch (e) {
      setMsg({ ok: false, text: e instanceof Error ? e.message : 'Could not load.' })
    } finally { setBusy(false) }
  }

  const active = new Map(issued.filter(c => c.status === 'issued' && c.employee_id).map(c => [c.employee_id!, c]))
  const today = todayIso()
  const canIssueNow = (r: Row) => today > yearEnd || (r.leftOn !== null && r.leftOn <= today)
  const typeOf = (r: Row) => r.draft.cert_type
  const reasonOf = (r: Row) => reason[r.draft.employee_id] ?? r.draft.reason_code
  const ready = rows.filter(r => !active.has(r.draft.employee_id) && !r.draft.problems.length && canIssueNow(r))

  const pdfOf = (r: Row): CertificateForPdf => ({ certificate_number: null, cert_type: r.draft.cert_type, reason_code: reasonOf(r), tax_year: taxYear, period_from: r.draft.period_from, period_to: r.draft.period_to, codes: r.draft.codes, person: r.draft.person, employer: data!.employer, status: 'draft' })
  const save = (certs: CertificateForPdf[], name: string) => buildCertificatesPdf(certs).save(name)

  function emp501() {
    if (!data) return null
    const certs: Emp501Cert[] = rows.map(r => {
      const c = active.get(r.draft.employee_id)
      const codes = (c?.codes ?? r.draft.codes) as Record<string, number>
      return { name: r.name, number: c?.certificate_number ?? null, type: c?.cert_type ?? r.draft.cert_type, taxable: codes['3699'] ?? 0, nonTaxable: codes['3696'] ?? 0, paye: (codes['4102'] ?? 0) + (codes['4115'] ?? 0), uif: codes['4141'] ?? 0, sdl: codes['4142'] ?? 0, eti: codes['4118'] ?? 0 }
    })
    const first = data.slips.filter(x => x.status !== 'rejected').map(x => x.period_start.slice(0, 7)).sort()[0] ?? null
    return buildEmp501({ taxYear, today: todayIso(), firstKaisyncMonth: first, filings: data.filings, opening: data.opening.emp201, certificates: certs })
  }

  async function emp501Pdf() {
    const e = emp501(); if (!e || !data) return
    const lh = await companyLetterhead(createClient(), companyId, data.employer.trading_name)
    buildEmp501Pdf(e, { letterhead: lh, payeReference: data.employer.paye_reference, sdlReference: data.employer.sdl_reference, uifReference: data.employer.uif_reference }).save(`EMP501 summary ${taxYear}.pdf`)
  }

  function easyFile() {
    if (!data) return
    const certs = issued.filter(c => c.status === 'issued') as unknown as FileCert[]
    const contacts = Object.fromEntries(data.people.map(p => [p.id, { phone: p.phone ?? null, tax_directive_number: p.tax_directive_number ?? null }]))
    const out = buildEasyFile({
      taxYear, today: todayIso(), mode: fileMode, certificates: certs, contacts,
      employer: { ...data.employer, sdlRegistered: data.refs.sdlRegistered, details: parseSarsDetails(data.employer.details) },
      missing: rows.filter(r => !active.has(r.draft.employee_id)).map(r => r.name),
      eti: { slips: data.slips as unknown as FileEtiSlip[], sez: data.refs.etiSez },
    })
    setFileOut(out)
    if (!out.text) return
    const url = URL.createObjectURL(new Blob([out.text], { type: 'text/csv' }))
    const a = document.createElement('a'); a.href = url; a.download = out.fileName; document.body.appendChild(a); a.click(); a.remove()
    setTimeout(() => URL.revokeObjectURL(url), 5000)
  }

  async function issue() {
    const list = ready.filter(r => picked.has(r.draft.employee_id))
    if (!list.length) return
    setBusy(true); setMsg(null)
    const { error } = await rpc('hr_issue_certificates', {
      p_company_id: companyId, p_tax_year: taxYear,
      p_certificates: list.map(r => ({ employee_id: r.draft.employee_id, cert_type: r.draft.cert_type, reason_code: reasonOf(r), period_from: r.draft.period_from, period_to: r.draft.period_to, codes: r.draft.codes, person: r.draft.person, keep_number: r.draft.keep_number })),
    })
    setBusy(false)
    if (error) { setMsg({ ok: false, text: errText(error.message) }); return }
    setMsg({ ok: true, text: `${list.length} certificate${list.length === 1 ? '' : 's'} issued.` })
    await load(true)
  }

  async function act() {
    if (!acting) return
    setBusy(true)
    const { error } = acting.kind === 'cancel'
      ? await rpc('hr_cancel_certificate', { p_certificate_id: acting.id, p_reason: acting.text })
      : await rpc('hr_release_certificate', { p_certificate_id: acting.id, p_reason: acting.text })
    setBusy(false)
    if (error) { setMsg({ ok: false, text: errText(error.message) }); return }
    setMsg({ ok: true, text: acting.kind === 'cancel' ? 'Certificate cancelled. Its number will not be used again.' : 'Certificate released to the employee.' })
    setActing(null); await load(true)
  }

  async function recordAccepted() {
    setBusy(true)
    const { data: n, error } = await rpc('hr_record_emp501_accepted', { p_company_id: companyId, p_tax_year: taxYear, p_accepted_on: acceptDate })
    setBusy(false)
    if (error) { setMsg({ ok: false, text: errText(error.message) }); return }
    setMsg({ ok: true, text: `EMP501 accepted on ${day(acceptDate)}. ${Number(n)} certificate${Number(n) === 1 ? '' : 's'} released to employees.` })
    await load(true)
  }

  const th = 'text-left px-2 py-1.5 text-[11.5px] font-semibold text-text-primary bg-primary/10 whitespace-nowrap'
  const td = 'px-2 py-1.5 text-[12.5px] border-b border-divider align-top'
  const inp = 'h-7 rounded-md border border-border bg-surface px-1.5 text-[12px]'
  const btn = 'h-8 px-3 rounded-md text-[12.5px] disabled:opacity-50'
  const issuedRows = issued.filter(c => c.status === 'issued')

  return (
    <section className="card px-3 py-2.5">
      <p className="section-label mb-1">IRP5 / IT3(A) CERTIFICATES · TAX YEAR {taxYear}</p>
      <p className="text-[12px] text-text-secondary mb-2">Each person&apos;s certificate from the year&apos;s figures. Check the drafts, then issue them. Certificates are for after {day(yearEnd)}, or earlier for people who left. KaiSync can&apos;t send them to SARS: you submit them with the EMP501 on e@syFile or eFiling.</p>
      <div className="flex flex-wrap items-center gap-2 mb-2">
        <button type="button" disabled={busy} onClick={() => void load()} className={`${btn} bg-primary text-white`}>{busy ? 'Working…' : data ? 'Refresh' : 'Prepare certificates'}</button>
        {data && rows.length > 0 && <button type="button" onClick={() => save(rows.map(pdfOf), `IRP5 drafts ${taxYear}.pdf`)} className={`${btn} border border-border`}>All drafts (PDF)</button>}
        {issuedRows.length > 0 && <button type="button" onClick={() => save(issuedRows, `IRP5 certificates ${taxYear}.pdf`)} className={`${btn} border border-border`}>All issued (PDF)</button>}
        {data && <button type="button" onClick={() => void emp501Pdf()} className={`${btn} border border-border`}>EMP501 summary (PDF)</button>}
        {data && <button type="button" onClick={() => { const e = emp501(); if (e) void downloadEmp501Excel(e, `EMP501 summary ${taxYear}.xlsx`) }} className={`${btn} border border-border`}>EMP501 summary (Excel)</button>}
        {data && (
          <span className="inline-flex items-center gap-1">
            <select aria-label="e@syFile file type" className="h-8 rounded-md border border-border bg-surface px-1.5 text-[12px]" value={fileMode} onChange={e => { setFileMode(e.target.value as 'TEST' | 'LIVE'); setFileOut(null) }}>
              <option value="TEST">TEST</option><option value="LIVE">LIVE</option>
            </select>
            <button type="button" disabled={!issuedRows.length} onClick={easyFile} className={`${btn} border border-border`}>e@syFile file</button>
          </span>
        )}
      </div>
      {fileOut && (
        <div className="mb-2 border-l-2 border-l-primary pl-2">
          <p className="text-[12.5px] font-semibold text-text-primary">e@syFile file ({fileMode})</p>
          {fileOut.text
            ? <p className="text-[12.5px] text-[#166534]">Downloaded {fileOut.fileName}: {fileOut.certificates} certificate{fileOut.certificates === 1 ? '' : 's'}. Import it in e@syFile ({fileMode === 'TEST' ? 'test only, nothing goes to SARS' : 'for the EMP501 submission'}).</p>
            : <p className="text-[12.5px] text-[#991B1B]">Not made. Fix these first:</p>}
          {fileOut.problems.length > 0 && (
            <table className="border-collapse mt-1"><tbody>
              {fileOut.problems.map((p, i) => <tr key={`p${i}`}><td className={`${td} font-medium whitespace-nowrap`}>{p.who}</td><td className={`${td} text-[#991B1B]`}>{p.text}</td></tr>)}
            </tbody></table>
          )}
          {fileOut.notes.length > 0 && (
            <table className="border-collapse mt-1"><tbody>
              {fileOut.notes.map((p, i) => <tr key={`n${i}`}><td className={`${td} font-medium whitespace-nowrap`}>{p.who}</td><td className={`${td} text-[#92400E]`}>{p.text}</td></tr>)}
            </tbody></table>
          )}
        </div>
      )}
      {msg && <p className={`text-[12.5px] mb-2 ${msg.ok ? 'text-[#166534]' : 'text-[#991B1B]'}`}>{msg.text}</p>}

      {data && (
        <>
          {!/^\d{10}$/.test(data.employer.paye_reference) && <p className="text-[12.5px] text-[#991B1B] mb-2">Add the company PAYE reference in Payroll settings: every certificate number starts with it.</p>}
          <div className="overflow-x-auto">
            <table className="w-full border-collapse">
              <thead><tr><th className={th}></th><th className={th}>Person</th><th className={th}>Certificate</th><th className={`${th} text-right`}>Taxable income</th><th className={`${th} text-right`}>PAYE</th><th className={th}>Status</th></tr></thead>
              <tbody>
                {rows.map(r => {
                  const c = active.get(r.draft.employee_id)
                  const isReady = ready.includes(r)
                  return (
                    <tr key={r.draft.employee_id}>
                      <td className={td}>{isReady && <input type="checkbox" aria-label={`Issue for ${r.name}`} checked={picked.has(r.draft.employee_id)} onChange={e => setPicked(s => { const n = new Set(s); if (e.target.checked) n.add(r.draft.employee_id); else n.delete(r.draft.employee_id); return n })} />}</td>
                      <td className={td}>{r.name}{r.leftOn && <div className="text-[11px] text-text-secondary">Left {day(r.leftOn)}</div>}</td>
                      <td className={td}>
                        {c ? `${c.cert_type}${c.reason_code ? ` · ${String(c.reason_code).padStart(2, '0')}` : ''}` : typeOf(r) === 'IRP5' ? 'IRP5' : (
                          <select aria-label={`IT3(a) reason for ${r.name}`} className={`${inp} max-w-[230px]`} value={reasonOf(r) ?? 2} onChange={e => setReason(x => ({ ...x, [r.draft.employee_id]: Number(e.target.value) }))}>
                            {IT3A_REASONS.map(([v, n]) => <option key={v} value={v}>IT3(a) · {n}</option>)}
                          </select>
                        )}
                      </td>
                      <td className={`${td} text-right`}>{R(r.draft.codes['3699'] ?? 0)}</td>
                      <td className={`${td} text-right`}>{R((r.draft.codes['4102'] ?? 0) + (r.draft.codes['4115'] ?? 0))}</td>
                      <td className={td}>
                        {c ? (
                          <div>
                            <div className="text-[#166534]">Issued · {c.certificate_number}</div>
                            <div className="text-[11px] text-text-secondary">{c.released_at ? `Released ${day(c.released_at)}` : 'Not released to the employee yet'}</div>
                            <div className="flex flex-wrap gap-3 mt-0.5">
                              <button type="button" className="text-[12px] text-primary underline" onClick={() => save([c], `${c.cert_type} ${c.certificate_number}.pdf`)}>PDF</button>
                              {!c.released_at && <button type="button" className="text-[12px] text-primary underline" onClick={() => setActing({ id: c.id, kind: 'release', text: '' })}>Release now (left)</button>}
                              <button type="button" className="text-[12px] text-[#B91C1C] underline" onClick={() => setActing({ id: c.id, kind: 'cancel', text: '' })}>Cancel</button>
                            </div>
                            {acting?.id === c.id && (
                              <div className="flex flex-wrap items-center gap-2 mt-1">
                                <input className={`${inp} w-56`} placeholder={acting.kind === 'cancel' ? 'Why cancel it?' : 'Why release it now (e.g. resigned)?'} value={acting.text} onChange={e => setActing({ ...acting, text: e.target.value })} />
                                <button type="button" disabled={busy || acting.text.trim().length < 3} onClick={() => void act()} className={`h-7 px-2.5 rounded-md text-white text-[12px] disabled:opacity-50 ${acting.kind === 'cancel' ? 'bg-[#B91C1C]' : 'bg-primary'}`}>{acting.kind === 'cancel' ? 'Cancel certificate' : 'Release'}</button>
                                <button type="button" onClick={() => setActing(null)} className="text-[12px] text-text-secondary">Close</button>
                              </div>
                            )}
                          </div>
                        ) : r.draft.problems.length ? (
                          <div>{r.draft.problems.map(x => <div key={x} className="text-[#991B1B]">{x}</div>)}</div>
                        ) : !canIssueNow(r) ? (
                          <span className="text-text-secondary">Ready · issue after {day(yearEnd)}</span>
                        ) : <span className="text-[#166534]">Ready to issue</span>}
                        {!c && <button type="button" className="text-[12px] text-primary underline mt-0.5 block" onClick={() => save([pdfOf(r)], `IRP5 draft ${r.name}.pdf`)}>Draft PDF</button>}
                        {r.draft.notes.map(x => <div key={x} className="text-[11px] text-[#92400E]">{x}</div>)}
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
          <div className="flex flex-wrap items-center gap-3 mt-2">
            <button type="button" disabled={busy || !ready.length} onClick={() => setPicked(new Set(ready.map(r => r.draft.employee_id)))} className="text-[12px] text-primary underline disabled:opacity-50">Tick all ready ({ready.length})</button>
            <button type="button" disabled={busy || !picked.size} onClick={() => void issue()} className={`${btn} bg-primary text-white`}>Issue {picked.size} certificate{picked.size === 1 ? '' : 's'}</button>
            <span className="text-[11.5px] text-text-secondary">Issuing gives each a SARS certificate number. To change one later: cancel it and issue a new one.</span>
          </div>

          <p className="text-[12.5px] font-semibold text-text-primary mt-4">Release to employees</p>
          {accepted ? <p className="text-[12.5px] text-[#166534]">SARS accepted the EMP501 on {day(accepted)}. Issued certificates are released: employees can see theirs in KaiSync.</p> : (
            <div className="flex flex-wrap items-center gap-2 mt-1">
              <span className="text-[12px] text-text-secondary">When SARS has accepted the EMP501:</span>
              <input type="date" aria-label="EMP501 accepted on" className={inp} value={acceptDate} max={today} onChange={e => setAcceptDate(e.target.value)} />
              <button type="button" disabled={busy || !acceptDate || !issuedRows.length} onClick={() => void recordAccepted()} className={`${btn} bg-primary text-white`}>Record and release</button>
            </div>
          )}
          {issued.some(c => c.status === 'cancelled') && <p className="text-[11.5px] text-text-secondary mt-2">Cancelled: {issued.filter(c => c.status === 'cancelled').map(c => `${c.certificate_number} (${c.cancel_reason})`).join(' · ')}</p>}
        </>
      )}
    </section>
  )
}
