/**
 * Onboarding checklist (30 Dec 2026). Automatic checks are worked out from what KaiSync already holds; company items
 * (stored per company) are ticked by HR. Nothing here writes data.
 */
import { isFixedTerm } from '@/lib/contract-details'

export type OnboardingPerson = {
  id_number?: string | null; tax_number?: string | null; bank_account?: string | null; bank_branch_code?: string | null
  res_street?: string | null; res_suburb?: string | null; res_city?: string | null
  monthly_salary?: number | null; hourly_rate?: number | null; daily_rate?: number | null
  branch_id?: string | null; manager_id?: string | null; user_id?: string | null
  employment_type?: string | null; contract_end_date?: string | null
}
export type OnboardingCheck = { key: string; label: string; done: boolean; where: string }

const has = (v: unknown) => String(v ?? '').trim() !== ''
const ID_DOCS = new Set(['national_id', 'passport', 'id_document', 'ID Document'])

export const PERSON_COLS = 'id_number, tax_number, bank_account, bank_branch_code, res_street, res_suburb, res_city, monthly_salary, hourly_rate, daily_rate, branch_id, manager_id, user_id, employment_type, contract_end_date'

export function automaticChecks(p: OnboardingPerson, documentTypes: string[]): OnboardingCheck[] {
  const docs = new Set(documentTypes)
  const out: OnboardingCheck[] = [
    { key: 'id', label: 'ID or passport number', done: has(p.id_number), where: 'Edit profile' },
    { key: 'tax', label: 'Income tax number', done: has(p.tax_number), where: 'SARS details' },
    { key: 'bank', label: 'Bank details', done: has(p.bank_account) && has(p.bank_branch_code), where: 'Edit profile' },
    { key: 'address', label: 'Home address (for SARS)', done: has(p.res_street) && (has(p.res_suburb) || has(p.res_city)), where: 'SARS details' },
    { key: 'pay', label: 'Pay rate', done: Number(p.monthly_salary ?? 0) > 0 || Number(p.hourly_rate ?? 0) > 0 || Number(p.daily_rate ?? 0) > 0, where: 'Edit profile' },
    { key: 'branch', label: 'Branch', done: has(p.branch_id), where: 'Edit profile' },
    { key: 'manager', label: 'Manager', done: has(p.manager_id), where: 'Edit profile' },
    { key: 'contract_doc', label: 'Signed contract uploaded', done: docs.has('contract'), where: 'Documents' },
    { key: 'id_doc', label: 'Copy of ID or passport uploaded', done: [...docs].some(d => ID_DOCS.has(d)), where: 'Documents' },
  ]
  if (isFixedTerm(p)) out.push({ key: 'contract_end', label: 'Contract end date', done: has(p.contract_end_date), where: 'Edit profile' })
  out.push({ key: 'login', label: 'Has signed in to KaiSync (invite accepted)', done: has(p.user_id), where: 'Edit profile › Send Invite' })
  return out
}

export function onboardingProgress(checks: OnboardingCheck[], itemIds: string[], tickedIds: Set<string>): { done: number; total: number } {
  return { done: checks.filter(c => c.done).length + itemIds.filter(i => tickedIds.has(i)).length, total: checks.length + itemIds.length }
}
