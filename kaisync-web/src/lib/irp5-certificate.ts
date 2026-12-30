/**
 * IRP5 / IT3(a) certificate content from a person's year figures (29 Dec 2026). SARS BRS v25.3.0:
 * - Income, deduction and information codes: cents dropped (rounded down); tax codes keep cents (rule j).
 * - Zero amounts are left out (rule i). 3696 = non-taxable income codes, 3699 = all other income (from 2017).
 * - 4497 = total of 40xx deductions, 44xx contributions and 45xx information codes. 4149 = 4101 + 4102 + 4115 + 4141 + 4142.
 * - 4116 medical scheme fees tax credit: exact for months with PAYE (the whole credit was used); months with
 *   medical aid but no PAYE cannot be known from the payslip and are listed for HR. ETI (4118) is kept for the
 *   e@syFile file but never printed on the employee's certificate.
 * - IRP5 when PAYE (4102) or 4115 > 0, else IT3(a) with reason 02 (below the threshold) or 08 (medical credit).
 */
import { medicalTaxCreditMonthly, taxTableFor, type TaxYearTable } from '@/lib/payroll/sars-paye'
import { birthFromId, bankTypeCode, validSarsReference, validTaxNumber } from '@/lib/sars-checks'
import { effectiveIdType, sarsPersonIssues, type SarsPersonFields } from '@/lib/sars-person'

export const NON_TAXABLE_CODES = new Set(['3602', '3652', '3703', '3753', '3714', '3764', '3815', '3865', '3821', '3871', '3822', '3872', '3830', '3880', '3832', '3882', '3834', '3884', '3908'])
const KEEP_CENTS = new Set(['4101', '4102', '4115', '4116', '4118', '4120', '4141', '4142', '4149'])
const r2 = (v: number) => Math.round(v * 100) / 100

export const IT3A_REASONS: readonly (readonly [number, string])[] = [
  [2, '02 Earns less than the tax threshold'], [3, '03 Independent contractor'], [4, '04 Non-taxable earnings (incl. nil directive)'],
  [5, '05 Exempt foreign employment income'], [7, '07 Labour broker with a valid IRP30'], [8, '08 No tax because of the medical scheme fees tax credit'],
  [9, '09 Par 11A(5) Fourth Schedule notification'], [10, '10 Section 11(nA)'],
]

export type CertPerson = SarsPersonFields & {
  id: string; name: string; surname: string; employee_number?: string | null; tax_number?: string | null; date_of_birth?: string | null
  email?: string | null; bank_account?: string | null; bank_branch_code?: string | null; bank_name?: string | null; account_type?: string | null
  medical_aid_dependants?: number | null; tax_directive_rate_percent?: number | null
  tax_directive_number?: string | null; phone?: string | null
}
export type CertSlip = { period_start: string; period_end: string; paye: number; medicalAid: number }

export type CertDraft = {
  employee_id: string
  cert_type: 'IRP5' | 'IT3(a)'
  reason_code: number | null
  period_from: string
  period_to: string
  codes: Record<string, number>
  person: Record<string, unknown>
  keep_number: string | null
  problems: string[]
  notes: string[]
}

/** Medical scheme fees tax credit used in PAYE (4116) over KaiSync's months. */
export function medicalCredit(slips: CertSlip[], dependants: number, directive: number | null | undefined, tables?: TaxYearTable[] | null): { credit: number; unknown: string[] } {
  let credit = 0
  const unknown: string[] = []
  if (directive && directive > 0) return { credit: 0, unknown }
  for (const s of slips) {
    if (!(s.medicalAid > 0)) continue
    const c = medicalTaxCreditMonthly(s.medicalAid, dependants, taxTableFor(s.period_end, tables ?? null))
    if (s.paye > 0) credit += c
    else unknown.push(s.period_start.slice(0, 7))
  }
  return { credit: r2(credit), unknown }
}

/** SARS amounts for the certificate: cents dropped except tax codes, zeros left out, totals added. */
export function sarsAmounts(raw: Record<string, number>): Record<string, number> {
  const out: Record<string, number> = {}
  for (const [code, v] of Object.entries(raw)) {
    if (['3696', '3697', '3698', '3699', '4497', '4149', '4150'].includes(code)) continue
    const a = KEEP_CENTS.has(code) ? r2(v) : Math.floor(v + 1e-9)
    if (a > 0) out[code] = a
  }
  const income = Object.keys(out).filter(c => c >= '3601' && c <= '3999')
  const nonTax = income.filter(c => NON_TAXABLE_CODES.has(c)).reduce((t, c) => t + out[c], 0)
  const taxable = income.filter(c => !NON_TAXABLE_CODES.has(c)).reduce((t, c) => t + out[c], 0)
  if (nonTax > 0) out['3696'] = nonTax
  out['3699'] = taxable
  const ded = Object.keys(out).filter(c => /^4(0|4|5)\d\d$/.test(c)).reduce((t, c) => t + out[c], 0)
  if (ded > 0) out['4497'] = ded
  const tax = r2(['4101', '4102', '4115', '4141', '4142'].reduce((t, c) => t + (out[c] ?? 0), 0))
  if (tax > 0) out['4149'] = tax
  return out
}

const NATURE: Record<string, string> = { sa_id: 'A', passport: 'A', asylum: 'M', refugee: 'R' }

/** Months between two dates, counting part months as whole (pay periods worked, code 3210). */
function monthsWorked(from: string, to: string): number {
  return (Number(to.slice(0, 4)) - Number(from.slice(0, 4))) * 12 + Number(to.slice(5, 7)) - Number(from.slice(5, 7)) + 1
}

