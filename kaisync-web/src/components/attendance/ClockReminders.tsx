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

type Support = 'checking' | 'on' | 'off' | 'blocked' | 'ios_home' | 'unsupported' | 'not_required'

/**
 * Whether clock reminders apply to this worker ("Required to clock in: No" means no reminders, 29 Dec 2026).
 * Kept per employee so the Clock button can check it in the same tap without waiting.
 * If the check fails, the worker is treated as required (how it worked before).
 */
const clockRequiredFor = new Map<string, boolean>()
export async function loadClockRequired(ids: () => WorkerIds): Promise<boolean> {
  const { companyId, employeeId, token } = ids()
  if (!companyId || !employeeId) return true
  const known = clockRequiredFor.get(employeeId)
  if (known !== undefined) return known
  try {
    const { data, error } = await rpc('employee_clock_required', { p_company_id: companyId, p_employee_id: employeeId, p_session_token: token })
    if (error || typeof data !== 'boolean') return true
    clockRequiredFor.set(employeeId, data)
    return data
  } catch {
    return true
  }
}

async function savePush(ids: () => WorkerIds, sub: PushSubscription) {
  const { companyId, employeeId, token } = ids()
  const j = sub.toJSON() as { endpoint?: string; keys?: { p256dh?: string; auth?: string } }
  const { error } = await rpc('employee_save_push', {
    p_company_id: companyId, p_employee_id: employeeId, p_session_token: token,
    p_endpoint: j.endpoint, p_p256dh: j.keys?.p256dh, p_auth: j.keys?.auth, p_user_agent: navigator.userAgent,
  })
  if (error) throw new Error(error.message)
}

/** Listeners (the reminders bar) told when the Clock button changed the reminders. */
const REMINDERS_EVENT = 'kaisync:clock-reminders'

/**
 * Turns clock reminders on for this phone. Call it straight from a tap (the Clock in / out button, 23 Dec 2026):
 * the phone only shows its "Allow notifications?" question during a tap, so nothing is awaited before asking.
 */
export function ensureClockReminders(ids: () => WorkerIds): Promise<Support> {
  if (typeof window === 'undefined') return Promise.resolve('unsupported')
  const emp = ids().employeeId
  if (emp && clockRequiredFor.get(emp) === false) return Promise.resolve('not_required')
  if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) {
    return Promise.resolve(isIos() && !isStandalone() ? 'ios_home' : 'unsupported')
  }
  if (Notification.permission === 'denied') {
    window.dispatchEvent(new Event(REMINDERS_EVENT))
    return Promise.resolve('blocked')
  }
  const asked = Notification.permission === 'granted' ? Promise.resolve('granted' as NotificationPermission) : Notification.requestPermission()
  return asked.then(async perm => {
    let result: Support = perm === 'denied' ? 'blocked' : 'off'
    if (perm === 'granted') {
      try {
        const reg = await navigator.serviceWorker.ready
        let sub = await reg.pushManager.getSubscription()
        if (!sub) {
          const { data: key } = await rpc('push_public_key', {})
          if (typeof key === 'string' && key) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64ToBytes(key) as BufferSource })
        }
        if (sub) { await savePush(ids, sub); result = 'on' }
      } catch { result = 'off' }
    }
    window.dispatchEvent(new Event(REMINDERS_EVENT))
    return result
  }).catch(() => 'off' as Support)
}

