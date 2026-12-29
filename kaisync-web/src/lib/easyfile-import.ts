/**
 * Reads a SARS e@syFile / EMP501 import file (BRS PAYE Employer Reconciliation v25.3.0, section 4) so a company can
 * bring in the interim IRP5 / IT3(a) figures from its previous payroll. The file is "code,value,...,9999" records:
 * one employer record (starts 2010), one record per certificate (starts 3010) and a trailer (starts 6010).
 * Values never contain commas (BRS rule h); text values are in double quotes (rule l); amounts use a decimal point.
 */
import type { ImportRow } from '@/lib/opening-import'

export type EasyFile = {
  employer: string
  payeReference: string
  transactionYear: number | null
  period: string | null // CCYY-MM of the reconciliation, e.g. 2026-08 for the interim
  test: boolean
  software: string
  rows: ImportRow[]
  problems: string[] // stop the import
  notes: string[] // shown, do not stop the import
  /** What kind of file, for the summary line. */
  label?: string
}

/** Totals and reason codes that SARS works out or that are not amounts: not stored, KaiSync recalculates them. */
const NOT_STORED = new Set(['3696', '3697', '3698', '3699', '4497', '4149', '4150'])

const unquote = (v: string) => v.trim().replace(/^["“”']+|["“”']+$/g, '').trim()

/** An e@syFile file starts with the employer record, i.e. code 2010. */
export function looksLikeEasyFile(text: string): boolean {
  return /^\uFEFF?\s*2010\s*,/.test(text)
}

function ymd(v: string): string | null {
  const m = v.match(/^(\d{4})(\d{2})(\d{2})$/)
  if (!m) return null
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]))
  return d.getUTCMonth() === +m[2] - 1 && d.getUTCDate() === +m[3] ? `${m[1]}-${m[2]}-${m[3]}` : null
}

function monthsBetween(from: string, to: string): string[] {
  const out: string[] = []
  let [y, m] = from.slice(0, 7).split('-').map(Number)
  const end = to.slice(0, 7)
  for (let i = 0; i < 24; i++) {
    const ym = `${y}-${String(m).padStart(2, '0')}`
    out.push(ym)
    if (ym >= end) break
    m++; if (m > 12) { m = 1; y++ }
  }
  return out
}

type RawRecord = { line: number; pairs: [string, string][] }

/** Splits the text into records. Each record ends with code 9999 (which has no value). */
function records(text: string): { list: RawRecord[]; problems: string[] } {
  const list: RawRecord[] = []
  const problems: string[] = []
  let cur: RawRecord | null = null
  const lines = text.replace(/^\uFEFF/, '').split(/\r\n|\n|\r/)
  lines.forEach((ln, i) => {
    const tokens = ln.split(',').map(t => t.trim())
    if (tokens.every(t => t === '')) return
    let k = 0
    while (k < tokens.length) {
      const code = tokens[k]
      if (code === '' && k === tokens.length - 1) break
      if (!/^\d{4}$/.test(code)) { problems.push(`Line ${i + 1}: "${code.slice(0, 20)}" is not a SARS code`); return }
      if (!cur) cur = { line: i + 1, pairs: [] }
      if (code === '9999') { list.push(cur); cur = null; k++; continue }
      if (k + 1 >= tokens.length) { problems.push(`Line ${i + 1}: code ${code} has no value`); return }
      cur.pairs.push([code, unquote(tokens[k + 1])])
      k += 2
    }
  })
  if (cur) problems.push(`Line ${(cur as RawRecord).line}: the last record has no end (9999). The file may be cut off.`)
  return { list, problems }
}

