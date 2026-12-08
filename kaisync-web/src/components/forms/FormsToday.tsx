'use client'

import Link from 'next/link'
import { useEffect, useState } from 'react'
import { StatusPill } from '@/components/forms/FormBits'
import { useWorker } from '@/components/forms/useWorker'
import { dayLabel, formsRpc, timeOf, workerArgs, type FormsHome } from '@/lib/digital-forms'

/** Top of the worker's Forms screen: today's PPE check, talks to sign, talks they run, team to verify. */
export function FormsToday() {
  const { ids, ready } = useWorker(true)
  const [home, setHome] = useState<FormsHome | null>(null)

  useEffect(() => {
    if (!ready) return
    void (async () => {
      const { data } = await formsRpc<FormsHome>('employee_forms_home', workerArgs(ids()))
      setHome(data && typeof data === 'object' ? data : null)
    })()
  }, [ready, ids])

  if (!home || (!home.daily && !home.register_template_id)) return null
  const d = home.daily
  const row = 'flex items-center justify-between gap-3 px-3.5 py-2.5'

  return (
    <div>
      <p className="section-label mb-3">Today · {dayLabel(home.day)}</p>
      <div className="divide-y divide-slate-100 overflow-hidden rounded-xl border border-slate-200 bg-white">
        {d && (
          <Link href="/dashboard/employee/forms/ppe" className={row}>
            <span className="min-w-0">
              <span className="block text-[13px] font-semibold text-slate-900">{d.name}</span>
              <span className="block text-[11.5px] text-slate-500">
                {d.submission_id ? `Done at ${timeOf(d.submitted_at)}${d.failed_items.length ? ` · No: ${d.failed_items.join(', ')}` : ''}`
                  : d.clocked_in_at ? `You clocked in at ${timeOf(d.clocked_in_at)}` : 'Do it after you clock in'}
              </span>
            </span>
            {d.submission_id ? <StatusPill status={d.status} /> : <span className="shrink-0 rounded-md bg-[#1E3A5F] px-2.5 py-1 text-[11.5px] font-semibold text-white">Start</span>}
          </Link>
        )}
        {home.to_sign.map(t => (
          <Link key={t.id} href={`/dashboard/employee/forms/talk/${t.id}`} className={row}>
            <span className="min-w-0">
              <span className="block text-[13px] font-semibold text-slate-900">Toolbox talk: {t.topic}</span>
              <span className="block text-[11.5px] text-slate-500">{t.presenter} · {t.site}</span>
            </span>
            <span className="shrink-0 rounded-md bg-amber-500 px-2.5 py-1 text-[11.5px] font-semibold text-white">Sign</span>
          </Link>
        ))}
        {home.team_total > 0 && (
          <Link href="/dashboard/employee/forms/verify" className={row}>
            <span className="min-w-0">
              <span className="block text-[13px] font-semibold text-slate-900">PPE checks · my team</span>
              <span className="block text-[11.5px] text-slate-500">{home.team_total} people report to you</span>
            </span>
            <span className={`shrink-0 rounded-md px-2.5 py-1 text-[11.5px] font-semibold ${home.team_to_verify ? 'bg-amber-500 text-white' : 'bg-slate-100 text-slate-600'}`}>
              {home.team_to_verify ? `${home.team_to_verify} to verify` : 'Open'}
            </span>
          </Link>
        )}
        {home.my_talks.map(t => (
          <Link key={t.id} href={`/dashboard/employee/forms/talk/${t.id}`} className={row}>
            <span className="min-w-0">
              <span className="block text-[13px] font-semibold text-slate-900">My talk: {t.topic}</span>
              <span className="block text-[11.5px] text-slate-500">{dayLabel(t.form_date)} · {t.signed} of {t.people} signed</span>
            </span>
            <StatusPill status={t.status} />
          </Link>
        ))}
        {home.register_template_id && (
          <Link href="/dashboard/employee/forms/talk" className={row}>
            <span className="text-[13px] font-semibold text-[#1E3A5F]">+ Run a toolbox talk</span>
            <span className="material-icons-outlined text-[18px] text-slate-400">chevron_right</span>
          </Link>
        )}
      </div>
    </div>
  )
}
