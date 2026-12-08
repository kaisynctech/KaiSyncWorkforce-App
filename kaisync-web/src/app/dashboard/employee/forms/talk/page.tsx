'use client'

import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useEffect, useState } from 'react'
import { useEmployeeModuleGate } from '@/lib/employee-module-gate'
import { useWorker } from '@/components/forms/useWorker'
import { AutoField, Card, ErrorLine, PrimaryButton } from '@/components/forms/FormBits'
import { dayLabel, formError, formsRpc, workerArgs, type FormsHome } from '@/lib/digital-forms'

/** Presenter starts a toolbox talk: topic and site; date and presenter are filled in. */
export default function NewTalkPage() {
  const allowed = useEmployeeModuleGate('paperless')
  const { ids, ready } = useWorker(allowed === true)
  const router = useRouter()
  const [home, setHome] = useState<FormsHome | null>(null)
  const [topic, setTopic] = useState('')
  const [site, setSite] = useState('')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)

  useEffect(() => {
    if (!ready) return
    void (async () => {
      const { data, error } = await formsRpc<FormsHome>('employee_forms_home', workerArgs(ids()))
      if (error) setErr(formError(error))
      setHome(data)
      setSite(s => s || data?.me?.site || '')
    })()
  }, [ready, ids])

  async function start() {
    if (!home?.register_template_id) return
    setBusy(true)
    setErr(null)
    const { data, error } = await formsRpc<string>('employee_register_start', {
      ...workerArgs(ids()), p_template_id: home.register_template_id, p_topic: topic, p_site: site,
    })
    setBusy(false)
    if (error || !data) { setErr(formError(error)); return }
    router.replace(`/dashboard/employee/forms/talk/${data}`)
  }

  if (allowed === false) return null
  return (
    <div className="flex h-full flex-col">
      <div className="flex shrink-0 items-center gap-2 border-b border-slate-200 bg-white px-4 py-3">
        <Link href="/dashboard/employee/forms" className="material-icons-outlined text-[22px] text-slate-500" aria-label="Back">arrow_back</Link>
        <h1 className="flex-1 text-[16px] font-semibold text-slate-900">New toolbox talk</h1>
      </div>
      <div className="mx-auto w-full max-w-lg space-y-3 p-4">
        {!home ? <p className="text-[13px] text-slate-500">{err ?? 'Loading…'}</p> : !home.register_template_id ? (
          <Card><p className="text-[13px] text-slate-600">There is no toolbox talk register set up for your company.</p></Card>
        ) : (
          <>
            <Card title="Toolbox talk">
              <label className="block text-[12px] text-slate-500">Topic
                <input value={topic} onChange={e => setTopic(e.target.value)} placeholder="e.g. Working at heights" autoFocus
                  className="mt-1 h-10 w-full rounded-lg border border-slate-300 px-2.5 text-[14px] text-slate-900" />
              </label>
              <label className="mt-2 block text-[12px] text-slate-500">Site
                <input value={site} onChange={e => setSite(e.target.value)}
                  className="mt-1 h-10 w-full rounded-lg border border-slate-300 px-2.5 text-[14px] text-slate-900" />
              </label>
              <div className="mt-2">
                <AutoField label="Date" value={dayLabel(home.day)} />
                <AutoField label="Presented by" value={home.me?.name} />
              </div>
            </Card>
            <ErrorLine text={err} />
            <PrimaryButton disabled={busy || topic.trim().length < 2} onClick={() => void start()}>{busy ? 'Starting…' : 'Start and add attendees'}</PrimaryButton>
          </>
        )}
      </div>
    </div>
  )
}
