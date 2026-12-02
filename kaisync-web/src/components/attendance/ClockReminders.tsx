'use client'

/**
 * Worker side of clock reminders (employee overview):
 *  - "Get clock reminders" bar until this phone allows them (iPhone: add to Home Screen first).
 *  - "You didn't clock out on …. What time did you leave?" for a shift closed at midnight.
 *  - "Working late?" with Still working / Clock out, opened from the "Still clocked in" reminder.
 */

import { useCallback, useEffect, useState } from 'react'
import { createClient } from '@/lib/supabase/client'

export type WorkerIds = { companyId: string | null; employeeId: string | null; token: string | null }

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const rpc = (fn: string, args: Record<string, unknown>) => (createClient().rpc as any)(fn, args) as Promise<{ data: unknown; error: { message: string } | null }>

function b64ToBytes(b64: string): Uint8Array {
  const pad = '='.repeat((4 - (b64.length % 4)) % 4)
  const raw = atob((b64 + pad).replace(/-/g, '+').replace(/_/g, '/'))
  return Uint8Array.from(raw, c => c.charCodeAt(0))
}

function isIos(): boolean {
  if (typeof navigator === 'undefined') return false
  return /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
}
function isStandalone(): boolean {
  if (typeof window === 'undefined') return false
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return window.matchMedia?.('(display-mode: standalone)').matches || (navigator as any).standalone === true
}

type Support = 'checking' | 'on' | 'off' | 'blocked' | 'ios_home' | 'unsupported'

/** "Get clock reminders" — hidden once this phone has them. */
export function ReminderSetupBar({ ids, ready }: { ids: () => WorkerIds; ready: boolean }) {
  const [state, setState] = useState<Support>('checking')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const [showIos, setShowIos] = useState(false)

  const check = useCallback(async () => {
    if (typeof window === 'undefined') return
    if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) {
      setState(isIos() && !isStandalone() ? 'ios_home' : 'unsupported')
      return
    }
    if (Notification.permission === 'denied') { setState('blocked'); return }
    const { companyId, employeeId, token } = ids()
    if (!companyId || !employeeId) return
    try {
      const reg = await navigator.serviceWorker.ready
      const sub = await reg.pushManager.getSubscription()
      if (!sub || Notification.permission !== 'granted') { setState('off'); return }
      const { data } = await rpc('employee_push_status', { p_company_id: companyId, p_employee_id: employeeId, p_session_token: token, p_endpoint: sub.endpoint })
      if (data === true) setState('on')
      else { await save(sub); setState('on') }
    } catch {
      setState('off')
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ids])

  useEffect(() => { if (ready) void check() }, [ready, check])

  async function save(sub: PushSubscription) {
    const { companyId, employeeId, token } = ids()
    const j = sub.toJSON() as { endpoint?: string; keys?: { p256dh?: string; auth?: string } }
    const { error } = await rpc('employee_save_push', {
      p_company_id: companyId, p_employee_id: employeeId, p_session_token: token,
      p_endpoint: j.endpoint, p_p256dh: j.keys?.p256dh, p_auth: j.keys?.auth, p_user_agent: navigator.userAgent,
    })
    if (error) throw new Error(error.message)
  }

  async function turnOn() {
    setBusy(true)
    setErr(null)
    try {
      const perm = await Notification.requestPermission()
      if (perm !== 'granted') { setState(perm === 'denied' ? 'blocked' : 'off'); setBusy(false); return }
      const { data: key } = await rpc('push_public_key', {})
      if (typeof key !== 'string' || !key) throw new Error('Reminders are not ready yet. Try again in 5 minutes.')
      const reg = await navigator.serviceWorker.ready
      let sub = await reg.pushManager.getSubscription()
      if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64ToBytes(key) as BufferSource })
      await save(sub)
      setState('on')
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Could not turn reminders on.')
    }
    setBusy(false)
  }

  if (!ready || state === 'checking' || state === 'on' || state === 'unsupported') return null

  if (state === 'ios_home') {
    return (
      <div className="bg-blue-50 border border-blue-200 rounded-xl px-4 py-3 text-[13px] text-blue-800">
        <div className="flex items-center justify-between gap-2">
          <span className="font-semibold">Get clock reminders on your iPhone</span>
          <button type="button" onClick={() => setShowIos(v => !v)} className="text-[12px] font-semibold underline">{showIos ? 'Hide' : 'How?'}</button>
        </div>
        {showIos && (
          <ol className="mt-2 space-y-1 list-decimal list-inside text-[12.5px]">
            <li>Tap the <b>Share</b> button at the bottom of Safari (the square with an arrow).</li>
            <li>Tap <b>Add to Home Screen</b>, then <b>Add</b>.</li>
            <li>Open KaiSync from the new icon on your home screen, and tap <b>Get reminders</b>.</li>
          </ol>
        )}
      </div>
    )
  }

  if (state === 'blocked') {
    return (
      <div className="bg-amber-50 border border-amber-200 rounded-xl px-4 py-3 text-[12.5px] text-amber-800">
        <b>Clock reminders are blocked on this phone.</b> Open your browser settings → Site settings → Notifications, and allow KaiSync.
      </div>
    )
  }

  return (
    <div className="bg-blue-50 border border-blue-200 rounded-xl px-4 py-3 flex items-center gap-3">
      <span className="material-icons text-blue-700 text-[20px]">notifications_active</span>
      <p className="flex-1 text-[13px] text-blue-800">
        <b>Get clock reminders</b> so you never forget to clock in or out.
        {err && <span className="block text-red-600 text-[12px] mt-0.5">{err}</span>}
      </p>
      <button type="button" disabled={busy} onClick={() => void turnOn()} className="h-9 px-3 rounded-lg bg-blue-600 text-white text-[13px] font-semibold disabled:opacity-50 whitespace-nowrap">
        {busy ? 'Turning on…' : 'Get reminders'}
      </button>
    </div>
  )
}

