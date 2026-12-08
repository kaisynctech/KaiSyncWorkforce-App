'use client'

import { useState } from 'react'
import { SignaturePad } from '@/components/SignaturePad'
import { AnswerButtons, Card, ErrorLine, PrimaryButton, StatusPill } from '@/components/forms/FormBits'
import { ANSWER_LABEL, dayLabel, isFailed, timeOf, type FormRecord } from '@/lib/digital-forms'

/** A filled-in PPE check, read-only: who, answers (failed in red), signature, and the supervisor's part. */
export function DailyCheckView({ rec }: { rec: FormRecord }) {
  const e = rec.data.employee
  const a = rec.data.answers ?? {}
  const v = rec.verification
  return (
    <div className="space-y-3">
      <Card title="Employee" right={<StatusPill status={rec.status} />}>
        <dl className="grid grid-cols-2 gap-x-3 gap-y-1 text-[12px]">
          <dt className="text-slate-500">Name</dt><dd className="font-medium text-slate-900">{e?.name ?? '—'}</dd>
          <dt className="text-slate-500">Number</dt><dd>{e?.number ?? '—'}</dd>
          <dt className="text-slate-500">Site</dt><dd>{e?.site ?? '—'}</dd>
          <dt className="text-slate-500">Job title</dt><dd>{e?.job_title ?? '—'}</dd>
          <dt className="text-slate-500">Date</dt><dd>{dayLabel(rec.form_date)}</dd>
          <dt className="text-slate-500">Clocked in</dt><dd>{timeOf(rec.data.clocked_in_at)}</dd>
          <dt className="text-slate-500">Inspection time</dt><dd>{timeOf(rec.submitted_at)}</dd>
          <dt className="text-slate-500">Supervisor</dt><dd>{e?.supervisor ?? '—'}</dd>
        </dl>
      </Card>
      {(rec.config.sections ?? []).map(sec => (
        <Card key={sec.key} title={sec.title}>
          <table className="w-full text-[12px]">
            <tbody className="divide-y divide-slate-100">
              {sec.items.map(it => {
                const ans = a[it.key]
                const bad = isFailed(sec, it, ans)
                return (
                  <tr key={it.key} className={bad ? 'text-red-700' : 'text-slate-800'}>
                    <td className="py-1.5 pr-2">{it.label}</td>
                    <td className={`w-12 py-1.5 text-right font-semibold ${bad ? 'text-red-700' : ''}`}>{ans ? ANSWER_LABEL[ans] : '—'}</td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </Card>
      ))}
      <Card title="Employee signature">
        {rec.data.signature ? <img src={rec.data.signature} alt="Employee signature" className="h-20 max-w-full object-contain" /> : <p className="text-[12px] text-slate-500">—</p>}
      </Card>
      {v && (
        <Card title="Supervisor verification">
          <table className="w-full text-[12px]">
            <tbody className="divide-y divide-slate-100">
              {(rec.config.verify ?? []).map(q => (
                <tr key={q.key}><td className="py-1.5">{q.label}</td><td className="w-12 py-1.5 text-right font-semibold">{v.answers[q.key] === 'yes' ? 'Yes' : v.answers[q.key] === 'no' ? 'No' : '—'}</td></tr>
              ))}
            </tbody>
          </table>
          {v.comment && <p className="mt-2 text-[12px] text-slate-700"><span className="text-slate-500">Comments: </span>{v.comment}</p>}
          <div className="mt-2 flex items-end justify-between gap-3">
            <p className="text-[12px] text-slate-600">{v.name ?? '—'} · {timeOf(v.at)}</p>
            {v.signature && <img src={v.signature} alt="Supervisor signature" className="h-14 max-w-[55%] object-contain" />}
          </div>
        </Card>
      )}
    </div>
  )
}

/** Supervisor's part: four Yes/No answers, comment, signature. Saves through onSave (phone or office). */
export function VerifyPanel({ rec, onSave }: {
  rec: FormRecord
  onSave: (answers: Record<string, 'yes' | 'no'>, comment: string, signature: string) => Promise<string | null>
}) {
  const hasFailed = rec.failed_items.length > 0
  const [answers, setAnswers] = useState<Record<string, 'yes' | 'no'>>(() => ({
    completed: 'yes', defect_reported: hasFailed ? 'yes' : 'no', replacement: hasFailed ? 'yes' : 'no', cleared: 'yes',
  }))
  const [comment, setComment] = useState('')
  const [sig, setSig] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const missing = (rec.config.verify ?? []).some(q => !answers[q.key])

  async function save() {
    if (!sig) return
    setBusy(true)
    setErr(null)
    const e = await onSave(answers, comment, sig)
    setBusy(false)
    if (e) setErr(e)
  }

  return (
    <Card title="Supervisor verification">
      {hasFailed && <p className="mb-2 rounded-lg bg-red-50 px-2.5 py-1.5 text-[12px] text-red-700">Marked No: <b>{rec.failed_items.join(', ')}</b></p>}
      <div className="divide-y divide-slate-100">
        {(rec.config.verify ?? []).map(q => (
          <div key={q.key} className="flex items-center gap-2 py-2">
            <span className="flex-1 text-[12.5px]">{q.label}</span>
            <AnswerButtons options={['yes', 'no']} value={answers[q.key]} failOn={q.key === 'cleared' ? 'no' : null}
              onChange={x => setAnswers(p => ({ ...p, [q.key]: x as 'yes' | 'no' }))} />
          </div>
        ))}
      </div>
      <label className="mt-2 block text-[12px] text-slate-500">Comments / corrective action
        <textarea value={comment} onChange={e => setComment(e.target.value)} rows={2}
          className="mt-1 w-full rounded-lg border border-slate-300 px-2.5 py-2 text-[13px] text-slate-900" placeholder="e.g. New gloves issued from the van stock." />
      </label>
      <div className="mt-2"><SignaturePad title="Your signature" onChange={setSig} height={120} /></div>
      <div className="mt-2 space-y-2">
        <ErrorLine text={err} />
        <PrimaryButton disabled={!sig || busy || missing} onClick={() => void save()}>
          {busy ? 'Saving…' : answers.cleared === 'no' ? 'Sign · not cleared to work' : 'Sign and clear to work'}
        </PrimaryButton>
      </div>
    </Card>
  )
}
