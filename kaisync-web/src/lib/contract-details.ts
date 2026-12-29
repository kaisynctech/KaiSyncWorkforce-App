/**
 * Contract details (29 Dec 2026): fixed-term end date, probation end, notice period, and the warnings HR needs.
 * - BCEA s37(1) minimum notice: 1 week if employed 6 months or less; 2 weeks if more than 6 months but not more than
 *   1 year; 4 weeks if more than 1 year, or a domestic / farm worker employed more than 6 months.
 * - LRA s198B: a fixed-term contract longer than 3 months for someone earning at or below the BCEA earnings
 *   threshold is deemed permanent unless there is a justifiable reason for the fixed term.
 */
import { bceaThresholdOn } from '@/lib/payroll/sunday-holiday'

export type ContractPerson = {
  employment_type?: string | null; employment_date?: string | null; is_active?: boolean | null; termination_date?: string | null
  contract_end_date?: string | null; fixed_term_reason?: string | null; probation_end_date?: string | null; notice_weeks?: number | null
  monthly_salary?: number | null; hourly_rate?: number | null; daily_rate?: number | null; daily_hours?: number | null; work_days_weekly?: number | null
  pay_by_hour?: boolean | null; pay_basis?: string | null; eti_domestic_worker?: boolean | null
}
export type ContractWarning = { level: 'bad' | 'warn'; kind: 'no_end' | 'ended' | 'ending' | 's198b' | 'probation' | 'notice'; text: string }

const DAY = 86_400_000
const toDate = (d: string) => new Date(`${d.slice(0, 10)}T00:00:00Z`)
const daysBetween = (a: string, b: string) => Math.round((toDate(b).getTime() - toDate(a).getTime()) / DAY)
const addMonths = (d: string, n: number) => { const x = toDate(d); x.setUTCMonth(x.getUTCMonth() + n); return x.toISOString().slice(0, 10) }
const fmt = (d: string) => toDate(d).toLocaleDateString('en-ZA', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' })
const R = (v: number) => `R${v.toLocaleString('en-ZA', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`

export const isFixedTerm = (p: Pick<ContractPerson, 'employment_type'>) => /contract|fixed/i.test(String(p.employment_type ?? ''))

/** BCEA s37(1) minimum notice in weeks on a date. */
export function bceaNoticeWeeks(employmentDate: string | null | undefined, on: string, domesticOrFarm = false): number {
  if (!employmentDate) return 1
  if (on <= addMonths(employmentDate, 6)) return 1
  if (domesticOrFarm) return 4
  return on <= addMonths(employmentDate, 12) ? 2 : 4
}

/** Regular yearly earnings for the threshold test (rough: rates × usual days). */
export function annualEarnings(p: ContractPerson): number {
  const days = Number(p.work_days_weekly ?? 5) || 5
  if (p.pay_by_hour) {
    if (p.pay_basis === 'daily') return Number(p.daily_rate ?? 0) * days * 52
    return Number(p.hourly_rate ?? 0) * (Number(p.daily_hours ?? 8) || 8) * days * 52
  }
  return Number(p.monthly_salary ?? 0) * 12
}

export function contractWarnings(p: ContractPerson, today: string): ContractWarning[] {
  const out: ContractWarning[] = []
  const leaving = !!p.termination_date
  if (p.is_active === false) return out
  const end = p.contract_end_date
  if (isFixedTerm(p) && !end && !leaving) out.push({ level: 'warn', kind: 'no_end', text: 'Fixed-term contract with no end date. Add the contract end date.' })
  if (end && !leaving) {
    const left = daysBetween(today, end)
    if (left < 0) out.push({ level: 'bad', kind: 'ended', text: `Contract ended on ${fmt(end)} but they are still active. Renew it (new end date) or end their employment (reason: contract expired).` })
    else if (left <= 30) out.push({ level: 'warn', kind: 'ending', text: `Contract ends on ${fmt(end)} (in ${left} day${left === 1 ? '' : 's'}). Renew it or plan the end.` })
  }
  if (end && p.employment_date && !p.fixed_term_reason && end > addMonths(p.employment_date, 3)) {
    const threshold = bceaThresholdOn(today), earns = annualEarnings(p)
    if (earns > 0 && earns <= threshold) out.push({ level: 'warn', kind: 's198b', text: `Fixed term longer than 3 months for someone earning ${R(earns)} a year (BCEA threshold ${R(threshold)}): they count as permanent unless there is a justifiable reason (LRA s198B). Add the reason for the fixed term.` })
  }
  if (p.probation_end_date && !leaving) {
    const left = daysBetween(today, p.probation_end_date)
    if (left >= 0 && left <= 14) out.push({ level: 'warn', kind: 'probation', text: `Probation ends on ${fmt(p.probation_end_date)} (in ${left} day${left === 1 ? '' : 's'}). Confirm the appointment or act before then.` })
  }
  if (p.notice_weeks) {
    const min = bceaNoticeWeeks(p.employment_date, today, !!p.eti_domestic_worker)
    if (p.notice_weeks < min) out.push({ level: 'warn', kind: 'notice', text: `Notice of ${p.notice_weeks} week${p.notice_weeks === 1 ? '' : 's'} is less than the BCEA minimum of ${min} weeks (only a collective agreement may reduce 4 weeks to 2).` })
  }
  return out
}
