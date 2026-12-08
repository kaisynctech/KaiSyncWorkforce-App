'use client'

import Link from 'next/link'
import { useCallback, useEffect, useState } from 'react'
import { formsRpc, snooze, snoozedUntil, timeOf, workerArgs, type DailyToday, type WorkerIds } from '@/lib/digital-forms'

/**
 * Shown on the worker's home screen once they have clocked in and have not done today's PPE check.
 * Never blocks clocking in. "Remind me in 10 minutes" hides it on this phone for 10 minutes.
 */
export function DailyCheckPrompt({ ids, ready, version }: {
  ids: () => WorkerIds
  ready: boolean
  /** Changes when they clock in, so the check is looked up again. */
  version: string
}) {
  const [today, setToday] = useState<DailyToday | null>(null)
  const [nowMs, setNowMs] = useState(() => Date.now())

  const load = useCallback(async () => {
    const w = ids()
    if (!w.companyId || !w.employeeId) return
    const { data } = await formsRpc<DailyToday>('employee_daily_check_today', workerArgs(w))
    setToday(data && typeof data === 'object' ? data : null)
  }, [ids])

  // eslint-disable-next-line react-hooks/set-state-in-effect -- load on ready (same as other portal screens)
  useEffect(() => { if (ready) void load() }, [ready, version, load])

  // Come back after a snooze, and recheck when the app comes back to the front.
  useEffect(() => {
    const t = window.setInterval(() => setNowMs(Date.now()), 30_000)
    const onShow = () => { if (document.visibilityState === 'visible' && ready) void load() }
    document.addEventListener('visibilitychange', onShow)
    return () => { window.clearInterval(t); document.removeEventListener('visibilitychange', onShow) }
  }, [load, ready])

  if (!today || !today.clocked_in_at || today.submission_id) return null
  if (today.config && (today.config as { prompt_after_clock_in?: boolean }).prompt_after_clock_in === false) return null
  if (snoozedUntil(today.day) > nowMs) return null

  return (
    <div className="rounded-xl border border-amber-300 bg-amber-50 px-4 py-3">
      <div className="flex items-start gap-3">
        <span className="material-icons-outlined mt-0.5 text-[22px] text-amber-700">health_and_safety</span>
        <div className="min-w-0 flex-1">
          <p className="text-[14px] font-semibold text-slate-900">Daily PPE check</p>
          <p className="mt-0.5 text-[12.5px] text-slate-700">
            You clocked in at {timeOf(today.clocked_in_at)}. Please check your PPE before you start work. It takes about a minute.
          </p>
          <div className="mt-2.5 flex flex-wrap items-center gap-2">
            <Link href="/dashboard/employee/forms/ppe" className="inline-flex h-9 items-center rounded-lg bg-[#1E3A5F] px-3.5 text-[13px] font-semibold text-white">
              Start PPE check
            </Link>
            <button type="button" onClick={() => { snooze(today.day, 10); setNowMs(Date.now()) }}
              className="h-9 rounded-lg border border-amber-300 bg-white px-3 text-[13px] font-medium text-slate-700">
              Remind me in 10 minutes
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}
