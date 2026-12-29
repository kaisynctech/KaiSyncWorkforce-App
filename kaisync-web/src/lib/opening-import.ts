/**
 * Payroll › SARS › Before KaiSync (29 Dec 2026): read a payroll report from ANY previous payroll (Excel or CSV,
 * any layout) into figures per person per SARS code, for the months before KaiSync. Used by every company.
 *
 * 1. Find the header row; guess what each column is (a SARS code, the person's ID / tax / employee number or
 *    name, the month, the interim certificate number). HR checks and changes the guesses.
 * 2. Read amounts in any South African / English format ("R 1 234,56", "1,234.56", "1234.5").
 * 3. Match each row to a KaiSync person: ID number, then tax number, then employee number, then name.
 *    Unmatched rows are listed, never guessed. A person on several rows (one row per month) is added up.
 */

export type ColumnRole =
  | 'ignore' | 'employee_number' | 'id_number' | 'tax_number' | 'full_name' | 'first_name' | 'surname'
  | 'month' | 'interim_certificate' | 'uif_employee' | `code:${string}`

/** SARS codes HR can map a column to, with short names (2027 year of assessment). */
export const IMPORT_CODES: readonly (readonly [string, string])[] = [
  ['3601', 'Income (salary, wages)'], ['3602', 'Non-taxable income'], ['3605', 'Annual payment (bonus, leave pay)'],
  ['3606', 'Commission'], ['3607', 'Overtime'], ['3608', 'Arbitration award'], ['3701', 'Travel allowance'],
  ['3702', 'Reimbursive travel (taxable)'], ['3703', 'Reimbursive travel (non-taxable)'], ['3704', 'Subsistence (local)'],
  ['3713', 'Other allowances (taxable)'], ['3714', 'Other allowances (non-taxable)'], ['3722', 'Reimbursive travel above SARS rate'],
  ['3801', 'Fringe benefits (general)'], ['3802', 'Company car'], ['3810', 'Medical aid paid by company'],
  ['3817', 'Pension paid by company'], ['3825', 'Provident fund paid by company'],
  ['4001', 'Pension fund (employee)'], ['4003', 'Provident fund (employee)'], ['4005', 'Medical aid (employee)'],
  ['4006', 'Retirement annuity'], ['4030', 'Donations'], ['4474', 'Medical aid paid by company (4474)'],
  ['4102', 'PAYE'], ['4116', 'Medical tax credit'], ['4118', 'ETI'], ['4141', 'UIF (employee + company)'], ['4142', 'SDL'],
]
const CODE_SET = new Set(IMPORT_CODES.map(([c]) => c))

