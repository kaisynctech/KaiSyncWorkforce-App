import { afterEach, describe, expect, it, vi } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'
import { refreshPayslipFromAttendance } from './payroll'

// A tiny stand-in for the Supabase client: the employee row, the count of people before them, and the session.
function fakeClient(who: { is_active: boolean; termination_date: string | null } | null, before = 7) {
  const q: Record<string, unknown> = {}
  const chain = () => q
  Object.assign(q, {
    select: chain, eq: chain, or: chain,
    lt: () => Promise.resolve({ count: before, error: null }),
    maybeSingle: () => Promise.resolve({ data: who, error: null }),
  })
  return {
    from: () => q,
    auth: { getSession: () => Promise.resolve({ data: { session: { access_token: 't' } }, error: null }) },
  } as unknown as SupabaseClient
}

const pay = { employee_id: 'e-1', period_start: '2026-12-01', period_end: '2026-12-31' }

describe('refreshPayslipFromAttendance', () => {
  afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs() })

  it('leaves a payslip alone when the person left before the month (never refreshes the next person)', async () => {
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'https://x.supabase.co')
    const r = await refreshPayslipFromAttendance(fakeClient({ is_active: false, termination_date: '2026-11-30' }), 'c-1', pay)
    expect(r).toEqual({ ok: true, data: false })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('refreshes someone who left during the month, at their own place in the list', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ ok: true, updated: 1 }), { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'https://x.supabase.co')
    const r = await refreshPayslipFromAttendance(fakeClient({ is_active: false, termination_date: '2026-12-15' }, 7), 'c-1', pay)
    expect(fetchMock).toHaveBeenCalledOnce()
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toMatchObject({ action: 'generate', offset: 7, limit: 1 })
    expect(r.ok).toBe(true)
  })

  it('refreshes an active person', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ ok: true, updated: 1 }), { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'https://x.supabase.co')
    await refreshPayslipFromAttendance(fakeClient({ is_active: true, termination_date: null }, 3), 'c-1', pay)
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toMatchObject({ offset: 3 })
  })
})
