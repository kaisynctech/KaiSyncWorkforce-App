/**
 * Year-end checks for IRP5 / IT3(a) and the EMP501 (29 Dec 2026). Pure: the screen loads the data and shows
 * the result. Figures: Before KaiSync import + KaiSync payslips (lib/irp5-figures). Rules: SARS BRS v25.3.0.
 */
import { addCodes, incomeTotal, slipFigures, type Directive, type Irp5Slip } from '@/lib/irp5-figures'
import { validSaId } from '@/lib/pdf-import'
import { emp201DueDate, emp201Totals, type SarsSlip, type TypedCodes } from '@/lib/sars'
import { DEFAULT_SARS_CODES, type SarsCodeSettings } from '@/lib/sars-codes'
import { effectiveIdType, sarsPersonIssues, type SarsPersonFields } from '@/lib/sars-person'

export type Level = 'bad' | 'warn'
export type Issue = { level: Level; title: string; detail?: string; items?: string[] }

export type CheckPerson = SarsPersonFields & {
  id: string; name: string; surname: string; employee_number?: string | null; id_number?: string | null; tax_number?: string | null
  date_of_birth?: string | null; address?: string | null; bank_account?: string | null; bank_branch_code?: string | null; account_type?: string | null
  worker_type?: string | null; employment_date?: string | null; termination_date?: string | null
}
export type CheckSlip = Irp5Slip & SarsSlip
export type OpeningPerson = { employee_id: string; period_from: string; period_to: string; interim_certificate: string | null }
export type OpeningAmount = { employee_id: string; code: string; amount: number }
export type OpeningEmp201 = { month: string; paye: number; sdl: number; uif: number; eti: number; paid_amount: number | null; paid_on?: string | null; prn?: string | null }
export type CheckFiling = { period_start: string; paye: number; sdl: number; uif: number; eti: number; total_due: number; amount_paid: number; paid_on?: string | null; prn?: string | null }

export type Money = { paye: number; uif: number; sdl: number; eti: number }
export type MonthRow = { month: string; source: 'kaisync' | 'before' | 'none'; payslips: number; declared: Money | null; certificates: Money | null; paid: number | null; status: string; level: Level | 'ok' }
export type PersonResult = { id: string; name: string; from: string; to: string; codes: Record<string, number>; directives: Directive[]; problems: { level: Level; text: string; fixable?: boolean }[] }
export type ReconRow = { code: string; label: string; certificates: number; declared: number; diff: number }

export type CheckResult = { company: Issue[]; months: MonthRow[]; recon: ReconRow[]; reconComplete: boolean; people: PersonResult[]; bad: number; warn: number }

const r2 = (v: number) => Math.round(v * 100) / 100
const money0 = (): Money => ({ paye: 0, uif: 0, sdl: 0, eti: 0 })
const fullName = (p: { name: string; surname: string }) => `${p.name} ${p.surname}`.trim()
const blank = (v: unknown) => !v || !String(v).trim()
const monthName = (m: string) => new Date(`${m.slice(0, 7)}-01T00:00:00`).toLocaleDateString('en-ZA', { month: 'long', year: 'numeric' })

/** SARS income tax reference: 10 digits, starts 0, 1, 2, 3 or 9, Luhn check digit. */
export function validTaxNumber(s: string): boolean {
  if (!/^[01239]\d{9}$/.test(s)) return false
  let sum = 0
  for (let i = 0; i < 10; i++) { let d = Number(s[9 - i]); if (i % 2 === 1) { d *= 2; if (d > 9) d -= 9 } sum += d }
  return sum % 10 === 0
}

