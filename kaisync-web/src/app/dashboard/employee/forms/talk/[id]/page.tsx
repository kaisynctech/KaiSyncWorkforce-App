'use client'

import Link from 'next/link'
import { useParams } from 'next/navigation'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { useEmployeeModuleGate } from '@/lib/employee-module-gate'
import { SignaturePad } from '@/components/SignaturePad'
import { useWorker } from '@/components/forms/useWorker'
import { AutoField, Card, ErrorLine, PrimaryButton, StatusPill } from '@/components/forms/FormBits'
import { dayLabel, formError, formsRpc, timeOf, workerArgs, type Attendee, type FormRecord } from '@/lib/digital-forms'

type Person = { employee_id: string; name: string; number: string | null; site: string | null; same_site: boolean; clocked_in: boolean }

/**
 * Toolbox talk register. The presenter adds people and passes the phone round to sign
 * (or each person signs on their own phone), then sends it to the Managing Director.
 * ID and phone numbers are never shown here; they come from records on the PDF.
 */
export default function TalkPage() {
  const allowed = useEmployeeModuleGate('paperless')
  const { ids, ready } = useWorker(allowed === true)
  const id = useParams().id as string
  const [rec, setRec] = useState<FormRecord | null>(null)
  const [people, setPeople] = useState<Person[] | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const [signing, setSigning] = useState<Attendee | null>(null)
  const [sig, setSig] = useState<string | null>(null)
  const [adding, setAdding] = useState(false)
  const [manual, setManual] = useState({ name: '', id_number: '', phone: '' })
  const [filter, setFilter] = useState('')
  const [busy, setBusy] = useState(false)

  const me = ids().employeeId
  const isPresenter = !!rec && rec.submitted_by === me
  const editable = isPresenter && rec?.status === 'open'

  const load = useCallback(async () => {
    const { data, error } = await formsRpc<FormRecord>('employee_get_form', { ...workerArgs(ids()), p_submission_id: id })
    if (error) { setErr(formError(error)); return }
    setRec(data)
  }, [ids, id])

  // eslint-disable-next-line react-hooks/set-state-in-effect -- load on ready (same as other portal screens)
  useEffect(() => { if (ready) void load() }, [ready, load])

  useEffect(() => {
    if (!editable || people) return
    void (async () => {
      const { data } = await formsRpc<Person[]>('employee_register_people', { ...workerArgs(ids()), p_submission_id: id })
      setPeople(Array.isArray(data) ? data : [])
    })()
  }, [editable, people, ids, id])

  const attendees = useMemo(() => rec?.data.attendees ?? [], [rec])
  const listed = useMemo(() => new Set(attendees.map(a => a.employee_id).filter(Boolean)), [attendees])
  const suggestions = (people ?? []).filter(p => !listed.has(p.employee_id) && (!filter || p.name.toLowerCase().includes(filter.toLowerCase())))
  const clockedHere = (people ?? []).filter(p => !listed.has(p.employee_id) && p.clocked_in && p.same_site)
  const signedCount = attendees.filter(a => a.signature).length

  async function run(fn: string, args: Record<string, unknown>) {
    setBusy(true)
    setErr(null)
    const { error } = await formsRpc(fn, { ...workerArgs(ids()), p_submission_id: id, ...args })
    setBusy(false)
    if (error) { setErr(formError(error)); return false }
    await load()
    return true
  }

  async function addAllHere() {
    for (const p of clockedHere) {
      const ok = await run('employee_register_add', { p_person_id: p.employee_id, p_manual: null })
      if (!ok) break
    }
  }

  if (allowed === false) return null
  if (!rec) return <div className="flex h-64 items-center justify-center text-[14px] text-slate-500">{err ?? 'Loading…'}</div>

  const myRow = attendees.find(a => a.employee_id === me)

  // Signing screen (presenter's phone passed round, or a person on their own phone).
  if (signing) {
    return (
      <div className="flex h-full flex-col">
        <div className="flex shrink-0 items-center gap-2 border-b border-slate-200 bg-white px-4 py-3">
          <button type="button" onClick={() => { setSigning(null); setSig(null) }} className="material-icons text-[22px] text-slate-500" aria-label="Back">arrow_back</button>
          <h1 className="flex-1 text-[16px] font-semibold text-slate-900">Sign the register</h1>
        </div>
        <div className="mx-auto w-full max-w-lg space-y-3 p-4">
          <Card>
            <p className="text-[13px] text-slate-700">I, <b>{signing.name}</b>, attended the toolbox talk <b>{rec.data.topic}</b> on {dayLabel(rec.form_date)}.</p>
            <div className="mt-3"><SignaturePad title={`${signing.name} signs here`} onChange={setSig} height={170} /></div>
          </Card>
          <ErrorLine text={err} />
          <PrimaryButton disabled={!sig || busy} onClick={async () => {
            if (await run('employee_register_sign', { p_key: signing.key, p_signature: sig })) { setSigning(null); setSig(null) }
          }}>{busy ? 'Saving…' : 'Save signature'}</PrimaryButton>
        </div>
      </div>
    )
  }

  return (
    <div className="flex h-full flex-col">
      <div className="flex shrink-0 items-center gap-2 border-b border-slate-200 bg-white px-4 py-3">
        <Link href="/dashboard/employee/forms" className="material-icons text-[22px] text-slate-500" aria-label="Back">arrow_back</Link>
        <h1 className="flex-1 truncate text-[16px] font-semibold text-slate-900">Toolbox talk</h1>
        <StatusPill status={rec.status} />
      </div>
      <div className="flex-1 overflow-y-auto">
        <div className="mx-auto w-full max-w-lg space-y-3 p-4 pb-10">
          <Card>
            <AutoField label="Site" value={rec.data.site} auto={false} />
            <AutoField label="Topic" value={rec.data.topic} auto={false} />
            <AutoField label="Date" value={dayLabel(rec.form_date)} />
            <AutoField label="Presented by" value={rec.data.presenter} />
          </Card>

          {!isPresenter && myRow && !myRow.signature && rec.status === 'open' && (
            <PrimaryButton onClick={() => setSigning(myRow)}>Sign that I attended</PrimaryButton>
          )}

          <Card title={`Attendees · ${attendees.length}`} right={<span className="text-[11.5px] text-slate-500">{signedCount} signed</span>}>
            {attendees.length === 0 ? <p className="text-[12.5px] text-slate-500">Nobody added yet.</p> : (
              <table className="w-full text-[12.5px]">
                <tbody className="divide-y divide-slate-100">
                  {attendees.map((a, i) => (
                    <tr key={a.key}>
                      <td className="w-6 py-2 text-[11px] text-slate-400">{i + 1}</td>
                      <td className="py-2 pr-2 font-medium text-slate-900">{a.name}{a.manual && <span className="ml-1 text-[10px] font-normal text-slate-400">added by hand</span>}</td>
                      <td className="py-2 text-right">
                        {a.signature ? (
                          <span className="text-[11.5px] font-semibold text-emerald-700">Signed {timeOf(a.signed_at)}</span>
                        ) : editable ? (
                          <button type="button" onClick={() => setSigning(a)} className="h-7 whitespace-nowrap rounded-md bg-[#1E3A5F] px-2.5 text-[11.5px] font-semibold text-white">Sign here</button>
                        ) : <span className="text-[11.5px] text-slate-500">Not signed</span>}
                      </td>
                      {editable && (
                        <td className="w-7 py-2 text-right">
                          <button type="button" disabled={busy} onClick={() => void run('employee_register_remove', { p_key: a.key })} className="material-icons text-[18px] text-slate-400" aria-label={`Remove ${a.name}`}>close</button>
                        </td>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
            {editable && attendees.some(a => !a.signature && a.employee_id) && (
              <p className="mt-1.5 text-[11px] text-slate-500">People with KaiSync can also sign on their own phone (Forms).</p>
            )}
          </Card>

          {editable && (
            <Card title="Add people">
              {clockedHere.length > 0 && (
                <button type="button" disabled={busy} onClick={() => void addAllHere()}
                  className="mb-2 h-9 w-full rounded-lg border border-[#1E3A5F] text-[12.5px] font-semibold text-[#1E3A5F]">
                  Add everyone clocked in at {rec.data.site} ({clockedHere.length})
                </button>
              )}
              <input value={filter} onChange={e => setFilter(e.target.value)} placeholder="Search a name…"
                className="h-9 w-full rounded-lg border border-slate-300 px-2.5 text-[13px]" />
              <div className="mt-1 max-h-64 overflow-y-auto divide-y divide-slate-100">
                {people === null ? <p className="py-2 text-[12px] text-slate-500">Loading…</p> : suggestions.slice(0, 40).map(p => (
                  <button key={p.employee_id} type="button" disabled={busy}
                    onClick={() => void run('employee_register_add', { p_person_id: p.employee_id, p_manual: null })}
                    className="flex w-full items-center justify-between gap-2 py-2 text-left">
                    <span className="text-[12.5px] text-slate-900">{p.name}<span className="ml-1.5 text-[10.5px] text-slate-500">{p.site ?? ''}</span></span>
                    <span className="text-[11px] font-semibold text-[#1E3A5F]">{p.clocked_in ? 'clocked in · ' : ''}Add</span>
                  </button>
                ))}
              </div>
              {!adding ? (
                <button type="button" onClick={() => setAdding(true)} className="mt-2 text-[12.5px] font-semibold text-[#1E3A5F]">+ Someone not in KaiSync</button>
              ) : (
                <div className="mt-2 space-y-1.5 rounded-lg border border-slate-200 p-2.5">
                  <input value={manual.name} onChange={e => setManual(m => ({ ...m, name: e.target.value }))} placeholder="Full name" className="h-9 w-full rounded-lg border border-slate-300 px-2.5 text-[13px]" />
                  <input value={manual.id_number} onChange={e => setManual(m => ({ ...m, id_number: e.target.value }))} placeholder="ID / passport number (for the PDF)" className="h-9 w-full rounded-lg border border-slate-300 px-2.5 text-[13px]" />
                  <input value={manual.phone} onChange={e => setManual(m => ({ ...m, phone: e.target.value }))} placeholder="Contact number (for the PDF)" inputMode="tel" className="h-9 w-full rounded-lg border border-slate-300 px-2.5 text-[13px]" />
                  <div className="flex gap-2">
                    <button type="button" onClick={() => setAdding(false)} className="h-9 flex-1 rounded-lg border border-slate-300 text-[12.5px]">Cancel</button>
                    <button type="button" disabled={busy || manual.name.trim().length < 2} onClick={async () => {
                      if (await run('employee_register_add', { p_person_id: null, p_manual: manual })) { setManual({ name: '', id_number: '', phone: '' }); setAdding(false) }
                    }} className="h-9 flex-1 rounded-lg bg-[#1E3A5F] text-[12.5px] font-semibold text-white disabled:opacity-50">Add</button>
                  </div>
                </div>
              )}
              <p className="mt-2 text-[11px] text-slate-500">ID and phone numbers come from their records and are not shown here.</p>
            </Card>
          )}

          <ErrorLine text={err} />
          {editable && (
            <PrimaryButton disabled={busy || signedCount === 0} onClick={() => void run('employee_register_send', {})}>
              Send to {rec.config.signoff_title ?? 'Managing Director'} to sign off
            </PrimaryButton>
          )}
          {rec.status === 'to_sign' && <p className="text-center text-[12.5px] text-slate-600">Sent. Waiting for the {rec.config.signoff_title ?? 'Managing Director'} to sign off.</p>}
          {rec.status === 'signed' && rec.signoff && <p className="text-center text-[12.5px] text-emerald-700">Signed off by {rec.signoff.name} on {dayLabel(rec.signoff.at)}.</p>}
        </div>
      </div>
    </div>
  )
}
