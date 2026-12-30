/**
 * e@syFile / EMP501 import file, built only from the issued certificate register (step 5, 29 Dec 2026).
 * SARS BRS PAYE Employer Reconciliation v25.3.0, sections 3 and 4:
 * - One employer record (2010 …), one record per certificate (3010 …), a trailer (6010 …). Each ends with 9999.
 * - Text fields (A, AN, FT) in double quotes; no commas or pipes in values; zero amounts left out unless the rule
 *   says the field may be zero; cents dropped except 4101, 4102, 4115, 4116, 4118, 4120, 4141, 4142, 4149, 6030.
 * - 3136 business phone (mandatory) = the company contact number; 3144-3151 = where the person works = the company
 *   address; 3211-3217 + 3285 = home address; postal address "same as home" (3279 N, 3288 1).
 * - 3195 / 3220 = N on an IRP5 (KaiSync has no voluntary over-deduction or fixed-rate taxation); not on an IT3(a).
 * - 3026 ETI = N when the employer's industry may claim ETI (SIC7 not in Appendix D); left out otherwise. A
 *   certificate with ETI (4118) stops the file: monthly ETI records are not built yet.
 * - 4141 / 4142 are written (0.00 if nothing) when the UIF / SDL reference is completed; 4116 (0.00 if nothing)
 *   when there is medical aid (4005); 4120 = 0.00 for people 65+ with medical aid (KaiSync's PAYE gives no
 *   additional medical expenses credit).
 * The file is only made when nothing stops it: SARS would reject it anyway.
 */
import { validSarsReference, validTaxNumber } from '@/lib/sars-checks'
import { validSaId } from '@/lib/pdf-import'
import { NON_TAXABLE_CODES } from '@/lib/irp5-certificate'
import { SARS_COUNTRIES } from '@/lib/sars-countries'
import type { SarsDetails } from '@/lib/sars-codes'

/** BRS Appendix D: industries that may not claim ETI. */
export const NO_ETI_SIC7 = new Set(['84111', '84112', '84113', '84121', '84122', '84123', '84131', '84132', '84133', '84140', '84210', '84220', '84231', '84232', '84233', '84300'])
const CENTS = new Set(['4101', '4102', '4115', '4116', '4118', '4120', '4141', '4142', '4149'])
const ALPHA2 = new Set(SARS_COUNTRIES.map(c => c[1]))
const ALPHA3 = new Set(SARS_COUNTRIES.map(c => c[2]))

export type FileCert = {
  employee_id: string | null; certificate_number: string; cert_type: 'IRP5' | 'IT3(a)'; reason_code: number | null
  tax_year: number; period_from: string; period_to: string; codes: Record<string, number>; person: Record<string, unknown>
}
export type FileEmployer = { trading_name: string; paye_reference: string; sdl_reference: string; uif_reference: string; sdlRegistered: boolean; details: SarsDetails }
export type FileContact = { phone?: string | null; tax_directive_number?: string | null }
export type FileIssue = { who: string; text: string }
export type EasyFileOut = { text: string | null; fileName: string; problems: FileIssue[]; notes: FileIssue[]; certificates: number }