type Question = { id: string; day: string; clock_in: string }

/** Next morning: a shift closed at midnight asks for the real finish time (HR approves it). */
export function FinishTimeCard({ ids, ready, onDone }: { ids: () => WorkerIds; ready: boolean; onDone?: () => void }) {
  const [q, setQ] = useState<Question | null>(null)
  const [time, setTime] = useState('')
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const [thanks, setThanks] = useState(false)

  const load = useCallback(async () => {
    const { companyId, employeeId, token } = ids()
    if (!companyId || !employeeId) return
    const { data } = await rpc('employee_finish_question', { p_company_id: companyId, p_employee_id: employeeId, p_session_token: token })
    setQ(data && typeof data === 'object' ? data as Question : null)
  }, [ids])

  useEffect(() => { if (ready) void load() }, [ready, load])

  async function send() {
    if (!q) return
    const { companyId, employeeId, token } = ids()
    setBusy(true)
    setErr(null)
    const { error } = await rpc('employee_give_finish_time', {
      p_company_id: companyId, p_employee_id: employeeId, p_session_token: token,
      p_approval_id: q.id, p_time: time, p_reason: reason || null,
    })
    setBusy(false)
    if (error) { setErr(error.message); return }
    setThanks(true)
    setTime('')
    setReason('')
    await load()
    onDone?.()
  }

  if (thanks && !q) {
    return <p className="bg-emerald-50 border border-emerald-200 rounded-xl px-4 py-3 text-[13px] text-emerald-800">Thanks. HR will check the time before payroll.</p>
  }
  if (!ready || !q) return null
  const day = new Date(`${q.day}T12:00:00`).toLocaleDateString('en-ZA', { weekday: 'short', day: 'numeric', month: 'short' })
  return (
    <div className="bg-amber-50 border border-amber-200 rounded-xl px-4 py-3 space-y-2">
      <p className="text-[13px] text-amber-800 font-semibold">You didn&apos;t clock out on {day}. What time did you leave?</p>
      <p className="text-[12px] text-amber-800">You clocked in at {q.clock_in}.</p>
      <div className="flex gap-2 flex-wrap items-end">
        <label className="text-[12px] text-text-secondary font-semibold flex flex-col gap-1">I left at
          <input type="time" value={time} onChange={e => setTime(e.target.value)} className="h-10 px-2 border border-border rounded-lg text-[15px] font-semibold bg-surface text-text-primary" />
        </label>
        <label className="flex-1 min-w-[160px] text-[12px] text-text-secondary font-semibold flex flex-col gap-1">Reason (optional)
          <input value={reason} onChange={e => setReason(e.target.value)} placeholder="e.g. Phone battery died" className="h-10 px-2 border border-border rounded-lg text-[13px] bg-surface text-text-primary" />
        </label>
      </div>
      {err && <p className="text-[12px] text-red-600">{err}</p>}
      <button type="button" disabled={busy || !time} onClick={() => void send()} className="w-full h-10 rounded-lg bg-blue-600 text-white text-[13px] font-semibold disabled:opacity-50">
        {busy ? 'Saving…' : 'Save'}
      </button>
      <p className="text-[11px] text-amber-800">HR checks the time you give before payroll.</p>
    </div>
  )
}

/** From the "Still clocked in" reminder: one tap for overtime, or clock out. */
export function StillWorkingCard({ ids, open, auto = false, onClockOut, onClose }: {
  ids: () => WorkerIds
  open: boolean
  /** Opened from the reminder's "Still working" button: save it straight away. */
  auto?: boolean
  onClockOut: () => void
  onClose: () => void
}) {
  const [busy, setBusy] = useState(false)
  const [done, setDone] = useState(false)
  const [err, setErr] = useState<string | null>(null)

  async function stillWorking() {
    const { companyId, employeeId, token } = ids()
    setBusy(true)
    setErr(null)
    const { error } = await rpc('employee_still_working', { p_company_id: companyId, p_employee_id: employeeId, p_session_token: token })
    setBusy(false)
    if (error) { setErr(error.message); return }
    setDone(true)
  }

  useEffect(() => {
    if (open && auto && !done && !busy) void stillWorking()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, auto])

  if (done) {
    return (
      <div className="bg-emerald-50 border border-emerald-200 rounded-xl px-4 py-3 flex items-center justify-between gap-2">
        <p className="text-[13px] text-emerald-800">Got it, no more reminders today. Remember to clock out when you leave.</p>
        <button type="button" onClick={onClose} className="text-[12px] font-semibold text-emerald-800 underline">OK</button>
      </div>
    )
  }
  if (!open) return null
  return (
    <div className="bg-blue-50 border border-blue-200 rounded-xl px-4 py-3 space-y-2">
      <p className="text-[13px] text-blue-800"><b>Working late?</b> That&apos;s fine. Tap &quot;Still working&quot; and we won&apos;t remind you again today. Overtime counts as normal.</p>
      {err && <p className="text-[12px] text-red-600">{err}</p>}
      <div className="flex gap-2">
        <button type="button" disabled={busy} onClick={() => void stillWorking()} className="flex-1 h-10 rounded-lg bg-emerald-600 text-white text-[13px] font-semibold disabled:opacity-50">Still working</button>
        <button type="button" onClick={() => { onClose(); onClockOut() }} className="flex-1 h-10 rounded-lg bg-red-600 text-white text-[13px] font-semibold">Clock out now</button>
      </div>
    </div>
  )
}
