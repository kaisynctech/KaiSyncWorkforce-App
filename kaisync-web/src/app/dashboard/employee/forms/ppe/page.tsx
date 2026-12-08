'use client'

import Link from 'next/link'
import { useEffect, useMemo, useState } from 'react'
import { useEmployeeModuleGate } from '@/lib/employee-module-gate'
import { SignaturePad } from '@/components/SignaturePad'
import { AnswerButtons, AutoField, Card, ErrorLine, PrimaryButton, StatusPill } from '@/components/forms/FormBits'
import { useWorker } from '@/components/forms/useWorker'
import {
  allItems, dayLabel, formError, formsRpc, isFailed, timeOf, workerArgs,
  type Answer, type DailyToday,
} from '@/lib/digital-forms'

export default function PpeCheckPage() {
  const allowed = useEmployeeModuleGate('paperless')
  const { ids, ready, missing } = useWorker(allowed === true)
  const [today, setToday] = useState<DailyToday | null>(null)
  const [loading, setLoading] = useState(true)
  const [step, setStep] = useState<1 | 2 | 3>(1)
  const [answers, setAnswers] = useState<Record<string, Answer>>({})
  const [signature, setSignature] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const [result, setResult] = useState<string[] | null>(null)
  const [now, setNow] = useState(() => new Date().toISOString())

  useEffect(() => {
    if (!ready) return
    void (async () => {
      const { data, error } = await formsRpc<DailyToday>('employee_daily_check_today', workerArgs(ids()))
      if (error) setErr(formError(error))
      setToday(data && typeof data === 'object' ? data : null)
      setLoading(false)
    })()
  }, [ready, ids])

  useEffect(() => { const t = setInterval(() => setNow(new Date().toISOString()), 20_000); return () => clearInterval(t) }, [])

  const items = useMemo(() => (today ? allItems(today.config) : []), [today])
  const unanswered = items.filter(({ item }) => !answers[item.key]).length
  const failed = items.filter(({ section, item }) => isFailed(section, item, answers[item.key])).map(({ item }) => item.short ?? item.label)

  async function submit() {
    if (!today || !signature) return
    setBusy(true)
    setErr(null)
    const { data, error } = await formsRpc<{ id: string; failed_items: string[] }>('employee_submit_daily_check', {
      ...workerArgs(ids()), p_template_id: today.template_id, p_answers: answers, p_signature: signature,
    })
    setBusy(false)
    if (error) { setErr(formError(error)); return }
    setResult(data?.failed_items ?? [])
    setStep(3)
  }

  if (allowed === false) return null
  if (allowed === null || (!missing && loading)) return <div className="flex h-64 items-center justify-center text-[14px] text-slate-500">Loading…</div>

  const header = (
    <div className="flex shrink-0 items-center gap-2 border-b border-slate-200 bg-white px-4 py-3">
      <Link href="/dashboard/employee/forms" className="material-icons-outlined text-[22px] text-slate-500" aria-label="Back">arrow_back</Link>
      <h1 className="flex-1 text-[16px] font-semibold text-slate-900">{today?.name ?? 'Daily PPE check'}</h1>
      {today && !today.submission_id && step < 3 && <span className="text-[12px] text-slate-500">{step} of 2</span>}
    </div>
  )

  if (!today) {
    return (
      <div className="flex h-full flex-col">{header}
        <div className="p-4"><Card><p className="text-[13px] text-slate-600">{err ?? 'There is no daily PPE check set up for your company.'}</p></Card></div>
      </div>
    )
  }

  // Already done today (or just submitted).
  if (today.submission_id || step === 3) {
    const f = result ?? today.failed_items ?? []
    return (
      <div className="flex h-full flex-col">{header}
        <div className="mx-auto w-full max-w-lg space-y-3 p-4">
          <Card>
            <div className="flex items-start gap-3">
              <span className={`material-icons-outlined text-[28px] ${f.length ? 'text-red-600' : 'text-emerald-600'}`}>{f.length ? 'report' : 'task_alt'}</span>
              <div className="min-w-0 flex-1">
                <p className="text-[14px] font-semibold text-slate-900">PPE check done for {dayLabel(today.day)}</p>
                <p className="mt-0.5 text-[12.5px] text-slate-600">Submitted at {timeOf(today.submitted_at ?? now)}.</p>
                {f.length > 0 ? (
                  <p className="mt-2 rounded-lg border border-red-200 bg-red-50 px-2.5 py-2 text-[12.5px] text-red-700">
                    {f.length} item{f.length === 1 ? '' : 's'} marked No: <b>{f.join(', ')}</b>. Your supervisor and HR have been told.
                    Do not start a task if the PPE it needs is missing or unsafe.
                  </p>
                ) : (
                  <p className="mt-2 text-[12.5px] text-emerald-700">All good. Your supervisor will verify it.</p>
                )}
                <div className="mt-2"><StatusPill status={today.status ?? 'to_verify'} /></div>
              </div>
            </div>
          </Card>
          <Link href="/dashboard/employee/overview" className="block text-center text-[13px] font-semibold text-[#1E3A5F]">Back to home</Link>
        </div>
      </div>
    )
  }

  const p = today.prefill
  return (
    <div className="flex h-full flex-col">{header}
      <div className="flex-1 overflow-y-auto">
        <div className="mx-auto w-full max-w-lg space-y-3 p-4 pb-24">
          {step === 1 && (
            <>
              <Card title="1. Employee information">
                <AutoField label="Employee" value={p?.name} />
                <AutoField label="Employee number" value={p?.number} />
                <AutoField label="Site" value={p?.site} />
                <AutoField label="Job title" value={p?.job_title} />
                <AutoField label="Date" value={dayLabel(today.day)} />
                <AutoField label="Supervisor" value={p?.supervisor} />
              </Card>
              {today.config.sections.map((sec, si) => (
                <Card key={sec.key} title={`${si + 2}. ${sec.title}`}>
                  {sec.hint && <p className="-mt-1 mb-1.5 text-[11.5px] text-slate-500">{sec.hint}</p>}
                  <div className="divide-y divide-slate-100">
                    {sec.items.map(it => {
                      const bad = isFailed(sec, it, answers[it.key])
                      return (
                        <div key={it.key} className={`flex items-center gap-2 py-2 ${bad ? 'text-red-700' : ''}`}>
                          <span className="min-w-0 flex-1 text-[12.5px] leading-snug">{it.label}</span>
                          <AnswerButtons options={sec.answers} value={answers[it.key]}
                            failOn={'fail_on' in it ? it.fail_on : sec.fail_on}
                            onChange={a => setAnswers(prev => ({ ...prev, [it.key]: a }))} />
                        </div>
                      )
                    })}
                  </div>
                </Card>
              ))}
              <div className="fixed inset-x-0 bottom-0 border-t border-slate-200 bg-white p-3 md:static md:border-0 md:bg-transparent md:p-0">
                <div className="mx-auto max-w-lg">
                  <PrimaryButton disabled={unanswered > 0} onClick={() => { setStep(2); window.scrollTo(0, 0) }}>
                    {unanswered > 0 ? `${unanswered} question${unanswered === 1 ? '' : 's'} left` : 'Next'}
                  </PrimaryButton>
                </div>
              </div>
            </>
          )}

          {step === 2 && (
            <>
              {failed.length > 0 ? (
                <p className="rounded-xl border border-red-200 bg-red-50 px-3 py-2.5 text-[12.5px] text-red-700">
                  {failed.length} item{failed.length === 1 ? '' : 's'} marked No: <b>{failed.join(', ')}</b>. Your supervisor will be told.
                </p>
              ) : (
                <p className="rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-2.5 text-[12.5px] text-emerald-800">All items OK.</p>
              )}
              <Card title={`${today.config.sections.length + 2}. Employee declaration`}>
                <p className="text-[12.5px] leading-relaxed text-slate-700">{today.config.declaration}</p>
                <div className="mt-3">
                  <SignaturePad title="Sign with your finger" onChange={setSignature} height={150} />
                </div>
                <div className="mt-2"><AutoField label="Time of inspection" value={timeOf(now)} /></div>
              </Card>
              <ErrorLine text={err} />
              <div className="flex gap-2">
                <button type="button" onClick={() => setStep(1)} className="h-11 rounded-xl border border-slate-300 px-4 text-[14px] font-medium text-slate-700">Back</button>
                <PrimaryButton disabled={!signature || busy} onClick={() => void submit()}>{busy ? 'Saving…' : 'Submit PPE check'}</PrimaryButton>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  )
}
