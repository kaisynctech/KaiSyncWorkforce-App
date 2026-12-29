import { beforeEach, describe, expect, it, vi } from 'vitest'

const rpc = vi.fn()
vi.mock('@/lib/supabase/client', () => ({ createClient: () => ({ rpc }) }))

import { loadClockRequired } from './ClockReminders'

const ids = (employeeId: string) => () => ({ companyId: 'c1', employeeId, token: 't' })

describe('clock reminders only for people required to clock in', () => {
  beforeEach(() => { rpc.mockReset() })
  it('asks the server once per person and remembers the answer', async () => {
    rpc.mockResolvedValue({ data: false, error: null })
    expect(await loadClockRequired(ids('not-required'))).toBe(false)
    expect(await loadClockRequired(ids('not-required'))).toBe(false)
    expect(rpc).toHaveBeenCalledTimes(1)
    expect(rpc).toHaveBeenCalledWith('employee_clock_required', { p_company_id: 'c1', p_employee_id: 'not-required', p_session_token: 't' })
  })
  it('required people keep reminders', async () => {
    rpc.mockResolvedValue({ data: true, error: null })
    expect(await loadClockRequired(ids('required'))).toBe(true)
  })
  it('treats everyone as required when the server says no such check (as before)', async () => {
    rpc.mockResolvedValue({ data: null, error: { message: 'function does not exist' } })
    expect(await loadClockRequired(ids('unknown-1'))).toBe(true)
  })
  it('treats everyone as required when the phone is offline (as before)', async () => {
    rpc.mockImplementation(() => Promise.reject(new Error('offline')))
    expect(await loadClockRequired(ids('unknown-2'))).toBe(true)
  })
})
