'use client'

/**
 * Onboarding on the employee profile (30 Dec 2026): automatic checks from what KaiSync holds, and the company's own
 * items that HR ticks (who and when recorded). HR can also edit the company's list here. HR / owner only.
 */
import { useCallback, useEffect, useState } from 'react'
import { createClient } from '@/lib/supabase/client'
import { PERSON_COLS, automaticChecks, onboardingProgress, type OnboardingCheck, type OnboardingPerson } from '@/lib/onboarding'

type Item = { id: string; label: string; sort_order: number; is_active: boolean }
type Tick = { item_id: string; note: string | null; done_at: string; done_by_name: string | null }

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const rpc = (fn: string, args: Record<string, unknown>) => (createClient().rpc as any)(fn, args) as Promise<{ error: { message: string } | null }>
const whenSaved = (ts: string) => new Date(ts).toLocaleDateString('en-ZA', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Africa/Johannesburg' })
const ERRORS: Record<string, string> = { NOT_ALLOWED: 'Only HR or the owner can do this.', BAD_LABEL: 'Give the item a name (2 to 120 characters).', TOO_MANY: 'A company can have up to 40 items.', NOT_FOUND: 'Item not found.' }
const errText = (m: string) => { const k = Object.keys(ERRORS).find(x => m.includes(x)); return k ? ERRORS[k] : m }

export function OnboardingCard({ employeeId, refreshKey = '' }: { employeeId: string; refreshKey?: string }) {
  const [companyId, setCompanyId] = useState<string | null>(null)
  const [canAct, setCanAct] = useState(false)
  const [checks, setChecks] = useState<OnboardingCheck[]>([])
  const [items, setItems] = useState<Item[]>([])
  const [ticks, setTicks] = useState<Map<string, Tick>>(new Map())
  const [notes, setNotes] = useState<Record<string, string>>({})
  const [editList, setEditList] = useState(false)
  const [newLabel, setNewLabel] = useState('')
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)

  const load = useCallback(async () => {
    const supabase = createClient()
    const { data: e } = await supabase.from('employees').select(`company_id, ${PERSON_COLS}`).eq('id', employeeId).maybeSingle()
    if (!e) return
    const cid = (e as { company_id: string }).company_id
    const { data: role } = await supabase.rpc('get_my_role', { p_company_id: cid })
    const hr = role === 'owner' || role === 'hr'
    setCompanyId(cid); setCanAct(hr)
    if (!hr) return
    const [docs, it, tk] = await Promise.all([
      supabase.from('employee_documents').select('document_type').eq('employee_id', employeeId),
      supabase.from('company_onboarding_items' as never).select('id, label, sort_order, is_active').eq('company_id', cid).order('sort_order'),
      supabase.from('employee_onboarding_ticks' as never).select('item_id, note, done_at, done_by_name').eq('employee_id', employeeId),
    ])
    setChecks(automaticChecks(e as unknown as OnboardingPerson, ((docs.data ?? []) as { document_type: string }[]).map(d => d.document_type)))
    setItems(it.error ? [] : (it.data ?? []) as unknown as Item[])
    setTicks(new Map((tk.error ? [] : (tk.data ?? []) as unknown as Tick[]).map(t => [t.item_id, t])))
  }, [employeeId])
  useEffect(() => { void load() }, [load, refreshKey]) // eslint-disable-line react-hooks/set-state-in-effect

  async function run(fn: string, args: Record<string, unknown>, ok: string) {
    setBusy(true); setMsg(null)
    const { error } = await rpc(fn, args)
    setBusy(false)
    if (error) { setMsg({ ok: false, text: errText(error.message) }); return false }
    setMsg({ ok: true, text: ok }); await load(); return true
  }

  if (!canAct || !companyId) return null
  const active = items.filter(i => i.is_active)
  // A ticked item that was switched off later still counts as done for this person.
  const shown = items.filter(i => i.is_active || ticks.has(i.id))
  const prog = onboardingProgress(checks, active.map(i => i.id), new Set(ticks.keys()))
  const th = 'text-left px-2 py-1.5 text-[11.5px] font-semibold text-text-primary bg-primary/10 whitespace-nowrap'
  const td = 'px-2 py-1.5 text-[12.5px] border-b border-divider align-top'
  const inp = 'h-7 rounded-md border border-border bg-surface px-1.5 text-[12px]'

  return (
    <div className="bg-surface border border-divider rounded-lg overflow-hidden mt-3">
      <div className="px-4 py-3 border-b border-divider flex flex-wrap items-center justify-between gap-2">
        <p className="text-[14px] font-semibold text-text-primary">Onboarding</p>
        <span className={`text-[12.5px] font-medium ${prog.done === prog.total ? 'text-[#166534]' : 'text-[#92400E]'}`}>{prog.done} of {prog.total} done</span>
      </div>
      <div className="p-4 space-y-3 overflow-x-auto">
        {msg && <p className={`text-[12.5px] ${msg.ok ? 'text-[#166534]' : 'text-[#991B1B]'}`}>{msg.text}</p>}
        <table className="w-full border-collapse">
          <thead><tr><th className={th}>Checked by KaiSync</th><th className={th}>Status</th><th className={th}>Where to fix</th></tr></thead>
          <tbody>{checks.map(c => (
            <tr key={c.key}>
              <td className={td}>{c.label}</td>
              <td className={`${td} font-medium ${c.done ? 'text-[#166534]' : 'text-[#991B1B]'}`}>{c.done ? 'Done' : 'Missing'}</td>
              <td className={`${td} text-text-secondary`}>{c.done ? '' : c.where}</td>
            </tr>
          ))}</tbody>
        </table>

        <table className="w-full border-collapse">
          <thead><tr><th className={th}>Company items</th><th className={th}>Done</th><th className={th}>Note</th><th className={th}>By</th></tr></thead>
          <tbody>
            {shown.length === 0 && <tr><td className={`${td} text-text-secondary`} colSpan={4}>No company items yet. Add your own below (e.g. safety induction done, PPE issued, policies signed).</td></tr>}
            {shown.map(i => {
              const t = ticks.get(i.id)
              return (
                <tr key={i.id}>
                  <td className={td}>{i.label}{!i.is_active && <span className="text-[11px] text-text-secondary"> (no longer on the list)</span>}</td>
                  <td className={td}><input type="checkbox" aria-label={`Done: ${i.label}`} disabled={busy} checked={!!t}
                    onChange={e => void run('hr_set_onboarding_tick', { p_employee_id: employeeId, p_item_id: i.id, p_done: e.target.checked, p_note: notes[i.id] ?? t?.note ?? '' }, e.target.checked ? `Ticked: ${i.label}` : `Unticked: ${i.label}`)} /></td>
                  <td className={td}>{t ? (t.note ?? '') : <input aria-label={`Note for ${i.label}`} className={`${inp} w-48`} maxLength={300} placeholder="Optional, saved with the tick" value={notes[i.id] ?? ''} onChange={e => setNotes(n => ({ ...n, [i.id]: e.target.value }))} />}</td>
                  <td className={td}>{t ? <>{t.done_by_name ?? '—'}<div className="text-[11px] text-text-secondary">{whenSaved(t.done_at)}</div></> : ''}</td>
                </tr>
              )
            })}
          </tbody>
        </table>

        {!editList ? (
          <button type="button" onClick={() => { setEditList(true); setMsg(null) }} className="text-[12px] text-primary underline">Edit the company&apos;s list</button>
        ) : (
          <div className="border-l-2 border-l-primary pl-3 space-y-1.5">
            <p className="text-[12.5px] font-semibold text-text-primary">Company list (for everyone in the company)</p>
            {items.map(i => (
              <div key={i.id} className="flex flex-wrap items-center gap-2">
                <input aria-label="Item name" className={`${inp} w-64`} maxLength={120} defaultValue={i.label} id={`ob-${i.id}`} />
                <label className="text-[12px] flex items-center gap-1"><input type="checkbox" defaultChecked={i.is_active} id={`ob-a-${i.id}`} /> On the list</label>
                <button type="button" disabled={busy} className="text-[12px] text-primary underline" onClick={() => {
                  const label = (document.getElementById(`ob-${i.id}`) as HTMLInputElement).value
                  const on = (document.getElementById(`ob-a-${i.id}`) as HTMLInputElement).checked
                  void run('hr_save_onboarding_item', { p_company_id: companyId, p_id: i.id, p_label: label, p_active: on }, 'Item saved.')
                }}>Save</button>
              </div>
            ))}
            <div className="flex flex-wrap items-center gap-2">
              <input aria-label="New item" className={`${inp} w-64`} maxLength={120} placeholder="New item, e.g. Safety induction done" value={newLabel} onChange={e => setNewLabel(e.target.value)} />
              <button type="button" disabled={busy || newLabel.trim().length < 2} onClick={async () => { if (await run('hr_save_onboarding_item', { p_company_id: companyId, p_id: null, p_label: newLabel, p_active: true }, 'Item added.')) setNewLabel('') }} className="h-7 px-2.5 rounded-md bg-primary text-white text-[12px] disabled:opacity-50">Add</button>
              <button type="button" onClick={() => setEditList(false)} className="text-[12px] text-text-secondary">Close</button>
            </div>
            <p className="text-[11.5px] text-text-secondary">Items are taken off the list, never deleted, so ticks already given keep their meaning.</p>
          </div>
        )}
      </div>
    </div>
  )
}
