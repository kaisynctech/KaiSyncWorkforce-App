/**
 * Ending employment (29 Dec 2026). Reasons are the UIF UI-19 "reason for termination" codes for an actual end of
 * employment. Codes 9, 17, 18 and 19 (maternity / adoption, reduced working time, commissioning parental, parental)
 * and long-term illness leave are temporary absences: the person stays employed, so they are not offered here.
 */
export const UIF_END_REASONS: readonly (readonly [number, string])[] = [
  [6, 'Resigned'], [4, 'Dismissed'], [5, 'Contract expired'], [11, 'Retrenched / staff reduction'], [3, 'Retired'],
  [2, 'Deceased'], [7, 'Constructive dismissal'], [8, 'Insolvency / liquidation'], [10, 'Illness / medically boarded'],
  [12, 'Transfer to another branch'], [13, 'Absconded'], [14, 'Business closed'], [15, 'Death of domestic employer'],
  [16, 'Voluntary severance package'],
]
export const reasonLabel = (code: number | null | undefined) => {
  const r = UIF_END_REASONS.find(([c]) => c === code)
  return r ? `${r[1]} (UIF code ${r[0]})` : ''
}

export type EmploymentStatus = 'active' | 'leaving' | 'left_still_active' | 'inactive'

/** active · leaving (last day after today) · left_still_active (last day is today or passed: switch them off) · inactive. */
export function employmentStatus(e: { is_active: boolean | null; termination_date?: string | null }, today: string): EmploymentStatus {
  if (!e.is_active) return 'inactive'
  if (!e.termination_date) return 'active'
  return e.termination_date > today ? 'leaving' : 'left_still_active'
}

export const END_ERRORS: Record<string, string> = {
  NOT_ALLOWED: 'Only HR or the owner can do this.', NOT_FOUND: 'Person not found.', BAD_REASON: 'Choose the reason.',
  BAD_DATE: 'Check the date (not more than a year ahead).', BEFORE_START: 'The last day is before their start date.',
  NOT_ENDED: 'This person is active and has no last day.', START_BEFORE_LAST_DAY: 'The new start date must be after their last day.',
  INSUFFICIENT_ROLE: 'Only HR or the owner can do this.', PLAN_LIMIT: 'Your plan\'s employee limit is reached.',
}
export const endErrorText = (m: string) => { const k = Object.keys(END_ERRORS).find(x => m.includes(x)); return k ? END_ERRORS[k] : m }
