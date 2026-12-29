'use client'

/**
 * Payroll › SARS › Before KaiSync (29 Dec 2026): bring in a previous payroll's figures for the months before KaiSync
 * so the IRP5 / IT3(a) and EMP501 cover the whole tax year. Any company, any payroll: Excel or CSV in any layout
 * (HR matches the columns), the KaiSync template, the SARS e@syFile file from the old payroll (read automatically), or a
 * PDF: IRP5 / IT3(a) certificates or a payroll register table (suggested figures; HR must confirm them).
 * A second file can be added to the saved import (e.g. SARS interim file for Mar – Aug plus Excel for Sep – Oct).
 * Nothing is saved until HR has checked the review table.
 */
import { useCallback, useEffect, useMemo, useState } from 'react'
import * as XLSX from 'xlsx'
import { createClient } from '@/lib/supabase/client'
import { looksLikeEasyFile, parseEasyFile, type EasyFile } from '@/lib/easyfile-import'
import { looksLikeCertificates, pdfLines, pdfToGrid, readCertificates, readPdf } from '@/lib/pdf-import'
import {
  certificatesPayload, findHeaderRow, mergeWithSaved, guessRole, IMPORT_CODES, matchRow, parseAmount, readRows, taxYearMonthList, totalsPerPerson,
  type ColumnRole, type ImportRow, type KaisyncPerson, type MatchedBy, type OpeningPayload,
} from '@/lib/opening-import'

type ActiveImport = { id: string; kind: string; source: string; file_name: string; row_count: number; created_at: string }
type SavedPerson = { employee_id: string; period_from: string; period_to: string; interim_certificate: string | null; source_name: string; matched_by: string }
type SavedAmount = { employee_id: string; code: string; amount: number }
type Emp201Row = { month: string; paye: string; sdl: string; uif: string; eti: string; paid_amount: string; paid_on: string; prn: string }

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const rpc = (fn: string, args: Record<string, unknown>) => (createClient().rpc as any)(fn, args) as Promise<{ data: unknown; error: { message: string } | null }>