export function buildCertificate(o: {
  taxYear: number; today: string; payeReference: string
  person: CertPerson; codes: Record<string, number>; from: string; to: string
  slips: CertSlip[]; interimCertificate?: string | null; tables?: TaxYearTable[] | null
  /** Lump sums paid with a SARS directive this year (31 Dec 2026): 3230-3233 in the e@syFile record. */
  directives?: { number: string; issued: string; code: string; amount: number }[]
}): CertDraft {
  const p = o.person
  const problems: string[] = [], notes: string[] = []
  const raw = { ...o.codes }
  const mc = medicalCredit(o.slips, Number(p.medical_aid_dependants ?? 0), p.tax_directive_rate_percent, o.tables)
  if (mc.credit > 0) raw['4116'] = r2((raw['4116'] ?? 0) + mc.credit)
  if (mc.unknown.length) problems.push(`Medical tax credit (4116) not known for ${mc.unknown.join(', ')}: medical aid was deducted but no PAYE. Check the payroll for these months.`)
  const codes = sarsAmounts(raw)
  const paye = (codes['4102'] ?? 0) + (codes['4115'] ?? 0)
  const cert_type: CertDraft['cert_type'] = paye > 0 ? 'IRP5' : 'IT3(a)'
  const reason_code = cert_type === 'IT3(a)' ? ((codes['4116'] ?? 0) > 0 ? 8 : 2) : null

  // Person checks SARS applies to the certificate.
  for (const i of sarsPersonIssues(p)) problems.push(i.text)
  const tax = String(p.tax_number ?? '').replace(/\D/g, '')
  const taxNeeded = cert_type === 'IRP5' ? paye > 0 : ![2, 4].includes(reason_code ?? 0)
  if (!tax && taxNeeded) problems.push(cert_type === 'IRP5' ? 'Income tax number is required (PAYE was deducted)' : 'Income tax number is required for this IT3(a) reason')
  if (tax && !validTaxNumber(tax)) problems.push(`Income tax number ${tax} does not pass the SARS check`)
  const idType = effectiveIdType(p)
  const idNumber = String(p.id_number ?? '').replace(/\s+/g, '')
  const dob = p.date_of_birth || (idType === 'sa_id' ? birthFromId(idNumber, o.today) : null)
  if (!dob) problems.push('Date of birth is missing')
  if (!(codes['3699'] > 0 || (codes['3696'] ?? 0) > 0)) problems.push('No income on the certificate')
  const travel = (codes['3701'] ?? 0) + (codes['3802'] ?? 0) + (codes['3816'] ?? 0)
  if (travel > 0) {
    const part = codes['4582'] ?? 0
    if (part < Math.floor(travel * 0.2) || part > Math.ceil(travel * 0.8)) problems.push(`Taxed part of the travel allowance (4582: R${part}) must be 20% to 80% of R${travel}`)
  }
  if (codes['3703'] && (codes['3701'] || codes['3702'] || codes['3722'])) problems.push('3703 (non-taxable travel) may not be on the same certificate as 3701, 3702 or 3722')
  if (!/^\d{10}$/.test(o.payeReference)) problems.push('Company PAYE reference missing (Payroll settings)')
  else if (!validSarsReference(o.payeReference)) problems.push(`Company PAYE reference ${o.payeReference} does not pass the SARS check (Payroll settings)`)

  // An old payroll's FINAL certificate number (period 02) must be kept; an interim one (08) need not.
  const interim = String(o.interimCertificate ?? '').toUpperCase()
  let keep_number: string | null = null
  if (/^[A-Z0-9]{30}$/.test(interim) && interim.slice(14, 16) === '02') {
    if (interim.startsWith(`${o.payeReference}${o.taxYear}`)) keep_number = interim
    else notes.push(`The old payroll's certificate ${interim} does not start with this PAYE reference and tax year: a new number is used`)
  }

  const names = String(p.name ?? '').trim().split(/\s+/).filter(Boolean)
  const person = {
    nature: NATURE[idType ?? ''] ?? 'A',
    surname: String(p.surname ?? '').trim(),
    first_names: names.slice(0, 2).join(' '),
    initials: names.map(n => n[0]!.toUpperCase()).join('').slice(0, 5),
    id_type: idType, id_number: idType === 'sa_id' ? idNumber : null,
    passport_number: idType === 'passport' ? idNumber : null, passport_country: idType === 'passport' ? (p.passport_country ?? null) : null,
    other_id: idType === 'asylum' || idType === 'refugee' ? idNumber : null,
    date_of_birth: dob, tax_number: tax || null, employee_number: String(p.employee_number ?? '').trim() || null,
    email: p.email ?? null,
    pay_periods: 12, periods_worked: Math.min(12, monthsWorked(o.from, o.to)),
    address: { unit: p.res_unit ?? '', complex: p.res_complex ?? '', street_number: p.res_street_number ?? '', street: p.res_street ?? '', suburb: p.res_suburb ?? '', city: p.res_city ?? '', postal_code: p.res_postal_code ?? '', country: p.res_country || 'ZA' },
    ...(o.directives?.length ? { directives: o.directives.map(d => ({ number: d.number, issued: d.issued, code: d.code, amount: d.amount })) } : {}),
    bank: p.bank_account ? { type: bankTypeCode(p.account_type) ?? '0', account: String(p.bank_account).replace(/[\s-]/g, ''), branch: String(p.bank_branch_code ?? '').replace(/\s/g, ''), bank_name: p.bank_name ?? '', holder: `${p.name} ${p.surname}`.trim(), relationship: '1' } : { type: '0' },
  }
  return { employee_id: p.id, cert_type, reason_code, period_from: o.from, period_to: o.to, codes, person, keep_number, problems, notes }
}