/** SARS PAYE / SDL / UIF reference (BRS Appendix B 8.2): 10 characters, check digit with the first character read as 4. */
export function validSarsReference(ref: string): boolean {
  const s = String(ref ?? '').replace(/\s/g, '').toUpperCase()
  if (!/^[0-9LU]\d{9}$/.test(s)) return false
  return /^[01239]/.test(s) ? luhn(s) : luhn(`4${s.slice(1)}`)
}
function luhn(s: string): boolean {
  let sum = 0
  for (let i = 0; i < 10; i++) { let d = Number(s[9 - i]); if (i % 2 === 1) { d *= 2; if (d > 9) d -= 9 } sum += d }
  return sum % 10 === 0
}

/** Date of birth from an SA ID (YYMMDD…). */
export function birthFromId(id: string, today: string): string | null {
  if (!validSaId(id)) return null
  const yy = Number(id.slice(0, 2)), mm = id.slice(2, 4), dd = id.slice(4, 6)
  const century = yy > Number(today.slice(2, 4)) ? 1900 : 2000
  const d = `${century + yy}-${mm}-${dd}`
  return Number.isNaN(Date.parse(d)) ? null : d
}

export function bankTypeCode(t: string | null | undefined): string | null {
  const s = String(t ?? '').toLowerCase()
  if (/cheque|current/.test(s)) return '1'
  if (/saving/.test(s)) return '2'
  if (/transmission/.test(s)) return '3'
  return null
}

