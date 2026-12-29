import { describe, expect, it } from 'vitest'
import { UIF_END_REASONS, employmentStatus, reasonLabel } from './employment-end'

describe('employment end', () => {
  it('offers only UIF codes for an actual end of employment', () => {
    expect(UIF_END_REASONS.map(r => r[0]).sort((a, b) => a - b)).toEqual([2, 3, 4, 5, 6, 7, 8, 10, 11, 12, 13, 14, 15, 16])
    expect(reasonLabel(6)).toBe('Resigned (UIF code 6)')
    expect(reasonLabel(9)).toBe('')
  })
  it('status from active flag and last day', () => {
    const t = '2026-12-29'
    expect(employmentStatus({ is_active: true, termination_date: null }, t)).toBe('active')
    expect(employmentStatus({ is_active: true, termination_date: '2027-01-31' }, t)).toBe('leaving')
    expect(employmentStatus({ is_active: true, termination_date: '2026-12-29' }, t)).toBe('left_still_active')
    expect(employmentStatus({ is_active: true, termination_date: '2026-12-28' }, t)).toBe('left_still_active')
    expect(employmentStatus({ is_active: false, termination_date: '2026-12-28' }, t)).toBe('inactive')
  })
})