export function parseEasyFile(text: string, taxYear: number): EasyFile {
  const out: EasyFile = { employer: '', payeReference: '', transactionYear: null, period: null, test: false, software: '', rows: [], problems: [], notes: [] }
  const { list, problems } = records(text)
  out.problems.push(...problems)
  let counted = 0
  let trailerCount: number | null = null
  const types = new Set<string>()
  for (const rec of list) {
    const first = rec.pairs[0]?.[0]
    const get = (c: string) => rec.pairs.find(p => p[0] === c)?.[1] ?? ''
    if (first === '2010') {
      counted++
      out.employer = get('2010'); out.payeReference = get('2020').replace(/\D/g, ''); out.software = get('2029')
      out.test = get('2015').toUpperCase() === 'TEST'
      out.transactionYear = /^\d{4}$/.test(get('2030')) ? Number(get('2030')) : null
      const p = get('2031'); out.period = /^\d{6}$/.test(p) ? `${p.slice(0, 4)}-${p.slice(4)}` : null
      continue
    }
    if (first === '6010') { trailerCount = /^\d+$/.test(get('6010')) ? Number(get('6010')) : null; continue }
    if (first !== '3010') { out.problems.push(`Line ${rec.line}: a record starts with ${first ?? 'nothing'}, expected 2010, 3010 or 6010`); continue }
    counted++
    const type = get('3015').toUpperCase(); types.add(type)
    const surname = get('3030'), firstNames = get('3040')
    const from = ymd(get('3170')), to = ymd(get('3180'))
    const row: ImportRow = {
      rowNumber: rec.line,
      sourceName: [firstNames, surname].filter(Boolean).join(' '),
      idNumber: get('3060') || get('3070'),
      taxNumber: get('3100').replace(/\D/g, ''),
      employeeNumber: get('3160'),
      certificate: get('3010').toUpperCase().replace(/\s+/g, ''),
      month: null, amounts: {}, problems: [], notes: [],
      periodFrom: from ?? undefined, periodTo: to ?? undefined,
      periodMonths: from && to && from <= to ? monthsBetween(from, to) : undefined,
    }
    if (type !== 'IRP5' && type !== 'IT3(A)') row.problems.push(`Certificate type "${get('3015')}" is not IRP5 or IT3(a)`)
    const yoa = get('3025')
    if (yoa && Number(yoa) !== taxYear) row.problems.push(`This certificate is for tax year ${yoa}, not ${taxYear}`)
    if (!from || !to || from > to) row.problems.push('The certificate period (codes 3170 / 3180) is missing or not a valid date')
    if (row.certificate && !/^[A-Z0-9]{30}$/.test(row.certificate)) row.problems.push('Certificate number (3010) must be 30 letters / digits')
    for (const [code, value] of rec.pairs) {
      const n = Number(code)
      const isAmount = (n >= 3601 && n <= 3999) || (n >= 4001 && n <= 4599)
      if (!isAmount || NOT_STORED.has(code)) continue
      if (!/^\d{1,13}(\.\d{1,2})?$/.test(value)) { row.problems.push(`${code}: "${value}" is not an amount`); continue }
      const a = Number(value)
      if (a > 0) row.amounts[code] = Math.round(((row.amounts[code] ?? 0) + a) * 100) / 100
    }
    if (get('3230')) row.notes!.push(`Has a tax directive (${get('3230')}). Check it on the final IRP5.`)
    out.rows.push(row)
  }
  if (!list.some(r => r.pairs[0]?.[0] === '2010')) out.problems.push('The employer record (code 2010) is missing.')
  if (trailerCount === null) out.problems.push('The closing record (code 6010) is missing. The file may be cut off.')
  else if (trailerCount !== counted) out.problems.push(`The file says it has ${trailerCount} records but ${counted} were found. The file may be cut off or changed.`)
  if (types.has('ITREG')) out.problems.push('This is a tax number registration (ITREG) file, not IRP5 / IT3(a) certificates.')
  if (out.transactionYear !== null && out.transactionYear !== taxYear) out.problems.push(`This file is for tax year ${out.transactionYear}, not ${taxYear}.`)
  if (out.test) out.notes.push('The file is marked TEST.')
  if (!out.rows.length && !out.problems.length) out.problems.push('No certificates (records starting with 3010) in the file.')
  return out
}