/** A text value as SARS takes it: no commas, pipes, quotes or accents, no leading space, cut to the field length. */
export function sarsText(v: unknown, max: number): string {
  return String(v ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[,|"“”\r\n\t]/g, ' ')
    .replace(/[^\x20-\x7E]/g, '').replace(/\s+/g, ' ').trim().slice(0, max).trim()
}

/** Phone as SARS takes it: digits only, national numbers start with 0 (10 digits), international with 00. */
export function sarsPhone(v: unknown): string | null {
  const raw = String(v ?? '').trim()
  if (!raw) return null
  let d = raw.replace(/\D/g, '')
  if (raw.startsWith('+')) d = d.startsWith('27') ? `0${d.slice(2)}` : `00${d}`
  else if (/^27\d{9}$/.test(d)) d = `0${d.slice(2)}`
  if (d.startsWith('00')) return d.length >= 10 && d.length <= 15 ? d : null
  return /^0\d{9}$/.test(d) ? d : null
}

/** E-mail address rules of codes 2027 / 3125. */
export function sarsEmail(v: unknown): string | null {
  const e = String(v ?? '').trim()
  if (!e || e.length > 70 || /[()\\|%,"\s]/.test(e) || /[^\x21-\x7E]/.test(e)) return null
  const parts = e.split('@')
  if (parts.length !== 2 || !parts[0] || !parts[1] || !parts[1].includes('.') || parts[1].startsWith('.')) return null
  if (/^[^A-Za-z0-9]|[^A-Za-z0-9]$/.test(e) || /[^A-Za-z0-9]{2,}/.test(e)) return null
  return e
}

const ymd = (d: string) => d.slice(0, 10).replace(/-/g, '')
const money = (code: string, v: number) => (CENTS.has(code) ? (Math.round(v * 100) / 100).toFixed(2) : String(Math.floor(v + 1e-9)))
const s = (v: unknown) => String(v ?? '').trim()

type Pair = [string, string]
const q = (code: string, v: string): Pair => [code, `"${v}"`]
const n = (code: string, v: string | number): Pair => [code, String(v)]
const record = (pairs: Pair[]) => [...pairs.map(([c, v]) => `${c},${v}`), '9999'].join(',')

function ageAtYearEnd(dob: string, taxYear: number): number | null {
  const m = dob.match(/^(\d{4})-(\d{2})-(\d{2})/)
  if (!m) return null
  const end = new Date(Date.UTC(taxYear, 2, 0))
  let age = end.getUTCFullYear() - Number(m[1])
  if (end.getUTCMonth() + 1 < Number(m[2]) || (end.getUTCMonth() + 1 === Number(m[2]) && end.getUTCDate() < Number(m[3]))) age--
  return age
}

function addressIssues(a: { street: string; suburb: string; city: string; postal: string; country: string }, what: string): string[] {
  const out: string[] = []
  if (!a.street) out.push(`${what}: street is missing`)
  if (!a.suburb && !a.city) out.push(`${what}: suburb or city is missing`)
  if (a.country === 'ZA' && (!/^\d{4}$/.test(a.postal) || a.postal === '0000')) out.push(`${what}: postal code must be 4 digits`)
  if (!ALPHA2.has(a.country)) out.push(`${what}: country is missing or not a SARS country code`)
  return out
}

export function buildEasyFile(o: {
  taxYear: number; today: string; mode: 'TEST' | 'LIVE'
  employer: FileEmployer; certificates: FileCert[]; contacts: Record<string, FileContact>
  /** People paid this tax year who have no issued certificate. */
  missing: string[]
}): EasyFileOut {
  const problems: FileIssue[] = [], notes: FileIssue[] = []
  const E = o.employer, D = E.details
  const company = 'Company'
  const bad = (who: string, text: string) => problems.push({ who, text })
  const yearEnd = new Date(Date.UTC(o.taxYear, 2, 0)).toISOString().slice(0, 10)
  const fileName = `EMP501 ${o.taxYear} ${o.mode} ${E.paye_reference || 'no PAYE ref'}.csv`

  // Employer record.
  const paye = s(E.paye_reference).replace(/\s/g, '')
  const sdl = s(E.sdl_reference).replace(/\s/g, '').toUpperCase()
  const uif = s(E.uif_reference).replace(/\s/g, '').toUpperCase()
  if (!/^7\d{9}$/.test(paye) || !validSarsReference(paye)) bad(company, 'PAYE reference must be 10 digits starting with 7 and pass the SARS check (Payroll settings)')
  if (E.sdlRegistered && !sdl) bad(company, 'SDL reference is missing (Payroll settings)')
  if (sdl && (!/^L\d{9}$/.test(sdl) || !validSarsReference(sdl) || sdl.slice(1) !== paye.slice(1))) bad(company, 'SDL reference must be L + the last 9 digits of the PAYE reference and pass the SARS check')
  if (uif && (!/^U\d{9}$/.test(uif) || !validSarsReference(uif) || uif.slice(1) !== paye.slice(1))) bad(company, 'UIF reference must be U + the last 9 digits of the PAYE reference and pass the SARS check')
  const tradingName = sarsText(E.trading_name, 90)
  if (!tradingName) bad(company, 'Company or trading name is missing')
  const first = sarsText(D.contact_first_name, 50), last = sarsText(D.contact_surname, 50)
  if (!first || !last || /\d/.test(first + last)) bad(company, 'SARS contact person: first name and surname are needed (letters only)')
  const contactPhone = sarsPhone(D.contact_phone)
  if (!contactPhone) bad(company, 'SARS contact phone must be a 10-digit number starting with 0 (it is also each person\'s business phone, code 3136)')
  const contactEmail = s(D.contact_email) ? sarsEmail(D.contact_email) : null
  if (s(D.contact_email) && !contactEmail) notes.push({ who: company, text: 'The contact e-mail does not meet the SARS rules and is left out' })
  if (!/^\d{5}$/.test(s(D.sic7))) bad(company, 'Industry (SIC7 code) is missing (Payroll settings › SARS details)')
  const workAddr = { unit: sarsText(D.unit_number, 8), complex: sarsText(D.complex, 26), number: sarsText(D.street_number, 8), street: sarsText(D.street, 26), suburb: sarsText(D.suburb, 33), city: sarsText(D.city, 21), postal: s(D.postal_code), country: 'ZA' }
  for (const t of addressIssues(workAddr, 'Company address')) bad(company, t)
  const etiEmployer = !NO_ETI_SIC7.has(s(D.sic7))
  if (o.mode === 'LIVE' && o.today <= yearEnd) bad(company, `A LIVE file is for after the tax year ends (${yearEnd}). Use TEST until then.`)
  if (o.missing.length) (o.mode === 'LIVE' ? problems : notes).push({ who: company, text: `No issued certificate yet for ${o.missing.length === 1 ? '' : `${o.missing.length} people: `}${o.missing.slice(0, 8).join(', ')}${o.missing.length > 8 ? ` and ${o.missing.length - 8} more` : ''}` })

  const employerPairs: Pair[] = [
    q('2010', tradingName), q('2015', o.mode), n('2020', paye),
    ...(sdl ? [q('2022', sdl)] : []), ...(uif ? [q('2024', uif)] : []),
    q('2025', first), q('2036', last), q('2026', contactPhone ?? ''), ...(contactEmail ? [q('2027', contactEmail)] : []),
    q('2028', 'KaiSync'), q('2029', 'KaiSync Workforce'), n('2030', o.taxYear), n('2031', `${o.taxYear}02`),
    q('2082', s(D.sic7)), q('2037', 'N'),
    ...(workAddr.unit ? [q('2061', workAddr.unit)] : []), ...(workAddr.complex ? [q('2062', workAddr.complex)] : []), ...(workAddr.number ? [q('2063', workAddr.number)] : []),
    q('2064', workAddr.street), ...(workAddr.suburb ? [q('2065', workAddr.suburb)] : []), ...(workAddr.city ? [q('2066', workAddr.city)] : []),
    q('2080', workAddr.postal), q('2081', 'ZA'),
  ]

  const lines: string[] = [record(employerPairs)]
  let amountTotal = 0
  const numbersSeen = new Map<string, string>()
  let uifMissingWarned = false, sdlMissingWarned = false

  for (const c of o.certificates) {
    const p = c.person
    const surname = sarsText(p.surname, 120), firstNames = sarsText(p.first_names, 90)
    const who = `${firstNames} ${surname}`.trim() || c.certificate_number
    const err = (t: string) => bad(who, t)
    const note = (t: string) => notes.push({ who, text: t })
    const contact = (c.employee_id && o.contacts[c.employee_id]) || {}

    if (!/^[A-Z0-9]{30}$/.test(c.certificate_number) || !c.certificate_number.startsWith(`${paye}${o.taxYear}02`)) err(`Certificate number ${c.certificate_number} does not start with the PAYE reference, ${o.taxYear} and 02`)
    if (c.tax_year !== o.taxYear) err(`Certificate is for tax year ${c.tax_year}`)
    const nature = s(p.nature) || 'A'
    if (!['A', 'M', 'R'].includes(nature)) err(`Nature of person ${nature} is not supported yet`)
    if (!surname || /\d/.test(surname)) err('Surname is missing or has digits')
    if (!firstNames || /\d/.test(firstNames)) err('First names are missing or have digits')
    const initials = sarsText(p.initials, 5).replace(/[^A-Za-z]/g, '').toUpperCase()
    if (!initials) err('Initials are missing')

    const idNumber = s(p.id_number).replace(/\s/g, ''), passport = s(p.passport_number).replace(/\s/g, '').toUpperCase()
    const passportCountry = s(p.passport_country).toUpperCase(), otherId = s(p.other_id).replace(/\s/g, '')
    const dob = s(p.date_of_birth).slice(0, 10)
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dob) || dob > o.today) err('Date of birth is missing or in the future')
    const idPairs: Pair[] = []
    if (nature === 'A') {
      if (idNumber) {
        if (!validSaId(idNumber)) err(`ID number ${idNumber} does not pass the SARS check`)
        else if (idNumber.slice(0, 6) !== dob.slice(2).replace(/-/g, '')) err('ID number and date of birth do not match')
        idPairs.push(n('3060', idNumber))
      } else if (passport) {
        if (!/^[A-Z0-9]{6,18}$/.test(passport)) err('Passport number must be 6 to 18 letters or digits')
        if (!ALPHA3.has(passportCountry)) err('Passport country is missing')
        idPairs.push(q('3070', passport), q('3075', passportCountry))
      } else err('ID or passport number is missing')
    } else if (nature === 'R') {
      if (!validSaId(otherId)) err('Refugee ID must be a valid 13-digit number')
      idPairs.push(n('3060', otherId))
    } else if (nature === 'M') {
      if (!otherId) err('Asylum seeker permit number is missing')
      idPairs.push(n('3065', 3), q('3066', sarsText(otherId, 30)))
    }

    // Amounts: the register's codes, totals worked out again.
    const raw: Record<string, number> = {}
    for (const [code, v] of Object.entries(c.codes ?? {})) if (/^\d{4}$/.test(code) && Number(v) > 0) raw[code] = Number(v)
    if (raw['4118']) err('This certificate has ETI (4118). KaiSync cannot build the monthly ETI part of the file yet.')
    const income = Object.keys(raw).filter(k => k >= '3601' && k <= '3999' && !['3696', '3697', '3698', '3699'].includes(k)).sort()
    const deductions = Object.keys(raw).filter(k => /^4(0|4|5)\d\d$/.test(k) && k !== '4497').sort()
    if (income.length > 20) err('More than 20 income codes')
    if (deductions.length > 12) err('More than 12 deduction / contribution codes')
    const amt: Pair[] = []
    const put = (code: string, v: number) => { const t = money(code, v); amt.push(n(code, t)); amountTotal += Number(t) }
    let nonTax = 0, taxable = 0
    for (const k of income) { const v = Math.floor(raw[k] + 1e-9); if (v <= 0) continue; put(k, v); if (NON_TAXABLE_CODES.has(k)) nonTax += v; else taxable += v }
    if (nonTax > 0) put('3696', nonTax)
    if (taxable > 0) put('3699', taxable)
    if (nonTax + taxable <= 0) err('No income on the certificate')
    let ded = 0
    for (const k of deductions) { const v = Math.floor(raw[k] + 1e-9); if (v <= 0) continue; put(k, v); ded += v }
    if (ded > 0) put('4497', ded)
    const isIrp5 = c.cert_type === 'IRP5'
    const tax = { '4101': 0, '4102': raw['4102'] ?? 0, '4115': raw['4115'] ?? 0 }
    if (raw['4101']) err('4101 (SITE) is not used from 2014')
    if (isIrp5 && !(tax['4102'] > 0 || tax['4115'] > 0)) err('IRP5 without PAYE')
    if (!isIrp5 && (tax['4102'] > 0 || tax['4115'] > 0)) err('IT3(a) with PAYE')
    if (isIrp5) { if (tax['4102'] > 0) put('4102', tax['4102']); if (tax['4115'] > 0) put('4115', tax['4115']) }
    if (isIrp5 && tax['4102'] > taxable) err('PAYE (4102) is more than the taxable income (3699)')
    const medical = (raw['4005'] ?? 0) > 0
    if (medical) put('4116', raw['4116'] ?? 0)
    else if (raw['4116']) err('Medical tax credit (4116) without medical aid (4005)')
    const age = /^\d{4}-\d{2}-\d{2}$/.test(dob) ? ageAtYearEnd(dob, o.taxYear) : null
    if (medical && age !== null && age >= 65) { put('4120', 0); note('65 or older with medical aid: 4120 is 0.00 (KaiSync PAYE gives no additional medical expenses credit)') }
    let total = isIrp5 ? tax['4102'] + tax['4115'] : 0, anyTax = isIrp5
    if (uif) { put('4141', raw['4141'] ?? 0); total += raw['4141'] ?? 0; anyTax = true }
    else if (raw['4141'] && !uifMissingWarned) { bad(company, 'Certificates have UIF (4141) but the UIF reference is missing (Payroll settings)'); uifMissingWarned = true }
    if (sdl) { put('4142', raw['4142'] ?? 0); total += raw['4142'] ?? 0; anyTax = true }
    else if (raw['4142'] && !sdlMissingWarned) { bad(company, 'Certificates have SDL (4142) but the SDL reference is missing (Payroll settings)'); sdlMissingWarned = true }
    if (anyTax) put('4149', total)
    if (!isIrp5) {
      const r = c.reason_code ?? 0
      if (![2, 3, 4, 5, 6, 7, 8, 9, 10].includes(r)) err('IT3(a) reason is missing')
      if (r === 8 && !((raw['4116'] ?? 0) > 0)) err('IT3(a) reason 08 needs a medical tax credit (4116)')
      if (r === 4 && !(nonTax > 0 && taxable === 0) && !s(contact.tax_directive_number)) err('IT3(a) reason 04 needs only non-taxable income, or a directive')
      if (r === 3 && !raw['3616'] && !raw['3620']) err('IT3(a) reason 03 needs code 3616 or 3620')
      if (r === 7 && !raw['3619']) err('IT3(a) reason 07 needs code 3619')
      amt.push(n('4150', String(r).padStart(2, '0')))
    }

    // Tax number.
    const taxNo = s(p.tax_number).replace(/\D/g, '')
    const taxNeeded = isIrp5 ? tax['4102'] > 0 : ![2, 4].includes(c.reason_code ?? 0)
    if (!taxNo && taxNeeded) err('Income tax number is required')
    if (taxNo && (!/^[0-3]/.test(taxNo) || !validTaxNumber(taxNo))) err(`Income tax number ${taxNo} does not pass the SARS check`)

    // Contact and work address.
    const email = s(p.email) ? sarsEmail(p.email) : null
    if (s(p.email) && !email) note('E-mail does not meet the SARS rules and is left out')
    const cell = s(contact.phone) ? sarsPhone(contact.phone) : null
    if (s(contact.phone) && !cell) note('Cell number is not a valid SA number and is left out')
    const empNo = sarsText(p.employee_number, 25)
    if (empNo) {
      const prev = numbersSeen.get(empNo.toUpperCase())
      if (prev && prev !== c.employee_id) err(`Employee number ${empNo} is used by another person in this file`)
      numbersSeen.set(empNo.toUpperCase(), c.employee_id ?? '')
    }

    // Period and pay periods.
    if (!(c.period_from <= c.period_to) || c.period_from > o.today) err('Certificate period is not valid')
    const payPeriods = Number(p.pay_periods ?? 12), worked = Number(p.periods_worked ?? 0)
    if (!(payPeriods > 0) || !(worked > 0) || worked > payPeriods) err('Pay periods worked must be more than 0 and not more than the pay periods')

    // Home address.
    const A = (p.address ?? {}) as Record<string, unknown>
    const home = { unit: sarsText(A.unit, 8), complex: sarsText(A.complex, 26), number: sarsText(A.street_number, 8), street: sarsText(A.street, 26), suburb: sarsText(A.suburb, 33), city: sarsText(A.city, 21), postal: s(A.postal_code).replace(/\s/g, ''), country: s(A.country).toUpperCase() || 'ZA' }
    for (const t of addressIssues(home, 'Home address')) err(t)

    // Directive (fixed rate or amount).
    const directive = sarsText(contact.tax_directive_number, 15).replace(/\s/g, '')
    if (directive) note(`Tax directive ${directive} is included (3230). Check it is for this tax year.`)
    // Lump sums paid with a directive (31 Dec 2026): one group per directive, 3230 number, 3231 date issued, 3232 income
    // code, 3233 amount (BRS v25.3.0, from transaction year 2022). At most 5 directives on a certificate.
    const lumpDirs = Array.isArray(p.directives) ? p.directives as { number?: unknown; issued?: unknown; code?: unknown; amount?: unknown }[] : []
    const dirPairs: Pair[] = []
    const withDirective = new Set<string>()
    for (const d of lumpDirs) {
      const no = s(d.number).toUpperCase().replace(/[^A-Z0-9]/g, ''), issued = s(d.issued).slice(0, 10), code = s(d.code), value = Math.floor(Number(d.amount) + 1e-9)
      if (!/^[A-Z0-9]{1,15}$/.test(no)) err(`Directive number ${s(d.number)} is not valid`)
      if (!/^\d{4}-\d{2}-\d{2}$/.test(issued) || issued > o.today) err(`Directive ${no}: date issued is missing or in the future`)
      if (!['3901', '3907', '3623'].includes(code)) err(`Directive ${no}: income code ${code} is not supported`)
      else if (!(raw[code] > 0)) err(`Directive ${no} is for code ${code}, which is not on the certificate`)
      if (!(value > 0)) err(`Directive ${no}: amount is missing`)
      withDirective.add(code)
      dirPairs.push(q('3230', no), n('3231', ymd(issued)), n('3232', code))
      const t = money('3233', value); dirPairs.push(n('3233', t)); amountTotal += Number(t)
    }
    for (const code of ['3901', '3907', '3623']) if (raw[code] > 0 && !withDirective.has(code)) err(`Code ${code} needs its SARS tax directive (3230)`)
    if (raw['4115'] && !raw['3901']) err('Tax on a severance benefit (4115) without the severance benefit (3901)')
    if (lumpDirs.length + (directive ? 1 : 0) > 5) err('More than 5 tax directives on one certificate')

    // Bank.
    const B = (p.bank ?? {}) as Record<string, unknown>
    const bankType = s(B.type) || '0'
    const bankPairs: Pair[] = [n('3240', bankType)]
    if (!/^[0-7]$/.test(bankType)) err('Bank account type is not valid')
    else if (bankType !== '0' && bankType !== '7') {
      const acc = s(B.account).replace(/[\s-]/g, ''), branch = s(B.branch).replace(/\s/g, ''), holder = sarsText(B.holder, 49)
      if (!/^\d{1,16}$/.test(acc)) err('Bank account number must be digits only')
      if (!/^\d{6}$/.test(branch)) err('Bank branch code must be 6 digits')
      if (!holder) err('Bank account holder is missing')
      bankPairs.push(q('3241', acc), n('3242', branch))
      if (sarsText(B.bank_name, 50)) bankPairs.push(q('3243', sarsText(B.bank_name, 50)))
      bankPairs.push(q('3245', holder), n('3246', /^[123]$/.test(s(B.relationship)) ? s(B.relationship) : '1'))
    }

    const pairs: Pair[] = [
      q('3010', c.certificate_number), q('3015', isIrp5 ? 'IRP5' : 'IT3(a)'), q('3020', nature), n('3025', c.tax_year),
      ...(etiEmployer ? [q('3026', 'N')] : []),
      q('3030', surname), q('3040', firstNames), q('3050', initials),
      ...idPairs, n('3080', ymd(dob)), ...(taxNo ? [n('3100', taxNo)] : []),
      q('3263', s(D.sic7)), ...(email ? [q('3125', email)] : []),
      q('3136', contactPhone ?? ''), ...(cell ? [q('3138', cell)] : []),
      ...(workAddr.unit ? [q('3144', workAddr.unit)] : []), ...(workAddr.complex ? [q('3145', workAddr.complex)] : []), ...(workAddr.number ? [q('3146', workAddr.number)] : []),
      q('3147', workAddr.street), ...(workAddr.suburb ? [q('3148', workAddr.suburb)] : []), ...(workAddr.city ? [q('3149', workAddr.city)] : []),
      q('3150', workAddr.postal), q('3151', 'ZA'),
      ...(empNo ? [q('3160', empNo)] : []),
      n('3170', ymd(c.period_from)), n('3180', ymd(c.period_to)),
      ...(isIrp5 ? [q('3195', 'N')] : []),
      n('3200', payPeriods.toFixed(4)), n('3210', worked.toFixed(4)),
      ...(isIrp5 ? [q('3220', 'N')] : []),
      ...(home.unit ? [q('3211', home.unit)] : []), ...(home.complex ? [q('3212', home.complex)] : []), ...(home.number ? [q('3213', home.number)] : []),
      q('3214', home.street), ...(home.suburb ? [q('3215', home.suburb)] : []), ...(home.city ? [q('3216', home.city)] : []),
      ...(home.postal ? [q('3217', home.postal)] : []), q('3285', home.country),
      q('3279', 'N'), n('3288', 1),
      ...(directive ? [q('3230', directive)] : []),
      ...dirPairs,
      ...bankPairs,
      ...amt,
    ]
    lines.push(record(pairs))
  }

  if (!o.certificates.length) bad(company, 'No issued certificates for this tax year')
  lines.push(record([n('6010', o.certificates.length + 1), n('6030', (Math.round(amountTotal * 100) / 100).toFixed(2))]))
  return { text: problems.length ? null : lines.join('\r\n'), fileName, problems, notes, certificates: o.certificates.length }
}
