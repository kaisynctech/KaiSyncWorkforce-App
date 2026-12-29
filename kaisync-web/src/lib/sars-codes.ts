/**
 * SARS source codes for IRP5 / IT3(a), 2027 year of assessment (SARS PAYE BRS v25.3.0, Jun 2026, and
 * PAYE-AE-06-G06 rev 14). Which code each payslip line goes under, for every company.
 *
 * - Standard payslip lines have a fixed code (salary 3601, overtime 3607, bonus 3605, PAYE 4102, …).
 * - A few standard lines depend on the company (which retirement fund "Pension" is; what "Refund" and
 *   "Incentive pay" are). The company picks once.
 * - Custom lines HR types on a payslip are matched by their name: the company sets a code for each name once
 *   (Payroll › SARS). Until then KaiSync suggests one from the name, shown as "Suggested".
 */
import { SIC7_CODES } from '@/lib/sars-sic7'

export const NOT_ON_IRP5 = 'none'
export type SarsCodeChoice = string // 4-digit SARS code, or 'none'

export const INCOME_CODE_CHOICES: readonly (readonly [string, string])[] = [
  ['3601', '3601 Income (salary, wages)'],
  ['3605', '3605 Annual payment (bonus, leave pay)'],
  ['3606', '3606 Commission'],
  ['3607', '3607 Overtime'],
  ['3608', '3608 Arbitration award (taxable)'],
  ['3602', '3602 Non-taxable income'],
  ['3701', '3701 Travel allowance'],
  ['3704', '3704 Subsistence allowance (local)'],
  ['3713', '3713 Other allowance (taxable)'],
  ['3714', '3714 Other allowance (non-taxable)'],
  [NOT_ON_IRP5, 'Not on the IRP5 (costs paid back)'],
]

export const DEDUCTION_CODE_CHOICES: readonly (readonly [string, string])[] = [
  [NOT_ON_IRP5, 'Not on the IRP5 (loan, union, levy, other)'],
  ['4001', '4001 Pension fund'],
  ['4003', '4003 Provident fund'],
  ['4006', '4006 Retirement annuity'],
  ['4005', '4005 Medical aid'],
  ['4030', '4030 Donation (approved)'],
  ['4102', '4102 PAYE'],
  ['4141', '4141 UIF'],
]

export const RETIREMENT_FUND_CHOICES: readonly (readonly [string, string])[] = [
  ['4001', '4001 Pension fund'],
  ['4003', '4003 Provident fund'],
  ['4006', '4006 Retirement annuity'],
]

const INCOME_CODES = new Set(INCOME_CODE_CHOICES.map(([c]) => c))
const DEDUCTION_CODES = new Set(DEDUCTION_CODE_CHOICES.map(([c]) => c))
const FUND_CODES = new Set(RETIREMENT_FUND_CHOICES.map(([c]) => c))

/** Company SARS details for the e@syFile employer record (codes 2010–2082). Stored in payroll preferences. */
export type SarsDetails = {
  trading_name: string
  sic7: string
  contact_first_name: string
  contact_surname: string
  contact_phone: string
  contact_email: string
  unit_number: string
  complex: string
  street_number: string
  street: string
  suburb: string
  city: string
  postal_code: string
}

export const EMPTY_SARS_DETAILS: SarsDetails = {
  trading_name: '', sic7: '', contact_first_name: '', contact_surname: '', contact_phone: '', contact_email: '',
  unit_number: '', complex: '', street_number: '', street: '', suburb: '', city: '', postal_code: '',
}

/** Company choices: the retirement fund, two standard lines, and a code per custom line name. */
export type SarsCodeSettings = {
  pension: string
  incentive: string
  refund: string
  earnings: Record<string, string>
  deductions: Record<string, string>
}

export const DEFAULT_SARS_CODES: SarsCodeSettings = { pension: '4001', incentive: '3605', refund: '3601', earnings: {}, deductions: {} }

const str = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '')