const norm = (s: unknown) => String(s ?? '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()

/** First guess for a column from its header. */
export function guessRole(header: string): ColumnRole {
  const h = ` ${norm(header)} `
  const code = h.match(/\b(3[6-9]\d\d|4[0-5]\d\d)\b/)
  if (code && CODE_SET.has(code[1])) return `code:${code[1]}`
  const has = (...w: string[]) => w.some(x => h.includes(` ${x} `))
  // Code 4141 is employee + company UIF. A plain "UIF" column on a payroll register is usually the employee's 1% only.
  if (has('uif')) return has('total', 'employer', 'company', 'er', 'ee er', 'both') ? 'code:4141' : 'uif_employee'
  if (has('certificate', 'cert no', 'cert number', 'irp5 number')) return 'interim_certificate'
  if (has('tax number', 'tax no', 'income tax number', 'tax ref', 'tax reference')) return 'tax_number'
  if (has('id number', 'id no', 'identity number', 'id', 'passport', 'id passport')) return 'id_number'
  if (has('employee number', 'employee no', 'emp no', 'emp number', 'staff number', 'staff no', 'employee code', 'emp code', 'code')) return 'employee_number'
  if (has('surname', 'last name', 'lastname')) return 'surname'
  if (has('first name', 'firstname', 'first names', 'names', 'given name')) return 'first_name'
  if (has('employee', 'employee name', 'name', 'full name')) return 'full_name'
  if (has('month', 'period', 'pay period', 'date')) return 'month'
  if (has('net pay', 'net salary', 'nett', 'net', 'gross', 'gross pay', 'total', 'total earnings', 'total deductions', 'cost to company', 'ctc')) return 'ignore'
  if (has('paye', 'income tax', 'tax')) return 'code:4102'
  if (has('sdl', 'skills levy')) return 'code:4142'
  if (has('eti', 'employment tax incentive')) return 'code:4118'
  if (has('medical tax credit', 'tax credit')) return 'code:4116'
  if (has('provident')) return 'code:4003'
  if (has('retirement annuity')) return 'code:4006'
  if (has('pension')) return 'code:4001'
  if (has('medical aid', 'medical', 'med aid')) return 'code:4005'
  if (has('overtime', 'ot')) return 'code:3607'
  if (has('bonus', 'leave pay', '13th cheque')) return 'code:3605'
  if (has('commission')) return 'code:3606'
  if (has('travel allowance', 'car allowance')) return 'code:3701'
  if (has('subsistence')) return 'code:3704'
  if (has('allowance', 'allowances')) return 'code:3713'
  if (has('basic', 'basic salary', 'salary', 'wages', 'wage', 'basic pay', 'income')) return 'code:3601'
  return 'ignore'
}

/** Amount in any common format. null = not a number; negative numbers are returned (and refused later). */
export function parseAmount(raw: unknown): number | null {
  if (typeof raw === 'number') return Number.isFinite(raw) ? Math.round(raw * 100) / 100 : null
  let s = String(raw ?? '').trim()
  if (!s || s === '-' || s === '–') return 0
  let neg = false
  if (/^\(.*\)$/.test(s)) { neg = true; s = s.slice(1, -1) }
  s = s.replace(/[R\s\u00a0\u202f']/gi, '').replace(/^ZAR/i, '')
  if (s.startsWith('-')) { neg = !neg; s = s.slice(1) }
  if (!/^[\d.,]+$/.test(s)) return null
  const lastDot = s.lastIndexOf('.'), lastComma = s.lastIndexOf(',')
  if (lastDot >= 0 && lastComma >= 0) {
    const dec = lastDot > lastComma ? '.' : ','
    s = s.replace(dec === '.' ? /,/g : /\./g, '').replace(dec, '.')
  } else if (lastComma >= 0) {
    // "1234,56" decimal comma; "1,234" or "1,234,567" thousands.
    s = /,\d{1,2}$/.test(s) && (s.match(/,/g) ?? []).length === 1 ? s.replace(',', '.') : s.replace(/,/g, '')
  } else if ((s.match(/\./g) ?? []).length > 1) {
    s = s.replace(/\.(?=\d{3}(\.|$))/g, '')
  }
  const n = Number(s)
  if (!Number.isFinite(n)) return null
  return Math.round((neg ? -n : n) * 100) / 100
}

/** The header row: the first of the first 15 rows with at least 3 filled cells and at least 1 cell that looks like a header. */
export function findHeaderRow(rows: unknown[][]): number {
  for (let i = 0; i < Math.min(rows.length, 15); i++) {
    const cells = (rows[i] ?? []).map(c => String(c ?? '').trim()).filter(Boolean)
    if (cells.length >= 3 && cells.some(c => guessRole(c) !== 'ignore' || /[a-z]{3}/i.test(c))) return i
  }
  return 0
}

export type KaisyncPerson = { id: string; name: string; surname: string; id_number?: string | null; tax_number?: string | null; employee_number?: string | null }

export type MatchedBy = 'id_number' | 'tax_number' | 'employee_number' | 'name' | 'manual'

export type ImportRow = {
  rowNumber: number
  sourceName: string
  idNumber: string
  taxNumber: string
  employeeNumber: string
  certificate: string
  month: string | null
  amounts: Record<string, number>
  problems: string[]
  /** Shown, but do not stop the import. */
  notes?: string[]
  /** Exact certificate period (SARS e@syFile codes 3170 / 3180). */
  periodFrom?: string
  periodTo?: string
  periodMonths?: string[]
}

const digits = (s: unknown) => String(s ?? '').replace(/\D/g, '')

/** Month from a cell: Excel date number, "2026-03", "Mar 2026", "March 2026", "03/2026", "2026/03/31". */
export function parseMonth(raw: unknown): string | null {
  if (typeof raw === 'number' && raw > 30000 && raw < 80000) {
    const d = new Date(Date.UTC(1899, 11, 30) + raw * 86400000)
    return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`
  }
  const s = String(raw ?? '').trim().toLowerCase()
  let m = s.match(/^(\d{4})[-/.](\d{1,2})/)
  if (m) return `${m[1]}-${m[2].padStart(2, '0')}`
  m = s.match(/^(\d{1,2})[-/.](\d{4})$/)
  if (m) return `${m[2]}-${m[1].padStart(2, '0')}`
  m = s.match(/^(?:\d{1,2}[-/. ])?(\d{1,2})[-/.](\d{4})$/)
  if (m) return `${m[2]}-${m[1].padStart(2, '0')}`
  const names = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec']
  m = s.match(/([a-z]{3})[a-z]*[ ,-]+(\d{4})/)
  if (m && names.includes(m[1])) return `${m[2]}-${String(names.indexOf(m[1]) + 1).padStart(2, '0')}`
  return null
}

/** Reads the rows below the header with the chosen column roles. */
export function readRows(rows: unknown[][], headerRow: number, roles: ColumnRole[]): ImportRow[] {
  const out: ImportRow[] = []
  for (let i = headerRow + 1; i < rows.length; i++) {
    const r = rows[i] ?? []
    if (!r.some(c => String(c ?? '').trim())) continue
    // A header repeated on the next page (PDF, some Excel exports) is not a person.
    const headerCells = (rows[headerRow] ?? []).map(c => String(c ?? '').trim().toLowerCase())
    if (r.length && r.every((c, j) => String(c ?? '').trim().toLowerCase() === (headerCells[j] ?? ''))) continue
    const get = (role: ColumnRole) => { const j = roles.indexOf(role); return j >= 0 ? r[j] : '' }
    const first = String(get('first_name') ?? '').trim(), last = String(get('surname') ?? '').trim()
    const full = String(get('full_name') ?? '').trim()
    const sourceName = full || [first, last].filter(Boolean).join(' ')
    const row: ImportRow = {
      rowNumber: i + 1, sourceName,
      idNumber: String(get('id_number') ?? '').trim(), taxNumber: digits(get('tax_number')),
      employeeNumber: String(get('employee_number') ?? '').trim(),
      certificate: String(get('interim_certificate') ?? '').trim().toUpperCase().replace(/\s+/g, ''),
      month: roles.includes('month') ? parseMonth(get('month')) : null,
      amounts: {}, problems: [],
    }
    // Skip total / summary lines.
    const isTotal = (v: string) => /^(total|totals|grand total|sub ?total)\b/i.test(v.trim())
    if (!row.idNumber && !row.taxNumber && (isTotal(sourceName) || isTotal(row.employeeNumber) || isTotal(String(r[0] ?? '')))) continue
    roles.forEach((role, j) => {
      if (!role.startsWith('code:') && role !== 'uif_employee') return
      const code = role === 'uif_employee' ? '4141' : role.slice(5)
      const a = parseAmount(r[j])
      if (a === null) row.problems.push(`${code}: "${String(r[j])}" is not an amount`)
      else if (a < 0) row.problems.push(`${code}: negative amount ${a}`)
      // The company pays the same UIF as the employee (1% each), so 4141 is twice the employee's part.
      else if (a > 0) row.amounts[code] = Math.round(((row.amounts[code] ?? 0) + (role === 'uif_employee' ? a * 2 : a)) * 100) / 100
    })
    if (roles.includes('month') && !row.month && String(get('month') ?? '').trim()) row.problems.push(`Month "${String(get('month'))}" not understood`)
    if (row.certificate && !/^[A-Z0-9]{30}$/.test(row.certificate)) row.problems.push('Interim certificate number must be 30 letters / digits')
    if (!sourceName && !row.idNumber && !row.taxNumber && !row.employeeNumber) continue
    // Nothing to import on this row (blank template row, page number, heading).
    if (!Object.keys(row.amounts).length && !row.problems.length) continue
    out.push(row)
  }
  return out
}

const nameKey = (s: string) => norm(s).split(' ').filter(Boolean).sort().join(' ')

/** Finds the KaiSync person for a row. Never guesses between two people with the same name. */
export function matchRow(row: ImportRow, people: KaisyncPerson[]): { person: KaisyncPerson; by: MatchedBy } | null {
  const id = row.idNumber.replace(/\s+/g, '').toUpperCase()
  if (id) { const p = people.filter(x => String(x.id_number ?? '').replace(/\s+/g, '').toUpperCase() === id); if (p.length === 1) return { person: p[0], by: 'id_number' } }
  if (row.taxNumber.length === 10) { const p = people.filter(x => digits(x.tax_number) === row.taxNumber); if (p.length === 1) return { person: p[0], by: 'tax_number' } }
  if (row.employeeNumber) { const p = people.filter(x => String(x.employee_number ?? '').trim().toLowerCase() === row.employeeNumber.toLowerCase()); if (p.length === 1) return { person: p[0], by: 'employee_number' } }
  if (row.sourceName) { const k = nameKey(row.sourceName); const p = people.filter(x => nameKey(`${x.name} ${x.surname}`) === k); if (p.length === 1) return { person: p[0], by: 'name' } }
  return null
}

export type PersonTotal = {
  employeeId: string
  name: string
  matchedBy: MatchedBy
  sourceNames: string[]
  rows: number[]
  months: string[]
  certificate: string
  amounts: Record<string, number>
  problems: string[]
  notes: string[]
  dateFrom?: string
  dateTo?: string
}

/** Adds up the matched rows per person (one row per month is common). Certificates must not disagree. */
export function totalsPerPerson(rows: ImportRow[], picks: Map<number, { person: KaisyncPerson; by: MatchedBy } | null>): PersonTotal[] {
  const by = new Map<string, PersonTotal>()
  for (const r of rows) {
    const m = picks.get(r.rowNumber)
    if (!m) continue
    const t: PersonTotal = by.get(m.person.id) ?? { employeeId: m.person.id, name: `${m.person.name} ${m.person.surname}`.trim(), matchedBy: m.by, sourceNames: [], rows: [], months: [], certificate: '', amounts: {}, problems: [], notes: [] }
    if (r.sourceName && !t.sourceNames.includes(r.sourceName)) t.sourceNames.push(r.sourceName)
    t.rows.push(r.rowNumber)
    if (r.month && !t.months.includes(r.month)) t.months.push(r.month)
    for (const pm of r.periodMonths ?? []) if (!t.months.includes(pm)) t.months.push(pm)
    if (r.periodFrom && (!t.dateFrom || r.periodFrom < t.dateFrom)) t.dateFrom = r.periodFrom
    if (r.periodTo && (!t.dateTo || r.periodTo > t.dateTo)) t.dateTo = r.periodTo
    if (r.certificate) {
      if (t.certificate && t.certificate !== r.certificate) t.problems.push('Two different interim certificate numbers')
      else t.certificate = r.certificate
    }
    for (const [c, a] of Object.entries(r.amounts)) t.amounts[c] = Math.round(((t.amounts[c] ?? 0) + a) * 100) / 100
    t.problems.push(...r.problems.map(p => `Row ${r.rowNumber}: ${p}`))
    t.notes.push(...(r.notes ?? []))
    by.set(m.person.id, t)
  }
  return [...by.values()].map(t => ({ ...t, months: t.months.sort() })).sort((a, b) => a.name.localeCompare(b.name))
}

/** SA tax year months, e.g. 2027 → 2026-03 … 2027-02. */
export function taxYearMonthList(taxYear: number): string[] {
  return Array.from({ length: 12 }, (_, i) => { const d = new Date(Date.UTC(taxYear - 1, 2 + i, 1)); return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}` })
}

export function monthEndDate(ym: string): string {
  const [y, m] = ym.split('-').map(Number)
  return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10)
}

/** Payload for hr_import_opening_certificates. A person's months: the months in the file, else the chosen range. */
export function certificatesPayload(totals: PersonTotal[], range: { from: string; to: string }) {
  return totals.map(t => {
    const from = t.months.length ? t.months[0] : range.from
    const to = t.months.length ? t.months[t.months.length - 1] : range.to
    return {
      employee_id: t.employeeId, period_from: t.dateFrom ?? `${from}-01`, period_to: t.dateTo ?? monthEndDate(to),
      interim_certificate: t.certificate || null, source_name: t.sourceNames.join(' / ').slice(0, 200), matched_by: t.matchedBy,
      codes: Object.fromEntries(Object.entries(t.amounts).filter(([, a]) => a > 0).map(([c, a]) => [c, a.toFixed(2)])),
    }
  })
}

export type OpeningPayload = ReturnType<typeof certificatesPayload>[number]

/**
 * Adds a new file to the saved import, e.g. the SARS interim file for Mar – Aug plus an Excel report for Sep – Oct.
 * Amounts per code are added up and the period runs from the earliest to the latest month. A person whose months
 * are in both is refused (the same months would be counted twice).
 */
export function mergeWithSaved(saved: OpeningPayload[], added: OpeningPayload[]): { people: OpeningPayload[]; overlaps: string[]; certificateClash: string[] } {
  const by = new Map(saved.map(p => [p.employee_id, { ...p, codes: { ...p.codes } }]))
  const overlaps: string[] = [], certificateClash: string[] = []
  for (const a of added) {
    const s = by.get(a.employee_id)
    if (!s) { by.set(a.employee_id, { ...a, codes: { ...a.codes } }); continue }
    if (a.period_from.slice(0, 7) <= s.period_to.slice(0, 7) && s.period_from.slice(0, 7) <= a.period_to.slice(0, 7)) { overlaps.push(a.employee_id); continue }
    if (a.interim_certificate && s.interim_certificate && a.interim_certificate !== s.interim_certificate) { certificateClash.push(a.employee_id); continue }
    const codes: Record<string, string> = { ...s.codes }
    for (const [c, v] of Object.entries(a.codes)) codes[c] = (Math.round((Number(codes[c] ?? 0) + Number(v)) * 100) / 100).toFixed(2)
    by.set(a.employee_id, {
      ...s, codes,
      period_from: a.period_from < s.period_from ? a.period_from : s.period_from,
      period_to: a.period_to > s.period_to ? a.period_to : s.period_to,
      interim_certificate: s.interim_certificate || a.interim_certificate,
      source_name: [s.source_name, a.source_name].filter(Boolean).filter((x, i, l) => l.indexOf(x) === i).join(' / ').slice(0, 200),
    })
  }
  return { people: [...by.values()], overlaps, certificateClash }
}
