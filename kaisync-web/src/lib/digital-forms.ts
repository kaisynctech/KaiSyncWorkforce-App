/**
 * Digital forms built from a company's paper forms: the Daily PPE check (done after clock-in,
 * verified by the supervisor) and the Toolbox talk register (attendees sign, MD signs off).
 * Shapes match the functions in migration 20261208090000_digital_forms.
 */
import { createClient } from '@/lib/supabase/client'

export type Answer = 'yes' | 'no' | 'na'

export type CheckItem = { key: string; label: string; short?: string; fail_on?: Answer | null }
export type CheckSection = { key: string; title: string; hint?: string; answers: Answer[]; fail_on?: Answer | null; items: CheckItem[] }
export type VerifyItem = { key: string; label: string }

export type DailyCheckConfig = {
  doc_title?: string
  purpose?: string
  sections: CheckSection[]
  declaration?: string
  verify: VerifyItem[]
  note?: string
  footer?: string
}

export type RegisterConfig = {
  doc_title?: string
  signoff_title?: string
  signoff_name?: string
}

export type Prefill = {
  employee_id: string
  name: string
  number: string | null
  site: string | null
  job_title: string | null
  supervisor: string | null
  supervisor_id: string | null
}

export type FormStatus = 'submitted' | 'to_verify' | 'cleared' | 'not_cleared' | 'open' | 'to_sign' | 'signed'

export type DailyToday = {
  template_id: string
  name: string
  config: DailyCheckConfig
  day: string
  clocked_in_at: string | null
  prefill: Prefill
  submission_id: string | null
  status: FormStatus | null
  failed_items: string[]
  submitted_at: string | null
}

export type Verification = {
  answers: Record<string, 'yes' | 'no'>
  comment: string | null
  signature: string
  name: string | null
  at: string
}

export type Attendee = {
  key: string
  employee_id?: string
  name: string
  manual?: boolean
  id_number?: string | null
  phone?: string | null
  signature?: string
  signed_at?: string
  signed_on?: 'presenter' | 'own'
}

export type Signoff = { title: string; name: string; signed_by: string | null; signature: string; at: string }

export type FormRecord = {
  id: string
  template_id: string
  kind: 'form' | 'daily_check' | 'register'
  name: string
  config: DailyCheckConfig & RegisterConfig
  form_date: string
  status: FormStatus
  submitted_by: string
  submitted_at: string
  failed_items: string[]
  verification: Verification | null
  signoff: Signoff | null
  data: {
    employee?: Prefill
    answers?: Record<string, Answer>
    signature?: string
    clocked_in_at?: string | null
    topic?: string
    site?: string
    presenter?: string
    presenter_id?: string
    attendees?: Attendee[]
  }
}

export type TeamRow = {
  employee_id: string
  name: string
  number: string | null
  clocked_in_at: string | null
  submission_id: string | null
  status: FormStatus | null
  submitted_at: string | null
  failed_items: string[]
}

export type FormsHome = {
  day: string
  me: Prefill | null
  daily: DailyToday | null
  register_template_id: string | null
  to_sign: { id: string; topic: string; presenter: string; site: string }[]
  my_talks: { id: string; topic: string; site: string; status: FormStatus; form_date: string; people: number; signed: number }[]
  team_total: number
  team_to_verify: number
}

export type WorkerIds = { companyId: string | null; employeeId: string | null; token: string | null }

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export const formsRpc = <T = unknown>(fn: string, args: Record<string, unknown>) => (createClient().rpc as any)(fn, args) as Promise<{ data: T | null; error: { message: string } | null }>

export function workerArgs(ids: WorkerIds) {
  return { p_company_id: ids.companyId, p_employee_id: ids.employeeId, p_session_token: ids.token }
}

/** Short, friendly error text from the database. */
export function formError(e: { message?: string } | null | undefined): string {
  const m = (e?.message ?? '').trim()
  if (!m) return 'Something went wrong. Please try again.'
  if (m.includes('NOT_ALLOWED') || m.includes('UNAUTHORIZED')) return 'You are not allowed to do this.'
  return m.replace(/^ERROR:\s*/, '')
}

export const ANSWER_LABEL: Record<Answer, string> = { yes: 'Yes', no: 'No', na: 'N/A' }

export function timeOf(iso: string | null | undefined): string {
  if (!iso) return '—'
  return new Date(iso).toLocaleTimeString('en-ZA', { hour: '2-digit', minute: '2-digit', hour12: false })
}

export function dayLabel(d: string | null | undefined): string {
  if (!d) return '—'
  return new Date(`${d.slice(0, 10)}T12:00:00`).toLocaleDateString('en-ZA', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' })
}

export function allItems(cfg: DailyCheckConfig): { section: CheckSection; item: CheckItem }[] {
  return (cfg.sections ?? []).flatMap(section => section.items.map(item => ({ section, item })))
}

/** Same rule as the database: an answer equal to the item's (or section's) fail_on is a failed item. */
export function isFailed(section: CheckSection, item: CheckItem, a: Answer | undefined): boolean {
  if (!a) return false
  const fail = 'fail_on' in item ? item.fail_on : section.fail_on
  return fail != null && a === fail
}

export const STATUS_TEXT: Record<FormStatus, string> = {
  submitted: 'Submitted',
  to_verify: 'To verify',
  cleared: 'Cleared to work',
  not_cleared: 'Not cleared',
  open: 'Signing',
  to_sign: 'To sign off',
  signed: 'Signed off',
}

export const STATUS_TONE: Record<FormStatus, string> = {
  submitted: 'bg-slate-100 text-slate-700',
  to_verify: 'bg-amber-100 text-amber-800',
  cleared: 'bg-emerald-100 text-emerald-800',
  not_cleared: 'bg-red-100 text-red-700',
  open: 'bg-blue-100 text-blue-800',
  to_sign: 'bg-amber-100 text-amber-800',
  signed: 'bg-emerald-100 text-emerald-800',
}

/** "Remind me in 10 minutes" on the PPE prompt, kept on this phone. */
const SNOOZE_KEY = 'kaisync-ppe-snooze'
export function snoozedUntil(day: string): number {
  try {
    const raw = localStorage.getItem(SNOOZE_KEY)
    if (!raw) return 0
    const v = JSON.parse(raw) as { day: string; until: number }
    return v.day === day ? v.until : 0
  } catch { return 0 }
}
export function snooze(day: string, minutes: number) {
  try { localStorage.setItem(SNOOZE_KEY, JSON.stringify({ day, until: Date.now() + minutes * 60_000 })) } catch { /* private mode */ }
}