export function parseSarsDetails(raw: unknown): SarsDetails {
  const r = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, unknown> : {}
  return {
    trading_name: str(r.trading_name, 90),
    sic7: /^\d{5}$/.test(str(r.sic7, 5)) ? str(r.sic7, 5) : '',
    contact_first_name: str(r.contact_first_name, 50),
    contact_surname: str(r.contact_surname, 50),
    contact_phone: str(r.contact_phone, 15),
    contact_email: str(r.contact_email, 70),
    unit_number: str(r.unit_number, 8),
    complex: str(r.complex, 26),
    street_number: str(r.street_number, 8),
    street: str(r.street, 26),
    suburb: str(r.suburb, 33),
    city: str(r.city, 21),
    postal_code: str(r.postal_code, 4),
  }
}

function codeMap(raw: unknown, allowed: Set<string>): Record<string, string> {
  const out: Record<string, string> = {}
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    const key = lineKey(k)
    if (key && typeof v === 'string' && allowed.has(v)) out[key] = v
  }
  return out
}

export function parseSarsCodes(raw: unknown): SarsCodeSettings {
  const r = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, unknown> : {}
  const pick = (v: unknown, allowed: Set<string>, d: string) => (typeof v === 'string' && allowed.has(v) ? v : d)
  return {
    pension: pick(r.pension, FUND_CODES, DEFAULT_SARS_CODES.pension),
    incentive: pick(r.incentive, INCOME_CODES, DEFAULT_SARS_CODES.incentive),
    refund: pick(r.refund, INCOME_CODES, DEFAULT_SARS_CODES.refund),
    earnings: codeMap(r.earnings, INCOME_CODES),
    deductions: codeMap(r.deductions, DEDUCTION_CODES),
  }
}

/** One key per custom line name: case, spaces and punctuation don't matter ("PAYE - Nov 2026" = "paye nov 2026"). */
export function lineKey(label: string): string {
  return label.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim().slice(0, 60)
}

/** A first guess from the line's name. HR confirms it on Payroll › SARS. */
export function suggestCode(side: 'earning' | 'deduction', label: string): string {
  const k = ` ${lineKey(label)} `
  const has = (...words: string[]) => words.some(w => k.includes(` ${w} `) || k.includes(` ${w}`))
  if (side === 'deduction') {
    if (has('paye', 'income tax', 'tax')) return '4102'
    if (has('uif')) return '4141'
    if (has('provident')) return '4003'
    if (has('retirement annuity', 'ra ')) return '4006'
    if (has('pension')) return '4001'
    if (has('medical', 'med aid', 'medical aid')) return '4005'
    if (has('donation')) return '4030'
    return NOT_ON_IRP5
  }
  if (has('reimburs', 'refund of costs', 'petty cash')) return NOT_ON_IRP5
  if (has('bonus', 'leave pay', 'leave encash', '13th cheque', 'thirteenth')) return '3605'
  if (has('commission')) return '3606'
  if (has('overtime')) return '3607'
  if (has('travel allowance', 'car allowance')) return '3701'
  if (has('subsistence')) return '3704'
  if (has('allowance')) return '3713'
  return '3601'
}

export type LineCode = { code: string; confirmed: boolean }

export function codeForCustomLine(side: 'earning' | 'deduction', label: string, codes: SarsCodeSettings): LineCode {
  const saved = (side === 'earning' ? codes.earnings : codes.deductions)[lineKey(label)]
  return saved ? { code: saved, confirmed: true } : { code: suggestCode(side, label), confirmed: false }
}

/** Standard payslip lines and where they go on the IRP5. `choice` lines follow the company's pick. */
export type StandardLine = { key: string; label: string; side: 'earning' | 'deduction' | 'tax'; code: string; note: string; choice?: 'pension' | 'incentive' | 'refund' }

