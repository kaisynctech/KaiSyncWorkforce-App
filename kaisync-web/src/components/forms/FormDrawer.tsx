'use client'

import { useState } from 'react'
import { createClient } from '@/lib/supabase/client'
import { SignaturePad } from '@/components/SignaturePad'
import { Card, ErrorLine, PrimaryButton, StatusPill } from '@/components/forms/FormBits'
import { DailyCheckView, VerifyPanel } from '@/components/forms/DailyCheckView'
import { dayLabel, formError, timeOf, type FormRecord } from '@/lib/digital-forms'

/** Side panel (full screen on a phone) showing one form, with Verify / Sign off / PDF. */
export function FormDrawer({ rec, onClose, onChanged, onPdf, pdfBusy }: {
  rec: FormRecord
  onClose: () => void
  /** Called after verify / sign-off so the list and panel reload. */
  onChanged: () => Promise<void>
  onPdf: () => void
  pdfBusy?: boolean
}) {
  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-slate-900/30" onClick={onClose}>
      <div className="flex h-full w-full max-w-xl flex-col bg-slate-50 shadow-xl" onClick={e => e.stopPropagation()}>
        <div className="flex shrink-0 items-center gap-2 border-b border-slate-200 bg-white px-4 py-3">
          <h2 className="flex-1 truncate text-[15px] font-semibold text-slate-900">
            {rec.kind === 'register' ? `Toolbox talk · ${rec.data.topic ?? ''}` : rec.kind === 'daily_check' ? `${rec.name} · ${rec.data.employee?.name ?? ''}` : rec.name}
          </h2>
          {rec.kind !== 'form' && <button type="button" disabled={pdfBusy} onClick={onPdf} className="rounded-md border border-slate-300 px-2.5 py-1 text-[12px] font-semibold text-slate-700">PDF</button>}
          <button type="button" onClick={onClose} className="material-icons text-[22px] text-slate-500" aria-label="Close">close</button>
        </div>
        <div className="flex-1 space-y-3 overflow-y-auto p-4">
          {rec.kind === 'daily_check' && (
            <>
              <DailyCheckView rec={rec} />
              {rec.status === 'to_verify' && (
                <VerifyPanel rec={rec} onSave={async (answers, comment, signature) => {
                  const { error } = await createClient().rpc('hr_verify_daily_check' as never, { p_submission_id: rec.id, p_answers: answers, p_comment: comment, p_signature: signature } as never)
                  if (error) return formError(error)
                  await onChanged()
                  return null
                }} />
              )}
            </>
          )}
          {rec.kind === 'register' && <RegisterDetail rec={rec} onSigned={onChanged} />}
          {rec.kind === 'form' && (
            <Card>
              <dl className="space-y-1 text-[12.5px]">
                {Object.entries(rec.data as Record<string, unknown>).map(([k, v]) => (
                  <div key={k} className="flex gap-3"><dt className="w-40 shrink-0 text-slate-500">{k}</dt><dd className="break-words text-slate-900">{typeof v === 'string' && v.startsWith('data:image') ? <img src={v} alt={k} className="h-14" /> : String(typeof v === 'object' ? JSON.stringify(v) : v ?? '')}</dd></div>
                ))}
              </dl>
            </Card>
          )}
        </div>
      </div>
    </div>
  )
}

export function RegisterDetail({ rec, onSigned }: { rec: FormRecord; onSigned: () => Promise<void> }) {
  const [name, setName] = useState(rec.config.signoff_name ?? '')
  const [sig, setSig] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const att = rec.data.attendees ?? []
  return (
    <>
      <Card right={<StatusPill status={rec.status} />} title="Toolbox talk">
        <dl className="grid grid-cols-2 gap-x-3 gap-y-1 text-[12px]">
          <dt className="text-slate-500">Site</dt><dd>{rec.data.site}</dd>
          <dt className="text-slate-500">Topic</dt><dd className="font-medium">{rec.data.topic}</dd>
          <dt className="text-slate-500">Date</dt><dd>{dayLabel(rec.form_date)}</dd>
          <dt className="text-slate-500">Presented by</dt><dd>{rec.data.presenter}</dd>
        </dl>
      </Card>
      <Card title={`Attendees · ${att.filter(a => a.signature).length} of ${att.length} signed`}>
        <table className="w-full text-[12px]">
          <tbody className="divide-y divide-slate-100">
            {att.map((a, i) => (
              <tr key={a.key}>
                <td className="w-6 py-1.5 text-slate-400">{i + 1}</td>
                <td className="py-1.5 font-medium text-slate-900">{a.name}</td>
                <td className="py-1.5 text-right">{a.signature ? <img src={a.signature} alt={`${a.name} signature`} className="ml-auto h-9 max-w-[140px] object-contain" /> : <span className="text-slate-400">not signed</span>}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <p className="mt-1.5 text-[11px] text-slate-500">ID and phone numbers are taken from employee records and shown on the PDF only.</p>
      </Card>
      {rec.status === 'signed' && rec.signoff ? (
        <Card title={`Signed off by ${rec.signoff.title}`}>
          <div className="flex items-end justify-between gap-3">
            <p className="text-[12.5px]">{rec.signoff.name}<br /><span className="text-slate-500">{dayLabel(rec.signoff.at)} {timeOf(rec.signoff.at)}{rec.signoff.signed_by && rec.signoff.signed_by !== rec.signoff.name ? ` · by ${rec.signoff.signed_by}` : ''}</span></p>
            <img src={rec.signoff.signature} alt="Sign-off signature" className="h-14 max-w-[50%] object-contain" />
          </div>
        </Card>
      ) : (
        <Card title={`Sign off as ${rec.config.signoff_title ?? 'Managing Director'}`}>
          {rec.status === 'open' && <p className="mb-2 text-[11.5px] text-amber-700">The presenter has not sent this yet; people may still be signing.</p>}
          <label className="block text-[12px] text-slate-500">Name
            <input value={name} onChange={e => setName(e.target.value)} className="mt-1 h-9 w-full rounded-lg border border-slate-300 px-2.5 text-[13px] text-slate-900" />
          </label>
          <div className="mt-2"><SignaturePad title="Signature" onChange={setSig} height={120} /></div>
          <div className="mt-2 space-y-2">
            <ErrorLine text={err} />
            <PrimaryButton disabled={!sig || busy} onClick={async () => {
              setBusy(true); setErr(null)
              const { error } = await createClient().rpc('hr_register_signoff' as never, { p_submission_id: rec.id, p_signature: sig, p_name: name } as never)
              setBusy(false)
              if (error) { setErr(formError(error)); return }
              await onSigned()
            }}>{busy ? 'Saving…' : 'Sign off'}</PrimaryButton>
          </div>
        </Card>
      )}
    </>
  )
}