/** "Get clock reminders" — hidden once this phone has them. */
export function ReminderSetupBar({ ids, ready }: { ids: () => WorkerIds; ready: boolean }) {
  const [state, setState] = useState<Support>('checking')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const [showIos, setShowIos] = useState(false)

  const check = useCallback(async () => {
    if (typeof window === 'undefined') return
    if (!(await loadClockRequired(ids))) { setState('not_required'); return }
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
  // The Clock button may have turned them on (or been blocked): look again.
  useEffect(() => {
    const again = () => { void check() }
    window.addEventListener(REMINDERS_EVENT, again)
    return () => window.removeEventListener(REMINDERS_EVENT, again)
  }, [check])

  async function save(sub: PushSubscription) {
    await savePush(ids, sub)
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

  if (!ready || state === 'checking' || state === 'on' || state === 'unsupported' || state === 'not_required') return null

  if (state === 'ios_home') {
    return (
      <div className="bg-blue-50 border border-blue-200 rounded-xl px-4 py-3 text-[13px] text-blue-800">
        <div className="flex items-center justify-between gap-2">
          <span className="font-semibold">Clock reminders are required: set them up on your iPhone</span>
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
        <b>Clock reminders are required, but they are blocked on this phone.</b> Open your browser settings → Site settings → Notifications, allow KaiSync, then come back.
      </div>
    )
  }

  return (
    <div className="bg-blue-50 border border-blue-200 rounded-xl px-4 py-3 flex items-center gap-3">
      <span className="material-icons text-blue-700 text-[20px]">notifications_active</span>
      <p className="flex-1 text-[13px] text-blue-800">
        <b>Turn on clock reminders.</b> Your company needs them on, so you never forget to clock in or out.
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

type ShiftStatus = { clocked_in?: boolean; clock_in?: string; last_in?: string; expected_finish?: string; overdue?: boolean; snoozed_until?: string | null }

/**
 * Past the expected finish (or from the "Still clocked in" reminder): two choices.
 *  - Still working: reminded again in an hour.
 *  - I forgot to clock out: pick the time you left (starts at the expected finish); saved straight away.
 * Shows by itself when someone opens the app past their finish, even without tapping a reminder.
 */
export function StillWorkingCard({ ids, ready, clockedIn, action, onSaved, onClose }: {
  ids: () => WorkerIds
  ready: boolean
  clockedIn: boolean
  /** What the reminder asked for: 'ask' | 'still' | 'forgot' (null = only when overdue). */
  action: string | null
  onSaved: () => void
  onClose: () => void
}) {
  const [status, setStatus] = useState<ShiftStatus | null>(null)
  const [mode, setMode] = useState<'ask' | 'forgot' | 'snoozed' | 'saved'>('ask')
  const [time, setTime] = useState('')
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const [savedText, setSavedText] = useState('')

  const load = useCallback(async () => {
    const { companyId, employeeId, token } = ids()
    if (!companyId || !employeeId) return
    const { data } = await rpc('employee_shift_status', { p_company_id: companyId, p_employee_id: employeeId, p_session_token: token })
    const st = (data && typeof data === 'object' ? data : null) as ShiftStatus | null
    setStatus(st)
    if (st?.expected_finish) setTime(t => t || st.expected_finish!)
  }, [ids])

  useEffect(() => { if (ready && clockedIn) void load() }, [ready, clockedIn, load])
  useEffect(() => {
    if (!ready || !clockedIn) return
    const timer = window.setInterval(() => { void load() }, 5 * 60_000)
    return () => window.clearInterval(timer)
  }, [ready, clockedIn, load])

  async function stillWorking() {
    const { companyId, employeeId, token } = ids()
    setBusy(true)
    setErr(null)
    const { error } = await rpc('employee_still_working', { p_company_id: companyId, p_employee_id: employeeId, p_session_token: token })
    setBusy(false)
    if (error) { setErr(error.message); return }
    setMode('snoozed')
    void load()
  }

  async function forgot() {
    const { companyId, employeeId, token } = ids()
    setBusy(true)
    setErr(null)
    const { data, error } = await rpc('employee_forgot_clock_out', {
      p_company_id: companyId, p_employee_id: employeeId, p_session_token: token, p_time: time, p_reason: reason || null,
    })
    setBusy(false)
    if (error) { setErr(error.message); return }
    const out = (data as { out?: string } | null)?.out ?? time
    setSavedText(`Clocked out at ${out}. Thanks: HR can see you gave this time.`)
    setMode('saved')
    onSaved()
  }

  // From the reminder's buttons.
  useEffect(() => {
    if (!ready || !clockedIn) return
    if (action === 'still' && mode === 'ask' && !busy) void stillWorking()
    if (action === 'forgot') setMode('forgot')
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [action, ready, clockedIn])

  if (mode === 'saved') {
    return (
      <div className="bg-emerald-50 border border-emerald-200 rounded-xl px-4 py-3 flex items-center justify-between gap-2">
        <p className="text-[13px] text-emerald-800">{savedText}</p>
        <button type="button" onClick={() => { setMode('ask'); onClose() }} className="text-[12px] font-semibold text-emerald-800 underline">OK</button>
      </div>
    )
  }
  if (!ready || !clockedIn) return null
  if (mode === 'snoozed') {
    return (
      <div className="bg-emerald-50 border border-emerald-200 rounded-xl px-4 py-3 flex items-center justify-between gap-2">
        <p className="text-[13px] text-emerald-800">Got it. We&apos;ll remind you again in an hour. Remember to clock out when you leave.</p>
        <button type="button" onClick={() => { setMode('ask'); onClose() }} className="text-[12px] font-semibold text-emerald-800 underline">OK</button>
      </div>
    )
  }
  const asked = action === 'ask' || action === 'still' || action === 'forgot'
  const overdue = !!status?.overdue && !status?.snoozed_until
  if (!asked && !overdue) return null

  return (
    <div className="bg-blue-50 border border-blue-200 rounded-xl px-4 py-3 space-y-2">
      <p className="text-[13px] text-blue-800">
        <b>Still clocked in.</b>{status?.expected_finish ? ` Your shift ended at ${status.expected_finish}.` : ''} Are you still working, or did you forget to clock out?
      </p>
      {mode === 'forgot' ? (
        <div className="space-y-2">
          <div className="flex gap-2 flex-wrap items-end">
            <label className="text-[12px] text-text-secondary font-semibold flex flex-col gap-1">I left at
              <input type="time" value={time} onChange={e => setTime(e.target.value)} className="h-10 px-2 border border-border rounded-lg text-[15px] font-semibold bg-surface text-text-primary" />
            </label>
            <label className="flex-1 min-w-[160px] text-[12px] text-text-secondary font-semibold flex flex-col gap-1">Reason (optional)
              <input value={reason} onChange={e => setReason(e.target.value)} placeholder="e.g. Phone battery died" className="h-10 px-2 border border-border rounded-lg text-[13px] bg-surface text-text-primary" />
            </label>
          </div>
          {err && <p className="text-[12px] text-red-600">{err}</p>}
          <div className="flex gap-2">
            <button type="button" onClick={() => setMode('ask')} className="h-10 px-4 rounded-lg border border-border bg-surface text-[13px] font-semibold text-text-primary">Back</button>
            <button type="button" disabled={busy || !time} onClick={() => void forgot()} className="flex-1 h-10 rounded-lg bg-blue-600 text-white text-[13px] font-semibold disabled:opacity-50">{busy ? 'Saving…' : 'Save my clock-out'}</button>
          </div>
          <p className="text-[11px] text-blue-800">HR can see that you gave this time.</p>
        </div>
      ) : (
        <>
          {err && <p className="text-[12px] text-red-600">{err}</p>}
          <div className="flex gap-2">
            <button type="button" disabled={busy} onClick={() => void stillWorking()} className="flex-1 h-10 rounded-lg bg-emerald-600 text-white text-[13px] font-semibold disabled:opacity-50">Still working</button>
            <button type="button" onClick={() => setMode('forgot')} className="flex-1 h-10 rounded-lg bg-amber-600 text-white text-[13px] font-semibold">I forgot to clock out</button>
          </div>
        </>
      )}
    </div>
  )
}

type LateQuestion = { punch_id: string; day: string; clock_in: string; shift_start: string; late_min: number }

/**
 * Clocked in 15+ minutes late today: "Were you here earlier?"
 *  - No: nothing changes and we don't ask again.
 *  - Yes: the time they arrived (not before the shift start) and a reason go to HR. The clock-in stays at the
 *    real tap time until HR approves.
 */
export function LateArrivalCard({ ids, ready, version }: {
  ids: () => WorkerIds
  ready: boolean
  /** Changes when they clock in, so the question is checked again. */
  version: string
}) {
  const [q, setQ] = useState<LateQuestion | null>(null)
  const [mode, setMode] = useState<'ask' | 'earlier' | 'sent' | 'gone'>('ask')
  const [time, setTime] = useState('')
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)

  const load = useCallback(async () => {
    const { companyId, employeeId, token } = ids()
    if (!companyId || !employeeId) return
    const { data } = await rpc('employee_late_in_question', { p_company_id: companyId, p_employee_id: employeeId, p_session_token: token })
    const next = (data && typeof data === 'object' ? data : null) as LateQuestion | null
    setQ(next)
    if (next) setTime(t => t || next.shift_start)
  }, [ids])

  useEffect(() => { if (ready) void load() }, [ready, version, load])

  async function answer(claimed: boolean) {
    if (!q) return
    const { companyId, employeeId, token } = ids()
    setBusy(true)
    setErr(null)
    const { error } = await rpc('employee_answer_late_in', {
      p_company_id: companyId, p_employee_id: employeeId, p_session_token: token,
      p_punch_id: q.punch_id, p_claimed: claimed, p_time: claimed ? time : null, p_reason: claimed ? reason : null,
    })
    setBusy(false)
    if (error) { setErr(error.message); return }
    setMode(claimed ? 'sent' : 'gone')
  }

  if (mode === 'sent' && q) {
    return (
      <div className="bg-emerald-50 border border-emerald-200 rounded-xl px-4 py-3 flex items-center justify-between gap-2">
        <p className="text-[13px] text-emerald-800">Sent to HR. If they approve, your clock-in changes to {time}. Until then it stays at {q.clock_in}.</p>
        <button type="button" onClick={() => { setMode('gone'); setQ(null) }} className="text-[12px] font-semibold text-emerald-800 underline">OK</button>
      </div>
    )
  }
  if (!ready || !q || mode === 'gone') return null

  return (
    <div className="bg-amber-50 border border-amber-200 rounded-xl px-4 py-3 space-y-2">
      <p className="text-[13px] text-amber-800">
        <b>You clocked in at {q.clock_in}.</b> Your shift started at {q.shift_start}. Were you here before {q.clock_in}?
      </p>
      {mode === 'earlier' ? (
        <div className="space-y-2">
          <div className="flex gap-2 flex-wrap items-end">
            <label className="text-[12px] text-text-secondary font-semibold flex flex-col gap-1">I arrived at
              <input type="time" value={time} min={q.shift_start} max={q.clock_in} onChange={e => setTime(e.target.value)} className="h-10 px-2 border border-border rounded-lg text-[15px] font-semibold bg-surface text-text-primary" />
            </label>
            <label className="flex-1 min-w-[160px] text-[12px] text-text-secondary font-semibold flex flex-col gap-1">Why didn&apos;t you clock in then?
              <input value={reason} onChange={e => setReason(e.target.value)} placeholder="e.g. Phone battery died" className="h-10 px-2 border border-border rounded-lg text-[13px] bg-surface text-text-primary" />
            </label>
          </div>
          {err && <p className="text-[12px] text-red-600">{err}</p>}
          <div className="flex gap-2">
            <button type="button" onClick={() => { setMode('ask'); setErr(null) }} className="h-10 px-4 rounded-lg border border-border bg-surface text-[13px] font-semibold text-text-primary">Back</button>
            <button type="button" disabled={busy || !time || !reason.trim()} onClick={() => void answer(true)} className="flex-1 h-10 rounded-lg bg-blue-600 text-white text-[13px] font-semibold disabled:opacity-50">{busy ? 'Sending…' : 'Send to HR'}</button>
          </div>
          <p className="text-[11px] text-amber-800">HR checks this before your hours change. They can see your reminders and when you opened the app.</p>
        </div>
      ) : (
        <>
          {err && <p className="text-[12px] text-red-600">{err}</p>}
          <div className="flex gap-2">
            <button type="button" disabled={busy} onClick={() => void answer(false)} className="flex-1 h-10 rounded-lg border border-border bg-surface text-[13px] font-semibold text-text-primary disabled:opacity-50">No, I arrived at {q.clock_in}</button>
            <button type="button" onClick={() => setMode('earlier')} className="flex-1 h-10 rounded-lg bg-amber-600 text-white text-[13px] font-semibold">I was here earlier</button>
          </div>
        </>
      )}
    </div>
  )
}