export function standardLines(codes: SarsCodeSettings): StandardLine[] {
  return [
    { key: 'regular', label: 'Salary / wages', side: 'earning', code: '3601', note: 'Less unpaid leave.' },
    { key: 'overtime', label: 'Overtime', side: 'earning', code: '3607', note: 'Clocked overtime.' },
    { key: 'sunday_holiday', label: 'Sunday / public holiday pay', side: 'earning', code: '3601', note: 'Paid inside the Overtime line; reported as income, not overtime.' },
    { key: 'bonus', label: 'Bonus', side: 'earning', code: '3605', note: 'Annual payment.' },
    { key: 'incentive', label: 'Incentive pay', side: 'earning', code: codes.incentive, note: 'Your choice.', choice: 'incentive' },
    { key: 'refund', label: 'Refund', side: 'earning', code: codes.refund, note: 'Your choice. Payroll taxes it with pay.', choice: 'refund' },
    { key: 'commission', label: 'Commission', side: 'earning', code: '3606', note: 'From quotes or typed.' },
    { key: 'travel_allowance', label: 'Travel allowance', side: 'earning', code: '3701', note: '80% or 20% taxed.' },
    { key: 'taxable_allowance', label: 'Allowances (taxed)', side: 'earning', code: '3713', note: 'E.g. cellphone, tools.' },
    { key: 'subsistence', label: 'Subsistence', side: 'earning', code: '3704', note: '3714 when within the SARS daily amounts.' },
    { key: 'claims_km', label: 'Travel claims (km)', side: 'earning', code: '3702', note: '3703 when within the SARS rate and no travel allowance; the part above the rate goes under 3722.' },
    { key: 'reimbursement', label: 'Costs paid back', side: 'earning', code: NOT_ON_IRP5, note: 'Not on the IRP5.' },
    { key: 'emp_medical_aid', label: 'Medical aid', side: 'deduction', code: '4005', note: 'Employee contribution.' },
    { key: 'emp_pension', label: 'Pension', side: 'deduction', code: codes.pension, note: 'Your fund type.', choice: 'pension' },
    { key: 'emp_union', label: 'Union', side: 'deduction', code: NOT_ON_IRP5, note: 'Not on the IRP5.' },
    { key: 'meibc', label: 'MEIBC levies', side: 'deduction', code: NOT_ON_IRP5, note: 'Employee levies are not on the IRP5.' },
    { key: 'loan', label: 'Loan deduction', side: 'deduction', code: NOT_ON_IRP5, note: 'Not on the IRP5.' },
    { key: 'paye', label: 'PAYE', side: 'tax', code: '4102', note: '' },
    { key: 'uif', label: 'UIF (employee + company)', side: 'tax', code: '4141', note: '' },
    { key: 'sdl', label: 'SDL', side: 'tax', code: '4142', note: 'When registered for SDL.' },
    { key: 'eti', label: 'ETI', side: 'tax', code: '4118', note: 'When claiming ETI.' },
    { key: 'medical_credit', label: 'Medical tax credit', side: 'tax', code: '4116', note: 'Used in PAYE.' },
  ]
}

export function codeLabel(code: string): string {
  if (code === NOT_ON_IRP5) return 'Not on the IRP5'
  const all = [...INCOME_CODE_CHOICES, ...DEDUCTION_CODE_CHOICES]
  const hit = all.find(([c]) => c === code)
  if (hit) return hit[1]
  const fixed: Record<string, string> = { '3702': '3702 Travel claims', '4116': '4116 Medical tax credit', '4118': '4118 ETI', '4142': '4142 SDL' }
  return fixed[code] ?? code
}

/** What is still missing in the company SARS details (empty list = complete). Rules from BRS codes 2010–2082. */
export function sarsDetailsIssues(d: SarsDetails, companyName: string): string[] {
  const out: string[] = []
  if (!(d.trading_name || companyName).trim()) out.push('Trading name')
  if (!SIC7_CODES.some(([c]) => c === d.sic7)) out.push('Industry (SIC7 code)')
  if (!d.contact_first_name) out.push('Contact first name')
  if (!d.contact_surname) out.push('Contact surname')
  if (!/^[0-9+ ()-]{9,15}$/.test(d.contact_phone) || (d.contact_phone.match(/\d/g)?.length ?? 0) < 9) out.push('Contact phone number')
  if (d.contact_email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(d.contact_email)) out.push('Contact email')
  if (!d.street) out.push('Street / farm name')
  if (!d.suburb && !d.city) out.push('Suburb or city')
  if (!/^\d{4}$/.test(d.postal_code) || d.postal_code === '0000') out.push('Postal code (4 digits)')
  return out
}