const ERRORS: Record<string, string> = {
  IMPORT_EXISTS: 'There is already an import for this tax year. Choose "Add to the saved import" or "Replace the saved import".',
  BAD_EMPLOYEE: 'A person in the file is not in this company.', BAD_PERIOD: 'The months must be inside the tax year.',
  BAD_CERTIFICATE: 'An interim certificate number is not 30 letters / digits.', BAD_CODE: 'A SARS code is not valid.',
  BAD_AMOUNT: 'An amount is not valid (no negative amounts, at most 2 decimals).', DUPLICATE_PERSON: 'The same person is in the import twice.',
  BAD_MONTH: 'A month is outside the tax year.', DUPLICATE_MONTH: 'The same month is in twice.', BAD_PRN: 'A payment reference (PRN) must be 5 to 40 characters.',
  NOT_ALLOWED: 'Only HR can import payroll figures.', REASON_REQUIRED: 'Give a reason.', NO_PEOPLE: 'Nothing to import.', NO_MONTHS: 'Nothing to import.',
}
const errText = (m: string) => { const k = Object.keys(ERRORS).find(x => m.includes(x)); return k ? ERRORS[k] : m }
const R = (n: number) => n.toLocaleString('en-ZA', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
const monthName = (ym: string) => new Date(`${ym}-01T00:00:00`).toLocaleDateString('en-ZA', { month: 'short', year: 'numeric' })
const CODE_NAME = new Map(IMPORT_CODES)
const ROLE_OPTIONS: [ColumnRole, string][] = [
  ['ignore', 'Not used'], ['id_number', 'ID / passport number'], ['tax_number', 'Income tax number'], ['employee_number', 'Employee number'],
  ['full_name', 'Full name'], ['first_name', 'First name(s)'], ['surname', 'Surname'], ['month', 'Month'], ['interim_certificate', 'Interim certificate number'],
  ['uif_employee', 'UIF, employee part only (doubled for 4141)'],
  ...IMPORT_CODES.map(([c, n]) => [`code:${c}`, `${c} ${n}`] as [ColumnRole, string]),
]
const TEMPLATE_CODES = ['3601', '3605', '3606', '3607', '3701', '3713', '3704', '4001', '4003', '4005', '4006', '4102', '4141', '4142', '4116', '4118']

export function BeforeKaisync({ companyId, taxYear, firstKaisyncMonth, payeReference = '' }: { companyId: string; taxYear: number; firstKaisyncMonth: string | null; payeReference?: string }) {
  const months = useMemo(() => taxYearMonthList(taxYear), [taxYear])
  const beforeMonths = useMemo(() => months.filter(m => !firstKaisyncMonth || m < firstKaisyncMonth.slice(0, 7)), [months, firstKaisyncMonth])
  const [people, setPeople] = useState<KaisyncPerson[]>([])
  const [active, setActive] = useState<ActiveImport[]>([])
  const [saved, setSaved] = useState<{ people: SavedPerson[]; amounts: SavedAmount[] }>({ people: [], amounts: [] })
  const [emp201, setEmp201] = useState<Emp201Row[]>([])
  const [loading, setLoading] = useState(true)
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)
  const [busy, setBusy] = useState(false)
  // File import state
  const [file, setFile] = useState<{ name: string; source: 'excel' | 'csv' | 'easyfile' | 'pdf'; rows: unknown[][]; easy?: EasyFile } | null>(null)
  const [pdfChecked, setPdfChecked] = useState(false)
  const [headerRow, setHeaderRow] = useState(0)
  const [roles, setRoles] = useState<ColumnRole[]>([])
  const [range, setRange] = useState<{ from: string; to: string }>({ from: '', to: '' })
  const [manual, setManual] = useState<Record<number, string>>({})
  const [mode, setMode] = useState<'' | 'add' | 'replace'>('')
  const [removing, setRemoving] = useState<{ id: string; reason: string } | null>(null)

  const load = useCallback(async () => {
    setLoading(true)
    const supabase = createClient()
    const [emp, imp, ppl, amt, e201] = await Promise.all([
      supabase.from('employees').select('id, name, surname, id_number, tax_number, employee_number').eq('company_id', companyId).order('name'),
      supabase.from('payroll_opening_imports' as never).select('id, kind, source, file_name, row_count, created_at').eq('company_id', companyId).eq('tax_year', taxYear).is('removed_at', null),
      supabase.from('payroll_opening_people' as never).select('employee_id, period_from, period_to, interim_certificate, source_name, matched_by, import:payroll_opening_imports!inner(removed_at)').eq('company_id', companyId).eq('tax_year', taxYear).is('import.removed_at', null),
      supabase.from('payroll_opening_amounts' as never).select('employee_id, code, amount, import:payroll_opening_imports!inner(removed_at)').eq('company_id', companyId).eq('tax_year', taxYear).is('import.removed_at', null),
      supabase.from('payroll_opening_emp201' as never).select('month, paye, sdl, uif, eti, paid_amount, paid_on, prn, import:payroll_opening_imports!inner(removed_at)').eq('company_id', companyId).eq('tax_year', taxYear).is('import.removed_at', null),
    ])
    const err = [emp, imp, ppl, amt, e201].find(r => r.error)?.error
    if (err) setMsg({ ok: false, text: err.message })
    setPeople(((emp.data ?? []) as KaisyncPerson[]).sort((a, b) => `${a.name} ${a.surname}`.localeCompare(`${b.name} ${b.surname}`)))
    setActive((imp.data ?? []) as unknown as ActiveImport[])
    setSaved({ people: (ppl.data ?? []) as unknown as SavedPerson[], amounts: ((amt.data ?? []) as unknown as SavedAmount[]).map(a => ({ ...a, amount: Number(a.amount) })) })
    const have = new Map(((e201.data ?? []) as unknown as Record<string, unknown>[]).map(r => [String(r.month).slice(0, 7), r]))
    const str = (v: unknown) => (v === null || v === undefined ? '' : String(v))
    setEmp201(beforeMonths.map(m => { const r = have.get(m); return { month: m, paye: str(r?.paye), sdl: str(r?.sdl), uif: str(r?.uif), eti: str(r?.eti), paid_amount: str(r?.paid_amount), paid_on: str(r?.paid_on), prn: str(r?.prn) } }))
    setRange(cur => (cur.from ? cur : { from: beforeMonths[0] ?? months[0], to: beforeMonths[beforeMonths.length - 1] ?? months[0] }))
    setLoading(false)
  }, [companyId, taxYear, beforeMonths, months])

  useEffect(() => { void load() }, [load]) // eslint-disable-line react-hooks/set-state-in-effect

  const personName = (id: string) => { const p = people.find(x => x.id === id); return p ? `${p.name} ${p.surname}` : id }
  const certImport = active.find(a => a.kind === 'certificates') ?? null
  const empImport = active.find(a => a.kind === 'emp201') ?? null

  function downloadTemplate() {
    const head = ['Employee number', 'ID number', 'Income tax number', 'First name', 'Surname', 'Interim certificate number', ...TEMPLATE_CODES.map(c => `${c} ${CODE_NAME.get(c)}`)]
    const rows = people.map(p => [p.employee_number ?? '', p.id_number ?? '', p.tax_number ?? '', p.name, p.surname, '', ...TEMPLATE_CODES.map(() => '')])
    const ws = XLSX.utils.aoa_to_sheet([head, ...rows])
    ws['!cols'] = head.map((h, i) => ({ wch: i < 6 ? 18 : Math.max(12, h.length + 2) }))
    const wb = XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(wb, ws, 'Before KaiSync')
    XLSX.writeFile(wb, `Before KaiSync ${taxYear} template.xlsx`)
  }

  async function onFile(f: File | null) {
    setMsg(null); setManual({}); setMode(''); setPdfChecked(false)
    if (!f) { setFile(null); return }
    try {
      if (/\.pdf$/i.test(f.name)) {
        const pages = await readPdf(await f.arrayBuffer())
        if (!pages.some(p => p.items.some(i => i.str.trim()))) { setMsg({ ok: false, text: 'This PDF has no text in it (it is probably a scan), so it cannot be read. Ask the old payroll for an Excel, CSV or e@syFile export, or type the figures into the KaiSync template.' }); return }
        const lines = pdfLines(pages)
        if (looksLikeCertificates(lines)) { setFile({ name: f.name, source: 'pdf', rows: [], easy: readCertificates(lines, taxYear) }); return }
        const grid = pdfToGrid(lines)
        const h = findHeaderRow(grid)
        setFile({ name: f.name, source: 'pdf', rows: grid })
        setHeaderRow(h)
        setRoles((grid[h] ?? []).map(c => guessRole(String(c ?? ''))))
        return
      }
      if (/\.(csv|txt)$/i.test(f.name)) {
        const text = await f.text()
        if (looksLikeEasyFile(text)) { setFile({ name: f.name, source: 'easyfile', rows: [], easy: parseEasyFile(text, taxYear) }); return }
      }
      const isCsv = /\.csv$/i.test(f.name)
      const wb = isCsv ? XLSX.read(await f.text(), { type: 'string', raw: true }) : XLSX.read(await f.arrayBuffer(), { type: 'array' })
      const sheet = wb.Sheets[wb.SheetNames[0]]
      const rows = XLSX.utils.sheet_to_json(sheet, { header: 1, blankrows: true, raw: true, defval: '' }) as unknown[][]
      // Blank rows are kept so row numbers match what HR sees in Excel.
      if (!rows.some(r => r.some(c => String(c ?? '').trim()))) { setMsg({ ok: false, text: 'The file is empty.' }); return }
      const h = findHeaderRow(rows)
      setFile({ name: f.name, source: isCsv ? 'csv' : 'excel', rows })
      setHeaderRow(h)
      setRoles((rows[h] ?? []).map(c => guessRole(String(c ?? ''))))
    } catch {
      setMsg({ ok: false, text: 'This file could not be read. Save it as Excel (.xlsx), CSV or PDF and try again.' })
    }
  }

  const parsed: ImportRow[] = useMemo(() => (file ? (file.easy ? file.easy.rows : readRows(file.rows, headerRow, roles)) : []), [file, headerRow, roles])
  const picks = useMemo(() => {
    const m = new Map<number, { person: KaisyncPerson; by: MatchedBy } | null>()
    for (const r of parsed) {
      const chosen = manual[r.rowNumber]
      if (chosen === 'skip') { m.set(r.rowNumber, null); continue }
      if (chosen) { const p = people.find(x => x.id === chosen); m.set(r.rowNumber, p ? { person: p, by: 'manual' } : null); continue }
      m.set(r.rowNumber, matchRow(r, people))
    }
    return m
  }, [parsed, manual, people])
  const totals = useMemo(() => totalsPerPerson(parsed, picks), [parsed, picks])
  const unmatched = parsed.filter(r => !picks.get(r.rowNumber) && manual[r.rowNumber] !== 'skip')
  const usedCodes = useMemo(() => [...new Set(totals.flatMap(t => Object.keys(t.amounts)))].sort(), [totals])
  const problems = totals.flatMap(t => t.problems.map(p => `${t.name}: ${p}`))
  const outside = totals.filter(t => t.months.some(m => !months.includes(m) || (firstKaisyncMonth && m >= firstKaisyncMonth.slice(0, 7))))
  const easy = file?.easy ?? null
  const companyRef = payeReference.replace(/\D/g, '')
  const fileProblems = easy ? [...easy.problems, ...(easy.payeReference && companyRef && easy.payeReference !== companyRef ? [`This file is for PAYE reference ${easy.payeReference}, but this company's PAYE reference is ${companyRef}. Check that it is the right company's file.`] : [])] : []
  const fileNotes = easy ? [...easy.notes, ...(!companyRef ? ['Your PAYE reference is not in Payroll settings yet, so KaiSync could not check that this is your company\'s file.'] : []), ...(companyRef && !easy.payeReference ? ['No PAYE reference found in the file, so KaiSync could not check that this is your company\'s file.'] : []), ...totals.flatMap(t => t.notes.map(n => `${t.name}: ${n}`))] : []
  const newPayload = useMemo(() => certificatesPayload(totals, range), [totals, range])
  const savedPayload: OpeningPayload[] = useMemo(() => saved.people.map(p => ({
    employee_id: p.employee_id, period_from: p.period_from, period_to: p.period_to, interim_certificate: p.interim_certificate, source_name: p.source_name, matched_by: p.matched_by as MatchedBy,
    codes: Object.fromEntries(saved.amounts.filter(a => a.employee_id === p.employee_id).map(a => [a.code, a.amount.toFixed(2)])),
  })), [saved])
  const merged = useMemo(() => mergeWithSaved(savedPayload, newPayload), [savedPayload, newPayload])
  const hasId = easy !== null || roles.some(r => r === 'id_number' || r === 'tax_number' || r === 'employee_number' || r === 'full_name' || r === 'first_name' || r === 'surname')
  const hasCode = easy !== null || roles.some(r => r.startsWith('code:') || r === 'uif_employee')
  const mergeProblems = mode === 'add' ? [...merged.overlaps.map(id => `${personName(id)}: some months are already in the saved import, they would be counted twice.`), ...merged.certificateClash.map(id => `${personName(id)}: a different interim certificate number than the saved one.`)] : []
  const canSave = !!file && hasId && hasCode && totals.length > 0 && unmatched.length === 0 && problems.length === 0 && fileProblems.length === 0 && mergeProblems.length === 0 && outside.length === 0 && range.from <= range.to && (!certImport || mode !== '') && (file?.source !== 'pdf' || pdfChecked)

  async function save() {
    if (!file || !canSave) return
    setBusy(true); setMsg(null)
    const adding = !!certImport && mode === 'add'
    const { error } = await rpc('hr_import_opening_certificates', {
      p_company_id: companyId, p_tax_year: taxYear, p_source: file.source,
      p_file_name: adding ? `${certImport.file_name} + ${file.name}`.slice(0, 200) : file.name,
      p_people: adding ? merged.people : newPayload, p_replace: !!certImport,
    })
    setBusy(false)
    if (error) { setMsg({ ok: false, text: errText(error.message) }); return }
    setMsg({ ok: true, text: adding ? `Added ${totals.length} people from ${file.name} to the saved import (${merged.people.length} people now).` : `Saved: ${totals.length} people from ${file.name}.` })
    setFile(null); setMode(''); setManual({})
    void load()
  }

  async function remove() {
    if (!removing) return
    setBusy(true)
    const { error } = await rpc('hr_remove_opening_import', { p_import_id: removing.id, p_reason: removing.reason })
    setBusy(false)
    if (error) { setMsg({ ok: false, text: errText(error.message) }); return }
    setRemoving(null); setMsg({ ok: true, text: 'Import removed (kept in the audit trail).' })
    void load()
  }

  async function saveEmp201() {
    const rows = emp201.filter(r => [r.paye, r.sdl, r.uif, r.eti, r.paid_amount, r.paid_on, r.prn].some(v => v.trim()))
    if (!rows.length) { setMsg({ ok: false, text: 'Fill in at least one month.' }); return }
    // Same amount reader as the file import: "45 994,44", "45,994.44", "R45994.44".
    const bad: string[] = []
    const num = (v: string, what: string, month: string) => {
      const a = parseAmount(v)
      if (a === null || a < 0) { bad.push(`${monthName(month)} ${what}: "${v}"`); return '0' }
      return a.toFixed(2)
    }
    const months = rows.map(r => ({ month: `${r.month}-01`, paye: num(r.paye, 'PAYE', r.month), sdl: num(r.sdl, 'SDL', r.month), uif: num(r.uif, 'UIF', r.month), eti: num(r.eti, 'ETI', r.month), paid_amount: r.paid_amount.trim() ? num(r.paid_amount, 'Paid', r.month) : '', paid_on: r.paid_on, prn: r.prn.trim() }))
    if (bad.length) { setMsg({ ok: false, text: `Not an amount: ${bad.join(', ')}` }); return }
    setBusy(true); setMsg(null)
    const { error } = await rpc('hr_import_opening_emp201', {
      p_company_id: companyId, p_tax_year: taxYear, p_source: 'template', p_file_name: 'Typed in KaiSync',
      p_months: months,
      p_replace: !!empImport,
    })
    setBusy(false)
    if (error) { setMsg({ ok: false, text: errText(error.message) }); return }
    setMsg({ ok: true, text: `EMP201 figures saved for ${rows.length} month${rows.length === 1 ? '' : 's'}.` })
    void load()
  }

  const th = 'text-left px-2 py-1.5 text-[11.5px] font-semibold text-text-primary bg-primary/10 whitespace-nowrap'
  const td = 'px-2 py-1.5 text-[12.5px] border-b border-divider whitespace-nowrap'
  const inp = 'h-7 rounded-md border border-border bg-surface px-1.5 text-[12px]'
  const savedCodes = [...new Set(saved.amounts.map(a => a.code))].sort()

  if (loading) return <section className="card px-3 py-2.5"><p className="section-label">BEFORE KAISYNC</p><p className="text-[12.5px] text-text-secondary">Loading…</p></section>

  return (
    <section className="card px-3 py-2.5">
      <p className="section-label mb-1">BEFORE KAISYNC · TAX YEAR {taxYear}</p>
      <p className="text-[12px] text-text-secondary mb-2">
        Figures from your previous payroll for {beforeMonths.length ? `${monthName(beforeMonths[0])} – ${monthName(beforeMonths[beforeMonths.length - 1])}` : 'the months before KaiSync'}, so each IRP5 / IT3(a) and the EMP501 cover the whole tax year.
      </p>
      {msg && <p className={`text-[12.5px] mb-2 ${msg.ok ? 'text-[#166534]' : 'text-[#991B1B]'}`}>{msg.text}</p>}

      <p className="text-[12.5px] font-semibold text-text-primary mt-1">1. Pay per person</p>
      {certImport ? (
        <div className="mb-2">
          <p className="text-[12px] text-text-secondary">Imported from <b>{certImport.file_name || 'a file'}</b> on {new Date(certImport.created_at).toLocaleDateString('en-ZA')} · {certImport.row_count} people.</p>
          <div className="overflow-x-auto mt-1">
            <table className="w-full border-collapse">
              <thead><tr><th className={th}>Person</th><th className={th}>Months</th><th className={th}>Interim certificate</th>{savedCodes.map(c => <th key={c} className={`${th} text-right`} title={CODE_NAME.get(c)}>{c}</th>)}</tr></thead>
              <tbody>
                {saved.people.map(p => (
                  <tr key={p.employee_id}>
                    <td className={td}>{personName(p.employee_id)}</td>
                    <td className={td}>{monthName(p.period_from.slice(0, 7))} – {monthName(p.period_to.slice(0, 7))}</td>
                    <td className={`${td} text-[11px]`}>{p.interim_certificate ?? '—'}</td>
                    {savedCodes.map(c => { const a = saved.amounts.find(x => x.employee_id === p.employee_id && x.code === c); return <td key={c} className={`${td} text-right`}>{a ? R(a.amount) : ''}</td> })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {removing?.id === certImport.id ? (
            <div className="flex flex-wrap items-center gap-2 mt-1.5">
              <input className={`${inp} w-64`} placeholder="Why remove it?" value={removing.reason} onChange={e => setRemoving({ ...removing, reason: e.target.value })} />
              <button type="button" disabled={busy || removing.reason.trim().length < 3} onClick={() => void remove()} className="h-7 px-2.5 rounded-md bg-[#B91C1C] text-white text-[12px] disabled:opacity-50">Remove import</button>
              <button type="button" onClick={() => setRemoving(null)} className="text-[12px] text-text-secondary">Cancel</button>
            </div>
          ) : (
            <button type="button" onClick={() => setRemoving({ id: certImport.id, reason: '' })} className="text-[12px] text-[#B91C1C] mt-1">Remove this import</button>
          )}
        </div>
      ) : <p className="text-[12px] text-text-secondary mb-1">Nothing imported yet.</p>}

      <div className="flex flex-wrap items-center gap-2 my-2">
        <button type="button" onClick={downloadTemplate} className="h-8 px-3 rounded-md border border-border text-[12.5px]">Download KaiSync template</button>
        <label className="h-8 px-3 rounded-md bg-primary text-white text-[12.5px] inline-flex items-center cursor-pointer">
          {certImport ? 'Import another file' : 'Import a file'} (Excel, CSV, PDF or SARS e@syFile)
          <input type="file" accept=".xlsx,.xls,.csv,.txt,.pdf" className="hidden" onChange={e => { void onFile(e.target.files?.[0] ?? null); e.target.value = '' }} />
        </label>
        <span className="text-[11.5px] text-text-secondary">Any payroll report (one row per person, or per person per month), or the e@syFile file your old payroll made for the interim EMP501.</span>
      </div>

      {file && (
        <div className="border border-divider rounded-md p-2 mb-2">
          {easy ? (
            <p className="text-[12.5px] mb-1"><b>{file.name}</b> · {[easy.label ?? 'SARS e@syFile file', easy.employer, easy.payeReference ? `PAYE ref ${easy.payeReference}` : '', easy.transactionYear ? `tax year ${easy.transactionYear}` : '', easy.period ? `period to ${monthName(easy.period)}` : '', `${easy.rows.length} certificate${easy.rows.length === 1 ? '' : 's'}`, easy.software ? `made by ${easy.software}` : ''].filter(Boolean).join(' · ')}</p>
          ) : (<>
          <p className="text-[12.5px] mb-1"><b>{file.name}</b> · header on row {headerRow + 1} ·{' '}
            <select aria-label="Header row" className={inp} value={headerRow} onChange={e => { const h = Number(e.target.value); setHeaderRow(h); setRoles((file.rows[h] ?? []).map(c => guessRole(String(c ?? '')))) }}>
              {file.rows.slice(0, 15).map((_, i) => <option key={i} value={i}>Row {i + 1}</option>)}
            </select>
          </p>
          <p className="text-[12px] font-semibold mt-1">Match the columns</p>
          <div className="overflow-x-auto">
            <table className="w-full border-collapse">
              <thead><tr><th className={th}>Column in the file</th><th className={th}>First values</th><th className={th}>Use as</th></tr></thead>
              <tbody>
                {(file.rows[headerRow] ?? []).map((h, j) => (
                  <tr key={j}>
                    <td className={td}>{String(h ?? '') || `(column ${j + 1})`}</td>
                    <td className={`${td} text-text-secondary text-[11.5px]`}>{file.rows.slice(headerRow + 1, headerRow + 4).map(r => String(r[j] ?? '')).filter(Boolean).join(' · ').slice(0, 60)}</td>
                    <td className={td}>
                      <select aria-label={`Use column ${String(h ?? j + 1)} as`} className={`${inp} max-w-[240px]`} value={roles[j] ?? 'ignore'} onChange={e => setRoles(rs => rs.map((r, k) => (k === j ? e.target.value as ColumnRole : r)))}>
                        {ROLE_OPTIONS.map(([v, n]) => <option key={v} value={v}>{n}</option>)}
                      </select>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {!roles.includes('month') && (
            <p className="text-[12.5px] mt-2">Months these figures cover:{' '}
              <select aria-label="From month" className={inp} value={range.from} onChange={e => setRange({ ...range, from: e.target.value })}>{months.map(m => <option key={m} value={m}>{monthName(m)}</option>)}</select>
              {' '}to{' '}
              <select aria-label="To month" className={inp} value={range.to} onChange={e => setRange({ ...range, to: e.target.value })}>{months.map(m => <option key={m} value={m}>{monthName(m)}</option>)}</select>
            </p>
          )}
          </>)}

          <p className="text-[12px] font-semibold mt-2">Check before saving</p>
          {!hasId && <p className="text-[12px] text-[#991B1B]">Choose at least one column that says who the person is (ID, tax or employee number, or name).</p>}
          {!hasCode && <p className="text-[12px] text-[#991B1B]">Choose at least one column with amounts (a SARS code).</p>}
          {unmatched.length > 0 && (
            <div className="mt-1">
              <p className="text-[12px] text-[#92400E]">{unmatched.length} row{unmatched.length === 1 ? '' : 's'} could not be matched to a person. Pick the person, or skip the row.</p>
              <table className="border-collapse mt-1"><tbody>
                {unmatched.map(r => (
                  <tr key={r.rowNumber}>
                    <td className={td}>Row {r.rowNumber}: {r.sourceName || r.employeeNumber || r.idNumber}</td>
                    <td className={td}>
                      <select aria-label={`Person for row ${r.rowNumber}`} className={inp} value={manual[r.rowNumber] ?? ''} onChange={e => setManual(m => ({ ...m, [r.rowNumber]: e.target.value }))}>
                        <option value="">Choose…</option><option value="skip">Skip this row</option>
                        {people.map(p => <option key={p.id} value={p.id}>{p.name} {p.surname}{p.employee_number ? ` (${p.employee_number})` : ''}</option>)}
                      </select>
                    </td>
                  </tr>
                ))}
              </tbody></table>
            </div>
          )}
          {fileProblems.length > 0 && <ul className="text-[12px] text-[#991B1B] list-disc pl-4 mt-1">{fileProblems.map(p => <li key={p}>{p}</li>)}</ul>}
          {mergeProblems.length > 0 && <ul className="text-[12px] text-[#991B1B] list-disc pl-4 mt-1">{mergeProblems.map(p => <li key={p}>{p}</li>)}</ul>}
          {fileNotes.length > 0 && <ul className="text-[12px] text-[#92400E] list-disc pl-4 mt-1">{fileNotes.slice(0, 20).map(p => <li key={p}>{p}</li>)}</ul>}
          {problems.length > 0 && <ul className="text-[12px] text-[#991B1B] list-disc pl-4 mt-1">{problems.slice(0, 20).map(p => <li key={p}>{p}</li>)}</ul>}
          {outside.length > 0 && <p className="text-[12px] text-[#991B1B] mt-1">{outside.map(t => t.name).join(', ')}: months outside the tax year or from KaiSync&apos;s own months. Only months before KaiSync can be imported.</p>}
          {totals.length > 0 && (
            <div className="overflow-x-auto mt-1">
              <table className="w-full border-collapse">
                <thead><tr><th className={th}>Person</th><th className={th}>In the file</th><th className={th}>Matched by</th><th className={th}>Months</th>{usedCodes.map(c => <th key={c} className={`${th} text-right`} title={CODE_NAME.get(c)}>{c}</th>)}</tr></thead>
                <tbody>
                  {totals.map(t => (
                    <tr key={t.employeeId}>
                      <td className={td}>{t.name}</td>
                      <td className={`${td} text-text-secondary`}>{t.sourceNames.join(' / ')}{t.rows.length > 1 ? ` (${t.rows.length} rows added up)` : ''}</td>
                      <td className={`${td} text-text-secondary`}>{({ id_number: 'ID number', tax_number: 'Tax number', employee_number: 'Employee number', name: 'Name', manual: 'You chose' } as Record<string, string>)[t.matchedBy]}</td>
                      <td className={td}>{t.months.length ? `${monthName(t.months[0])} – ${monthName(t.months[t.months.length - 1])}` : `${monthName(range.from)} – ${monthName(range.to)}`}</td>
                      {usedCodes.map(c => <td key={c} className={`${td} text-right`}>{t.amounts[c] ? R(t.amounts[c]) : ''}</td>)}
                    </tr>
                  ))}
                  <tr>
                    <td className={`${td} font-semibold`} colSpan={4}>Total · {totals.length} people</td>
                    {usedCodes.map(c => <td key={c} className={`${td} text-right font-semibold`}>{R(totals.reduce((s, t) => s + (t.amounts[c] ?? 0), 0))}</td>)}
                  </tr>
                </tbody>
              </table>
            </div>
          )}
          {file.source === 'pdf' && totals.length > 0 && (
            <label className="text-[12px] flex items-start gap-1.5 mt-2 text-[#92400E]">
              <input type="checkbox" className="mt-0.5" checked={pdfChecked} onChange={e => setPdfChecked(e.target.checked)} />
              <span>I have checked every person and amount above against the PDF. KaiSync reads PDFs as well as it can, but a PDF can be read wrongly.</span>
            </label>
          )}
          <div className="flex flex-wrap items-center gap-3 mt-2">
            {certImport && (
              <span className="text-[12px] flex flex-wrap items-center gap-3">
                <label className="flex items-center gap-1"><input type="radio" name="import-mode" checked={mode === 'add'} onChange={() => setMode('add')} />Add to the saved import (other months)</label>
                <label className="flex items-center gap-1"><input type="radio" name="import-mode" checked={mode === 'replace'} onChange={() => setMode('replace')} />Replace the saved import</label>
              </span>
            )}
            <button type="button" disabled={busy || !canSave} onClick={() => void save()} className="h-8 px-3 rounded-md bg-primary text-white text-[12.5px] disabled:opacity-50">{busy ? 'Saving…' : mode === 'add' && certImport ? `Add ${totals.length} people` : `Save ${totals.length} people`}</button>
            <button type="button" onClick={() => setFile(null)} className="text-[12px] text-text-secondary">Cancel</button>
          </div>
        </div>
      )}

      <p className="text-[12.5px] font-semibold text-text-primary mt-3">2. Monthly EMP201s before KaiSync</p>
      <p className="text-[12px] text-text-secondary mb-1">As declared and paid on eFiling. Needed for the EMP501.</p>
      {beforeMonths.length === 0 ? <p className="text-[12px] text-text-secondary">No months before KaiSync in this tax year.</p> : (
        <>
          <div className="overflow-x-auto">
            <table className="w-full border-collapse">
              <thead><tr>{['Month', 'PAYE', 'SDL', 'UIF', 'ETI', 'Paid', 'Paid on', 'PRN'].map(h => <th key={h} className={th}>{h}</th>)}</tr></thead>
              <tbody>
                {emp201.map((r, i) => (
                  <tr key={r.month}>
                    <td className={td}>{monthName(r.month)}</td>
                    {(['paye', 'sdl', 'uif', 'eti', 'paid_amount'] as const).map(k => (
                      <td key={k} className={td}><input aria-label={`${k} ${r.month}`} inputMode="decimal" className={`${inp} w-24 text-right`} value={r[k]} onChange={e => setEmp201(rows => rows.map((x, j) => (j === i ? { ...x, [k]: e.target.value } : x)))} /></td>
                    ))}
                    <td className={td}><input aria-label={`paid on ${r.month}`} type="date" className={inp} value={r.paid_on} onChange={e => setEmp201(rows => rows.map((x, j) => (j === i ? { ...x, paid_on: e.target.value } : x)))} /></td>
                    <td className={td}><input aria-label={`prn ${r.month}`} className={`${inp} w-40`} value={r.prn} onChange={e => setEmp201(rows => rows.map((x, j) => (j === i ? { ...x, prn: e.target.value } : x)))} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="flex items-center gap-3 mt-1.5">
            <button type="button" disabled={busy} onClick={() => void saveEmp201()} className="h-8 px-3 rounded-md bg-primary text-white text-[12.5px] disabled:opacity-50">Save EMP201 months</button>
            {empImport && <span className="text-[11.5px] text-text-secondary">Saved {new Date(empImport.created_at).toLocaleDateString('en-ZA')}. Saving again replaces them.</span>}
          </div>
        </>
      )}
    </section>
  )
}
