'use client'

/**
 * Settings → Billing: paying KaiSync. Shows the trial, the saved card (kept by PayFast, never by us),
 * open bills with "Pay now", and the payment history. "Add card" and "Pay now" open PayFast's own
 * secure page; PayFast tells our server the result (payfast_itn), then this screen shows it.
 */

import { useCallback, useEffect, useState } from 'react'
import { createClient } from '@/lib/supabase/client'
import { formatZar } from '@/lib/billing'
import { ModalShell } from '@/components/ui/ModalShell'
import { downloadCompanyData } from '@/lib/company-export'

type Overview = {
  billing_enabled: boolean
  locked_at: string | null
  lock_reason: string | null
  trial_ends_at: string | null
  subscription_status: string | null
  is_owner?: boolean
  access_end?: string | null
  cancel?: { requested_at: string; cancel_at: string; data: 'delete' | 'archive'; ended_at: string | null; delete_after: string | null } | null
  card: { added_at: string; added_by: string | null; mode: 'sandbox' | 'live' } | null
  open_bills: { id: string; number: string; amount: number; period_start: string; period_end: string; due_date: string; last_error: string | null; attempts: number }[]
  history: { id: string; number: string; amount: number; period_start: string; period_end: string; status: string; paid_at: string | null; paid_via: string | null; plan_name: string | null }[]
}

const day = (d: string | null | undefined) =>
  d ? new Date(d.length <= 10 ? `${d}T12:00:00` : d).toLocaleDateString('en-ZA', { day: 'numeric', month: 'short', year: 'numeric' }) : '—'

const PAID_VIA: Record<string, string> = { saved_card: 'Card on file', pay_now: 'Pay now', manual: 'Recorded by KaiSync' }

/** Posts the signed fields to PayFast (a normal form post, so the browser leaves for PayFast's page). */
function goToPayFast(url: string, fields: Record<string, string>) {
  const form = document.createElement('form')
  form.method = 'POST'
  form.action = url
  for (const [k, v] of Object.entries(fields)) {
    const input = document.createElement('input')
    input.type = 'hidden'
    input.name = k
    input.value = v
    form.appendChild(input)
  }
  document.body.appendChild(form)
  form.submit()
}