export function yearChecks(o: {
  taxYear: number
  today: string
  people: CheckPerson[]
  slips: CheckSlip[]
  codes: SarsCodeSettings | null
  opening: { people: OpeningPerson[]; amounts: OpeningAmount[]; emp201: OpeningEmp201[] }
  filings: CheckFiling[]
  refs: { paye: string; uif: string; sdl: string; sdlRegistered: boolean }
  detailsIssues: string[]
}): CheckResult {
  const codes = o.codes ?? DEFAULT_SARS_CODES
  const typed: TypedCodes = { deductions: codes.deductions }
  const company: Issue[] = []
  const yStart = `${o.taxYear - 1}-03-01`, yEnd = new Date(Date.UTC(o.taxYear, 2, 0)).toISOString().slice(0, 10)
  const allMonths = Array.from({ length: 12 }, (_, i) => new Date(Date.UTC(o.taxYear - 1, 2 + i, 1)).toISOString().slice(0, 10))
  const months = allMonths.filter(m => m.slice(0, 7) <= o.today.slice(0, 7))
  const live = o.slips.filter(s => s.status !== 'rejected')
  const done = live.filter(s => s.status === 'approved' || s.status === 'paid')
  const firstKaisync = live.map(s => s.period_start.slice(0, 7)).sort()[0] ?? null

  // Company details and references.
  const refCheck = (label: string, v: string, needed: boolean) => blank(v) ? (needed ? label : '') : validSarsReference(v) ? '' : `${label} ${String(v).trim()} does not pass the SARS check`
  const refs = [refCheck('PAYE reference', o.refs.paye, true), refCheck('UIF reference', o.refs.uif, true), refCheck('SDL reference', o.refs.sdl, o.refs.sdlRegistered)].filter(Boolean)
  if (refs.length || o.detailsIssues.length) company.push({ level: 'bad', title: 'Company details missing for the EMP501', detail: 'Add them in Payroll settings (references and SARS details).', items: [...refs, ...o.detailsIssues] })

  // Per payslip figures.
  const perPerson = new Map<string, Record<string, number>>()
  const directivesOf = new Map<string, Directive[]>()
  const unconfirmed = new Map<string, { label: string; amount: number; suggested: string; n: number }>()
  const badSlips: string[] = []
  let noLines = 0
  const personOf = new Map(o.people.map(p => [p.id, p]))
  for (const s of done) {
    const f = slipFigures(s, codes)
    const acc = perPerson.get(s.employee_id) ?? {}
    addCodes(acc, f.codes); perPerson.set(s.employee_id, acc)
    if (f.directives.length) directivesOf.set(s.employee_id, [...(directivesOf.get(s.employee_id) ?? []), ...f.directives])
    for (const u of f.unconfirmed) { const k = `${u.side}:${u.label.toLowerCase()}`; const cur = unconfirmed.get(k) ?? { label: u.label, amount: 0, suggested: u.suggested, n: 0 }; cur.amount = r2(cur.amount + u.amount); cur.n++; unconfirmed.set(k, cur) }
    const who = personOf.get(s.employee_id)
    for (const p of f.problems) badSlips.push(`${who ? fullName(who) : 'Unknown'} · ${monthName(s.period_start)}: ${p}`)
    if (f.noLines) noLines++
  }
  if (badSlips.length) company.push({ level: 'bad', title: `${badSlips.length} payslip${badSlips.length === 1 ? '' : 's'} do not add up`, detail: 'The IRP5 figures for these payslips may be wrong. Open the payslip and check its lines.', items: badSlips })
  if (unconfirmed.size) company.push({ level: 'warn', title: `${unconfirmed.size} typed payslip line${unconfirmed.size === 1 ? '' : 's'} without a confirmed SARS code`, detail: 'Confirm them under "SARS codes on payslips". Until then income uses the suggested code and deductions are left off the IRP5.', items: [...unconfirmed.values()].map(u => `"${u.label}" · ${u.n} payslip${u.n === 1 ? '' : 's'} · R${u.amount.toFixed(2)} · suggested ${u.suggested === 'none' ? 'not on the IRP5' : u.suggested}`) })
  if (noLines) company.push({ level: 'warn', title: `${noLines} payslip${noLines === 1 ? ' has' : 's have'} no lines`, detail: 'Their gross pay is counted as salary (3601).' })
  const pending = live.filter(s => s.status === 'pending')
  if (pending.length) company.push({ level: 'warn', title: `${pending.length} payslip${pending.length === 1 ? ' is' : 's are'} still pending`, detail: 'Pending payslips are not on IRP5s or EMP201s. Approve or reject them.', items: [...new Set(pending.map(s => monthName(s.period_start)))] })

  // Opening (Before KaiSync).
  const openAmounts = new Map<string, Record<string, number>>()
  for (const a of o.opening.amounts) { const acc = openAmounts.get(a.employee_id) ?? {}; addCodes(acc, { [a.code]: Number(a.amount) }); openAmounts.set(a.employee_id, acc) }
  const beforeMonths = months.filter(m => !firstKaisync || m.slice(0, 7) < firstKaisync)
  if (beforeMonths.length && !o.opening.people.length) company.push({ level: 'bad', title: `No pay imported for ${monthName(beforeMonths[0])} – ${monthName(beforeMonths[beforeMonths.length - 1])}`, detail: 'Import the previous payroll\'s figures under "Before KaiSync", so the IRP5s and EMP501 cover the whole tax year. If the company had no staff then, ignore this.' })

  // Months: what the EMP201s declared vs what the payslips / import add up to.
  const monthRows: MonthRow[] = []
  const declared = money0(), certificates = money0()
  let reconComplete = true
  for (const m of months) {
    const slips = live.filter(s => s.period_start.slice(0, 7) === m.slice(0, 7))
    if (slips.length) {
      const t = emp201Totals(slips, typed)
      const cert: Money = { paye: t.paye, uif: t.uif, sdl: t.sdl, eti: t.eti }
      const f = o.filings.find(x => x.period_start.slice(0, 7) === m.slice(0, 7)) ?? null
      const dueDate = emp201DueDate(`${m.slice(0, 8)}28`)
      let status = 'Filed', level: MonthRow['level'] = 'ok'
      if (t.pending) { status = `${t.pending} payslip${t.pending === 1 ? '' : 's'} pending`; level = 'warn' }
      if (!f) { reconComplete = false; status = o.today > dueDate ? `Not recorded as filed (was due ${dueDate})` : `Not filed yet (due ${dueDate})`; level = o.today > dueDate ? 'bad' : 'warn' }
      else {
        if (Math.abs(Number(f.total_due) - t.due) >= 0.01) { status = `Payslips changed after filing: R${(t.due - Number(f.total_due)).toFixed(2)}`; level = 'bad' }
        else if (Number(f.amount_paid) + 0.01 < Number(f.total_due)) { status = `Paid R${Number(f.amount_paid).toFixed(2)}, less than declared`; level = 'bad' }
        declared.paye += Number(f.paye); declared.uif += Number(f.uif); declared.sdl += Number(f.sdl); declared.eti += Number(f.eti)
      }
      monthRows.push({ month: m, source: 'kaisync', payslips: t.count, declared: f ? { paye: Number(f.paye), uif: Number(f.uif), sdl: Number(f.sdl), eti: Number(f.eti) } : null, certificates: cert, paid: f ? Number(f.amount_paid) : null, status, level })
    } else if (!firstKaisync || m.slice(0, 7) < firstKaisync) {
      const e = o.opening.emp201.find(x => x.month.slice(0, 7) === m.slice(0, 7)) ?? null
      if (e) { declared.paye += Number(e.paye); declared.uif += Number(e.uif); declared.sdl += Number(e.sdl); declared.eti += Number(e.eti) } else reconComplete = false
      const paidLess = e && e.paid_amount !== null && Number(e.paid_amount) + 0.01 < r2(Number(e.paye) + Number(e.uif) + Number(e.sdl) - Number(e.eti))
      monthRows.push({ month: m, source: 'before', payslips: 0, declared: e ? { paye: Number(e.paye), uif: Number(e.uif), sdl: Number(e.sdl), eti: Number(e.eti) } : null, certificates: null, paid: e?.paid_amount ?? null,
        status: !e ? 'EMP201 figures not entered (Before KaiSync)' : paidLess ? 'Paid less than declared' : e.paid_amount === null ? 'Declared, payment not entered' : 'Entered', level: !e ? 'bad' : paidLess ? 'bad' : e.paid_amount === null ? 'warn' : 'ok' })
    } else {
      monthRows.push({ month: m, source: 'none', payslips: 0, declared: null, certificates: null, paid: null, status: 'No payslips this month', level: 'warn' })
    }
  }

  // People.
  const ids = new Set([...perPerson.keys(), ...openAmounts.keys()])
  const results: PersonResult[] = []
  for (const id of ids) {
    const p = personOf.get(id)
    const c: Record<string, number> = {}
    addCodes(c, openAmounts.get(id) ?? {}); addCodes(c, perPerson.get(id) ?? {})
    // PAYE on the certificates = 4102 + 4115 (tax on severance benefits, 31 Dec 2026), as on the EMP201.
    certificates.paye += (c['4102'] ?? 0) + (c['4115'] ?? 0); certificates.uif += c['4141'] ?? 0; certificates.sdl += c['4142'] ?? 0; certificates.eti += c['4118'] ?? 0
    const problems: PersonResult['problems'] = []
    const name = p ? fullName(p) : 'Person no longer in KaiSync'
    const op = o.opening.people.find(x => x.employee_id === id)
    const slipsOf = done.filter(s => s.employee_id === id).map(s => s.period_start.slice(0, 7)).sort()
    const from = [op?.period_from, p?.employment_date && p.employment_date > yStart ? p.employment_date : null, slipsOf[0] ? `${slipsOf[0]}-01` : null].filter(Boolean).sort()[0] as string ?? yStart
    const to = (p?.termination_date && p.termination_date < yEnd) ? p.termination_date : yEnd
    const paye = (c['4102'] ?? 0) + (c['4115'] ?? 0)
    const contractor = ['contractor', 'subcontractor'].includes(String(p?.worker_type ?? '').toLowerCase())
    if (contractor && !paye) continue
    // No pay and no tax this year: no certificate is needed.
    if (incomeTotal(c) <= 0 && !paye) continue
    if (!p) problems.push({ level: 'bad', text: 'Not in KaiSync any more (deleted?): the IRP5 needs their details' })
    if (incomeTotal(c) <= 0) problems.push({ level: 'bad', text: 'PAYE but no income on the certificate' })
    if (p) {
      const tax = String(p.tax_number ?? '').replace(/\D/g, '')
      if (!tax) problems.push({ level: paye > 0 ? 'bad' : 'warn', text: paye > 0 ? 'No income tax number (required: PAYE was deducted)' : 'No income tax number', fixable: true })
      else if (!validTaxNumber(tax)) problems.push({ level: 'warn', text: `Income tax number ${tax} does not pass the SARS check`, fixable: true })
      const idn = String(p.id_number ?? '').replace(/\s+/g, '')
      problems.push(...sarsPersonIssues(p))
      if (!p.date_of_birth && !(effectiveIdType(p) === 'sa_id' && birthFromId(idn, o.today))) problems.push({ level: 'bad', text: 'No date of birth', fixable: true })
      if (blank(p.employee_number)) problems.push({ level: 'warn', text: 'No employee number' })
      if (!blank(p.bank_account)) {
        if (!bankTypeCode(p.account_type)) problems.push({ level: 'warn', text: 'Bank account type missing (cheque, savings or transmission)' })
        if (!/^\d{1,16}$/.test(String(p.bank_account).replace(/[\s-]/g, ''))) problems.push({ level: 'warn', text: 'Bank account number must be digits only' })
        if (!/^\d{6}$/.test(String(p.bank_branch_code ?? '').replace(/\s/g, ''))) problems.push({ level: 'warn', text: 'Bank branch code must be 6 digits' })
      }
      if (contractor) problems.push({ level: 'warn', text: 'Contractor with PAYE deducted: needs an IRP5' })
    }
    if (op && op.period_to >= `${o.taxYear - 1}-08-31` && !op.interim_certificate) problems.push({ level: 'warn', text: 'No interim certificate number from the old payroll (needed if it filed the interim EMP501)' })
    // Lump sums paid with a SARS directive (31 Dec 2026): at most 5 directives on one certificate (BRS 3230).
    const directives = directivesOf.get(id) ?? []
    if (directives.length > 5) problems.push({ level: 'bad', text: `${directives.length} tax directives this year: SARS allows at most 5 on one certificate` })
    results.push({ id, name, from, to, codes: c, directives, problems })
  }
  results.sort((a, b) => (b.problems.some(x => x.level === 'bad') ? 1 : 0) - (a.problems.some(x => x.level === 'bad') ? 1 : 0) || a.name.localeCompare(b.name))

  const recon: ReconRow[] = ([['4102', 'PAYE', 'paye'], ['4141', 'UIF', 'uif'], ['4142', 'SDL', 'sdl'], ['4118', 'ETI', 'eti']] as const).map(([code, label, k]) => ({ code, label, certificates: r2(certificates[k]), declared: r2(declared[k]), diff: r2(certificates[k] - declared[k]) }))
  if (reconComplete && recon.some(r => Math.abs(r.diff) >= 0.01)) company.push({ level: 'bad', title: 'IRP5 totals do not match the EMP201s', detail: 'SARS rejects an EMP501 where the certificates and the monthly declarations differ. See "Year totals" below.', items: recon.filter(r => Math.abs(r.diff) >= 0.01).map(r => `${r.label}: certificates R${r.certificates.toFixed(2)}, EMP201s R${r.declared.toFixed(2)}, difference R${r.diff.toFixed(2)}`) })
  const all = [...company.map(i => i.level), ...monthRows.map(m => m.level), ...results.flatMap(r => r.problems.map(p => p.level))]
  return { company, months: monthRows, recon, reconComplete, people: results, bad: all.filter(l => l === 'bad').length, warn: all.filter(l => l === 'warn').length }
}