export function BillingPayments({ companyId, companyName, onCancelledChange }: {
  companyId: string
  companyName?: string
  /** Tells the page when the subscription is cancelled, so it can hide the plan picker. */
  onCancelledChange?: (cancelled: boolean) => void
}) {
  const [ov, setOv] = useState<Overview | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [msg, setMsg] = useState<{ tone: 'ok' | 'warn' | 'error'; text: string } | null>(null)
  const [mode, setMode] = useState<'sandbox' | 'live' | null>(null)
  const [cancelOpen, setCancelOpen] = useState(false)

  const load = useCallback(async () => {
    const { data, error } = await createClient().rpc('billing_overview', { p_company_id: companyId })
    if (error) { setMsg({ tone: 'error', text: 'Billing could not be loaded.' }); return null }
    setOv(data as Overview)
    onCancelledChange?.(!!(data as Overview)?.cancel)
    return data as Overview
  }, [companyId, onCancelledChange])

  // Back from PayFast: PayFast tells our server separately, so wait a moment for it.
  useEffect(() => {
    let alive = true
    const p = new URLSearchParams(window.location.search)
    const back = p.get('payfast')
    const ref = p.get('ref')
    void (async () => {
      await load()
      if (!alive || !back) return
      if (back === 'cancelled') { setMsg({ tone: 'warn', text: 'Nothing was paid or saved — you cancelled on PayFast.' }) }
      else {
        setMsg({ tone: 'ok', text: 'Thank you. Confirming with PayFast…' })
        // PayFast tells our server separately; ask for this payment's own status until it is settled.
        for (let i = 0; i < 15 && alive; i++) {
          const { data: status } = ref
            ? await createClient().rpc('billing_checkout_status', { p_checkout_id: ref })
            : { data: null }
          if (status === 'complete') { await load(); setMsg({ tone: 'ok', text: 'Done — PayFast confirmed it.' }); break }
          if (status === 'failed' || status === 'cancelled') {
            await load(); setMsg({ tone: 'error', text: 'PayFast did not accept this. Nothing was charged; please try again.' }); break
          }
          if (i === 14) { await load(); setMsg({ tone: 'warn', text: 'PayFast has not confirmed yet. This can take a few minutes; refresh in a moment.' }) }
          else await new Promise(r => setTimeout(r, 2000))
        }
      }
      const url = new URL(window.location.href)
      url.searchParams.delete('payfast'); url.searchParams.delete('ref')
      window.history.replaceState({}, '', url.toString())
    })()
    return () => { alive = false }
  }, [load])

  async function start(purpose: 'add_card' | 'pay_bill', billId?: string) {
    setBusy(billId ?? purpose)
    setMsg(null)
    const { data, error } = await createClient().functions.invoke('payfast_checkout', {
      body: { company_id: companyId, purpose, bill_id: billId, origin: window.location.origin },
    })
    const res = data as { url?: string; fields?: Record<string, string>; mode?: 'sandbox' | 'live'; message?: string } | null
    if (error || !res?.url || !res.fields) {
      let text = res?.message ?? 'Could not open PayFast. Try again.'
      try { const body = await (error as { context?: Response })?.context?.json?.(); if (body?.message) text = body.message } catch { /* keep default */ }
      setMsg({ tone: 'error', text })
      setBusy(null)
      return
    }
    setMode(res.mode ?? null)
    goToPayFast(res.url, res.fields)
  }

  if (!ov) return msg ? <Note tone={msg.tone} text={msg.text} /> : null
  if (!ov.billing_enabled) {
    return (
      <div className="rounded-lg border border-border p-4 text-[13px] text-text-secondary">
        Your subscription is billed by KaiSync directly. Contact KaiSync about payments.
      </div>
    )
  }

  const trialLeft = ov.trial_ends_at ? Math.ceil((new Date(ov.trial_ends_at).getTime() - Date.now()) / 86_400_000) : null
  const inTrial = ov.subscription_status === 'trialing' && trialLeft !== null && trialLeft > 0
  const cancelled = ov.cancel ?? null
  const ended = !!cancelled?.ended_at

  async function resume() {
    setBusy('resume')
    setMsg(null)
    const { error } = await createClient().rpc('billing_resume', { p_company_id: companyId })
    setBusy(null)
    if (error) { setMsg({ tone: 'error', text: error.message }); return }
    await load()
    setMsg({ tone: 'ok', text: ended ? 'Welcome back. Your account is open again; your next bill will appear here.' : 'Your subscription carries on as before.' })
  }

  return (
    <div className="flex flex-col gap-4">
      {msg && <Note tone={msg.tone} text={msg.text} />}
      {cancelled && (
        <div className={`rounded-lg border px-3 py-2.5 flex flex-wrap items-center justify-between gap-2 ${ended ? 'bg-red-50 border-red-200' : 'bg-amber-50 border-amber-200'}`}>
          <p className={`text-[13px] ${ended ? 'text-red-900' : 'text-amber-900'}`}>
            {ended
              ? <><b>Your subscription ended on {day(cancelled.cancel_at)}.</b> The account is read-only: you can still look at and export everything. </>
              : <><b>Subscription cancelled.</b> Everything keeps working until {day(cancelled.cancel_at)}. No further charges. </>}
            {cancelled.data === 'archive'
              ? `Your data is kept archived for 2 years${cancelled.delete_after ? ` (until ${day(cancelled.delete_after)})` : ''}, so you can come back.`
              : `Your data will be deleted ${cancelled.delete_after ? `from ${day(cancelled.delete_after)}` : '90 days after access ends'}. We email the owner before.`}
          </p>
          {ov.is_owner && (
            <button type="button" onClick={() => void resume()} disabled={busy !== null}
              className="h-8 px-3 rounded-md bg-[#1E3A5F] text-white text-[12.5px] font-semibold disabled:opacity-50 whitespace-nowrap">
              {busy === 'resume' ? 'Saving…' : ended ? 'Restart subscription' : 'Undo cancel'}
            </button>
          )}
        </div>
      )}
      {ov.locked_at && ov.lock_reason !== 'Subscription cancelled' && (
        <Note tone="error" text={`Your account is read-only because a bill is more than 7 days late${ov.lock_reason ? ` (${ov.lock_reason.replace('Unpaid KaiSync bill ', '')})` : ''}. Pay below to open it again straight away.`} />
      )}

      {/* Open bills first: this is what needs doing. */}
      {ov.open_bills.map(b => (
        <div key={b.id} className="rounded-lg border-2 border-[#1E3A5F]/30 bg-[#1E3A5F]/[0.03] p-4 flex flex-wrap items-center justify-between gap-3">
          <div>
            <p className="text-[12px] text-text-secondary uppercase tracking-wide">Due {day(b.due_date)} · {b.number}</p>
            <p className="text-[24px] font-semibold text-text-primary">{formatZar(Number(b.amount))}</p>
            <p className="text-[12.5px] text-text-secondary">For {day(b.period_start)} – {day(b.period_end)}</p>
            {b.last_error && <p className="text-[12.5px] text-error mt-1">The card on file did not go through: {b.last_error}</p>}
          </div>
          <button
            type="button"
            onClick={() => start('pay_bill', b.id)}
            disabled={busy !== null}
            className="h-10 px-5 rounded-md bg-[#1E3A5F] text-white text-[13.5px] font-semibold disabled:opacity-50"
          >
            {busy === b.id ? 'Opening PayFast…' : 'Pay now'}
          </button>
        </div>
      ))}

      <div className="rounded-lg border border-border p-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-start gap-3">
          <span className="material-icons text-[22px] text-slate-500 mt-0.5">credit_card</span>
          <div>
            {ov.card ? (
              <>
                <p className="text-[14px] font-semibold text-text-primary">Card on file</p>
                <p className="text-[12.5px] text-text-secondary">
                  Saved {day(ov.card.added_at)}{ov.card.added_by ? ` by ${ov.card.added_by}` : ''}. Charged automatically each month. PayFast keeps the card details; KaiSync never sees them.
                </p>
              </>
            ) : (
              <>
                <p className="text-[14px] font-semibold text-text-primary">No card saved</p>
                <p className="text-[12.5px] text-text-secondary">
                  {inTrial
                    ? `Your free trial ends ${day(ov.trial_ends_at)} (${trialLeft} day${trialLeft === 1 ? '' : 's'} left). Save a card now so nothing stops when it ends — you are not charged until then.`
                    : 'Save a card and the subscription is paid automatically each month. Otherwise you will get a “Pay now” link by email.'}
                </p>
              </>
            )}
            {(ov.card?.mode === 'sandbox' || mode === 'sandbox') && (
              <p className="text-[11.5px] mt-1 inline-flex items-center gap-1 rounded bg-amber-100 text-amber-900 px-1.5 py-0.5">
                Test mode: PayFast sandbox, test cards only, no real money
              </p>
            )}
          </div>
        </div>
        <button
          type="button"
          onClick={() => start('add_card')}
          disabled={busy !== null}
          className="h-9 px-4 rounded-md border border-border text-[13px] font-semibold text-text-primary hover:bg-surface-elevated disabled:opacity-50"
        >
          {busy === 'add_card' ? 'Opening PayFast…' : ov.card ? 'Replace card' : 'Add a card'}
        </button>
      </div>

      {ov.history.length > 0 && (
        <div>
          <p className="text-[12px] text-text-secondary uppercase tracking-wide mb-2">Bills</p>
          <div className="overflow-x-auto rounded-lg border border-border">
            <table className="w-full text-[13px]">
              <thead className="bg-surface-elevated text-text-secondary">
                <tr>
                  <th className="text-left px-3 py-2 font-medium">Bill</th>
                  <th className="text-left px-3 py-2 font-medium">Period</th>
                  <th className="text-right px-3 py-2 font-medium">Amount</th>
                  <th className="text-left px-3 py-2 font-medium">Status</th>
                </tr>
              </thead>
              <tbody>
                {ov.history.map(h => (
                  <tr key={h.id} className="border-t border-divider">
                    <td className="px-3 py-2 whitespace-nowrap">{h.number}</td>
                    <td className="px-3 py-2 whitespace-nowrap">{day(h.period_start)} – {day(h.period_end)}</td>
                    <td className="px-3 py-2 text-right tabular-nums whitespace-nowrap">{formatZar(Number(h.amount))}</td>
                    <td className="px-3 py-2">
                      {h.status === 'paid'
                        ? <span className="text-success font-medium">Paid {day(h.paid_at)}{h.paid_via ? ` · ${PAID_VIA[h.paid_via] ?? h.paid_via}` : ''}</span>
                        : <span className="text-warning font-medium">Unpaid</span>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {ov.is_owner && <DownloadData companyId={companyId} companyName={companyName ?? 'Company'} />}

      {!cancelled && ov.is_owner && (
        <div className="flex justify-end">
          <button type="button" onClick={() => setCancelOpen(true)} className="text-[12.5px] font-semibold text-red-700 hover:underline">
            Cancel subscription
          </button>
        </div>
      )}
      <CancelDialog open={cancelOpen} companyId={companyId} accessEnd={ov.access_end ?? null} inTrial={inTrial}
        onClose={() => setCancelOpen(false)}
        onDone={async text => { setCancelOpen(false); await load(); setMsg({ tone: 'ok', text }) }} />
    </div>
  )
}

/** "Download all my data": one Excel file with a tab per area. Owner only. */
function DownloadData({ companyId, companyName }: { companyId: string; companyName: string }) {
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState<string | null>(null)
  const [err, setErr] = useState<string | null>(null)

  async function run() {
    setBusy(true)
    setErr(null)
    setNote('Starting…')
    try {
      const res = await downloadCompanyData(createClient(), companyId, companyName, setNote)
      const missing = res.summary.filter(x => x.note).map(x => x.sheet)
      setNote(`Downloaded: ${res.total.toLocaleString('en-ZA')} rows in ${res.summary.length} tabs.${missing.length ? ` Not complete: ${missing.join(', ')}.` : ''}`)
    } catch (e) {
      setNote(null)
      setErr(e instanceof Error ? e.message : 'The download did not work. Please try again.')
    }
    setBusy(false)
  }

  return (
    <div className="rounded-lg border border-border p-4 flex flex-wrap items-center justify-between gap-3">
      <div className="flex items-start gap-3">
        <span className="material-icons text-[22px] text-slate-500 mt-0.5">download</span>
        <div>
          <p className="text-[14px] font-semibold text-text-primary">Your data</p>
          <p className="text-[12.5px] text-text-secondary">
            Download everything in one Excel file: employees, payslips, attendance, leave, clients, invoices, quotes, jobs and more. Large companies can take a minute.
          </p>
          {note && <p className="text-[12.5px] text-text-primary mt-1">{note}</p>}
          {err && <p className="text-[12.5px] text-error mt-1">{err}</p>}
        </div>
      </div>
      <button type="button" onClick={() => void run()} disabled={busy}
        className="h-9 px-4 rounded-md border border-border text-[13px] font-semibold text-text-primary hover:bg-surface-elevated disabled:opacity-50 whitespace-nowrap">
        {busy ? 'Preparing…' : 'Download all my data'}
      </button>
    </div>
  )
}

/** "Cancel subscription": no refund, access to the end of the paid period, and what happens to the data. */
function CancelDialog({ open, companyId, accessEnd, inTrial, onClose, onDone }: {
  open: boolean; companyId: string; accessEnd: string | null; inTrial: boolean
  onClose: () => void; onDone: (text: string) => void | Promise<void>
}) {
  const [data, setData] = useState<'delete' | 'archive'>('delete')
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)

  async function confirm() {
    setBusy(true)
    setErr(null)
    const { data: res, error } = await createClient().rpc('billing_cancel', { p_company_id: companyId, p_data_choice: data, p_reason: reason || null })
    setBusy(false)
    if (error) { setErr(error.message); return }
    const end = (res as { cancel_at?: string } | null)?.cancel_at ?? accessEnd
    await onDone(`Cancelled. Everything keeps working until ${day(end)}, and you won't be charged again.`)
  }

  return (
    <ModalShell open={open} onClose={onClose} title="Cancel your KaiSync subscription?"
      footer={
        <div className="flex gap-2 justify-end">
          <button type="button" onClick={onClose} className="h-9 px-4 rounded-md border border-border text-[13px] font-semibold text-text-primary">Keep subscription</button>
          <button type="button" onClick={() => void confirm()} disabled={busy} className="h-9 px-4 rounded-md bg-red-600 text-white text-[13px] font-semibold disabled:opacity-50">
            {busy ? 'Cancelling…' : 'Cancel subscription'}
          </button>
        </div>
      }>
      <div className="space-y-3 text-[13px] text-text-primary">
        <p>
          {inTrial
            ? <>You are in your free trial, so nothing has been charged. Everything keeps working until <b>{day(accessEnd)}</b>.</>
            : <>Everything keeps working until <b>{day(accessEnd)}</b>, the end of the period you have paid for. There is no refund, and you won&apos;t be charged again.</>}
          {' '}After that the account becomes read-only.
        </p>
        <div>
          <p className="font-semibold mb-1.5">What should happen to your data?</p>
          <label className="flex gap-2 items-start rounded-md border border-border px-3 py-2 mb-1.5 cursor-pointer">
            <input type="radio" name="kaisync-cancel-data" checked={data === 'delete'} onChange={() => setData('delete')} className="mt-0.5" />
            <span><b>Delete it</b> 90 days after access ends.<span className="block text-[12px] text-text-secondary">We email you 30 and 7 days before.</span></span>
          </label>
          <label className="flex gap-2 items-start rounded-md border border-border px-3 py-2 cursor-pointer">
            <input type="radio" name="kaisync-cancel-data" checked={data === 'archive'} onChange={() => setData('archive')} className="mt-0.5" />
            <span><b>Keep it archived for 2 years</b> (free), so we can come back to it.<span className="block text-[12px] text-text-secondary">Not used for anything; deleted after 2 years, or sooner if you ask.</span></span>
          </label>
        </div>
        <p className="text-[12px] text-text-secondary">Before access ends, download anything you need to keep, such as payslips and reports. By law employers must keep payroll records for some years.</p>
        <label className="block">
          <span className="text-[12px] font-semibold text-text-secondary">Why are you leaving? (optional)</span>
          <textarea value={reason} onChange={e => setReason(e.target.value)} rows={2} className="mt-1 w-full rounded-md border border-border px-2 py-1.5 text-[13px] bg-surface text-text-primary" />
        </label>
        {err && <p className="text-[12.5px] text-error">{err}</p>}
        <p className="text-[12px] text-text-secondary">You can undo this any time before access ends. <a href="/refunds.html" target="_blank" rel="noreferrer" className="text-primary underline">Refund and cancellation policy</a></p>
      </div>
    </ModalShell>
  )
}

function Note({ tone, text }: { tone: 'ok' | 'warn' | 'error'; text: string }) {
  const cls = tone === 'ok' ? 'bg-emerald-50 text-emerald-900 border-emerald-200'
    : tone === 'warn' ? 'bg-amber-50 text-amber-900 border-amber-200'
      : 'bg-red-50 text-red-900 border-red-200'
  return <p className={`rounded-lg border px-3 py-2 text-[13px] ${cls}`}>{text}</p>
}
