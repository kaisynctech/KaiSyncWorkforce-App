'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import { createClient } from '@/lib/supabase/client'
import { loadLeaveSettings, resolveLeaveTypeOptions, type LeaveSettingsMap } from '@/lib/leave-settings'
import {
  applyBalanceEdit, balanceKey, computeBalance, fmtDays, loadLeaveBalances, saveLeaveBalance, setLeaveExpiry, withSaved,
  type LeaveBalance,
} from '@/lib/leave-balances'

type Person = { id: string; name: string; surname: string; employee_number: string | null }

const cell = 'h-7 w-16 bg-surface border border-border rounded-sm px-1.5 text-right text-[12px] text-text-primary outline-none focus:border-primary'
const dateCell = 'h-7 w-[8.5rem] bg-surface border border-border rounded-sm px-1.5 text-[12px] text-text-primary outline-none focus:border-primary'
const today = () => new Date().toISOString().slice(0, 10)

function statusOf(b: LeaveBalance): { label: string; cls: string } {
  if (b.expiresOn && b.expiresOn < today()) return { label: 'Expired', cls: 'bg-red-100 text-red-700' }
  if (b.remaining <= 0) return { label: 'None left', cls: 'bg-red-100 text-red-700' }
  if (b.remaining <= 3) return { label: 'Low', cls: 'bg-amber-100 text-amber-700' }
  return { label: 'OK', cls: 'bg-green-100 text-green-700' }
}

function expiryNote(expiresOn: string | null): string | null {
  if (!expiresOn) return null
  const days = Math.round((new Date(`${expiresOn}T00:00:00`).getTime() - new Date(`${today()}T00:00:00`).getTime()) / 86400000)
  if (days < 0 || days > 30) return null
  return days === 0 ? 'expires today' : `expires in ${days} day${days === 1 ? '' : 's'}`
}

/** A number box that saves when HR leaves it. */
function DaysInput({ value, onCommit, disabled }: { value: number; onCommit: (n: number) => Promise<boolean>; disabled?: boolean }) {
  const [text, setText] = useState(fmtDays(value))
  useEffect(() => { setText(fmtDays(value)) }, [value]) // eslint-disable-line react-hooks/set-state-in-effect
  return (
    <input
      type="number" min="0" max="366" step="0.5" value={text} disabled={disabled}
      onChange={e => setText(e.target.value)}
      onBlur={() => {
        const n = Number(text)
        if (text.trim() === '' || !Number.isFinite(n)) { setText(fmtDays(value)); return }
        if (Math.abs(n - value) < 0.005) return
        void onCommit(n).then(ok => { if (!ok) setText(fmtDays(value)) })
      }}
      onKeyDown={e => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur() }}
      className={cell}
    />
  )
}

function ExpiryDialog({
  typeLabel, selectedCount, totalCount, busy, onClose, onApply,
}: {
  typeLabel: string | null
  selectedCount: number
  totalCount: number
  busy: boolean
  onClose: () => void
  onApply: (date: string | null, allTypes: boolean, onlySelected: boolean) => void
}) {
  const [date, setDate] = useState('')
  const [allTypes, setAllTypes] = useState(typeLabel == null)
  const [onlySelected, setOnlySelected] = useState(false)
  const count = onlySelected ? selectedCount : totalCount
  return (
    <div className="fixed inset-0 z-50 bg-black/30 flex items-center justify-center p-4" onClick={onClose}>
      <div className="w-full max-w-sm bg-surface rounded-lg border border-divider shadow-xl" onClick={e => e.stopPropagation()}>
        <p className="px-4 py-3 border-b border-divider text-[14px] font-semibold text-text-primary">Set expiry date</p>
        <div className="p-4 space-y-3 text-[13px]">
          <label className="block">
            <span className="text-[12px] text-text-secondary">Expires on</span>
            <input type="date" value={date} onChange={e => setDate(e.target.value)} className="mt-1 h-9 w-full bg-surface border border-border rounded-sm px-2 text-[13px] outline-none focus:border-primary" />
            <span className="text-[11px] text-text-secondary">Leave it empty to remove the expiry date.</span>
          </label>
          {typeLabel != null && (
            <div>
              <p className="text-[12px] text-text-secondary mb-1">Leave type</p>
              <label className="flex items-center gap-2"><input type="radio" checked={!allTypes} onChange={() => setAllTypes(false)} /> {typeLabel}</label>
              <label className="flex items-center gap-2"><input type="radio" checked={allTypes} onChange={() => setAllTypes(true)} /> All leave types</label>
            </div>
          )}
          {totalCount > 1 && (
            <div>
              <p className="text-[12px] text-text-secondary mb-1">Employees</p>
              <label className="flex items-center gap-2"><input type="radio" checked={!onlySelected} onChange={() => setOnlySelected(false)} /> All employees ({totalCount})</label>
              <label className={`flex items-center gap-2 ${selectedCount === 0 ? 'opacity-50' : ''}`}>
                <input type="radio" disabled={selectedCount === 0} checked={onlySelected} onChange={() => setOnlySelected(true)} /> Only the {selectedCount} selected
              </label>
            </div>
          )}
        </div>
        <div className="px-4 py-3 border-t border-divider flex justify-end gap-2">
          <button type="button" onClick={onClose} className="h-8 px-3 rounded-sm border border-border text-[13px]">Cancel</button>
          <button type="button" disabled={busy || count === 0} onClick={() => onApply(date || null, allTypes, onlySelected)}
            className="h-8 px-3 rounded-sm bg-primary text-white text-[13px] font-medium disabled:opacity-50">
            {busy ? 'Saving…' : count === 1 ? 'Set for 1 employee' : `Set for ${count} employees`}
          </button>
        </div>
      </div>
    </div>
  )
}

/**
 * Leave balances HR can edit.
 * mode "company": every employee, one leave type at a time (Leave and Payroll tabs).
 * mode "employee": one person, every leave type (profile and payslip).
 */
export function LeaveBalancesTable({
  companyId, employeeId, onChanged,
}: {
  companyId: string
  employeeId?: string
  onChanged?: () => void
}) {
  const single = !!employeeId
  const [people, setPeople] = useState<Person[]>([])
  const [settings, setSettings] = useState<LeaveSettingsMap>({})
  const [balances, setBalances] = useState<Map<string, LeaveBalance>>(new Map())
  const [loading, setLoading] = useState(true)
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)
  const [typeKey, setTypeKey] = useState('Annual Leave')
  const [search, setSearch] = useState('')
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [dialog, setDialog] = useState(false)
  const [busy, setBusy] = useState(false)

  const load = useCallback(async () => {
    const supabase = createClient()
    const peopleQ = supabase.from('employees').select('id, name, surname, employee_number').eq('company_id', companyId).eq('is_active', true)
    const [s, p, b] = await Promise.all([
      loadLeaveSettings(supabase, companyId),
      single ? supabase.from('employees').select('id, name, surname, employee_number').eq('id', employeeId!).eq('company_id', companyId) : peopleQ.order('surname'),
      loadLeaveBalances(supabase, companyId, employeeId),
    ])
    if (s.ok) setSettings(s.data)
    setPeople(((p.data ?? []) as Person[]))
    setBalances(b.balances)
    if (b.error) setMsg({ ok: false, text: b.error })
    setLoading(false)
  }, [companyId, employeeId, single])

  useEffect(() => { void load() }, [load]) // eslint-disable-line react-hooks/set-state-in-effect

  const types = useMemo(() => resolveLeaveTypeOptions(settings).filter(t => t.key !== 'Unpaid Leave'), [settings])
  const defaultFor = useCallback((key: string) => types.find(t => t.key === key)?.annualDays ?? 0, [types])
  const balanceOf = (personId: string, key: string) => {
    return computeBalance(balances.get(balanceKey(personId, key)), defaultFor(key))
  }

  async function commit(personId: string, key: string, b: LeaveBalance, field: 'annual' | 'used' | 'remaining' | 'expires', value: number | string | null): Promise<boolean> {
    setMsg(null)
    let annual = b.annual
    let usedBefore = b.usedBefore
    let expires = b.expiresOn
    if (field === 'expires') expires = (value as string) || null
    else {
      const res = applyBalanceEdit(b, field, value as number)
      if ('error' in res) { setMsg({ ok: false, text: res.error }); return false }
      annual = res.annual
      usedBefore = res.usedBefore
    }
    const err = await saveLeaveBalance(createClient(), personId, key, annual, usedBefore, expires)
    if (err) { setMsg({ ok: false, text: err }); return false }
    const next = new Map(balances)
    next.set(balanceKey(personId, key), withSaved(b, annual, usedBefore, expires))
    setBalances(next)
    onChanged?.()
    return true
  }

  async function applyExpiry(date: string | null, allTypes: boolean, onlySelected: boolean) {
    setBusy(true)
    setMsg(null)
    const defaults: Record<string, number> = {}
    for (const t of (allTypes || single ? types : types.filter(t => t.key === typeKey))) defaults[t.key] = t.annualDays
    const ids = single ? [employeeId!] : onlySelected ? Array.from(selected) : null
    const res = await setLeaveExpiry(createClient(), companyId, defaults, ids, date)
    setBusy(false)
    if ('error' in res) { setMsg({ ok: false, text: res.error }); return }
    setDialog(false)
    setMsg({ ok: true, text: date ? 'Expiry date saved.' : 'Expiry date removed.' })
    await load()
    onChanged?.()
  }

  const shownPeople = people.filter(p => {
    const q = search.trim().toLowerCase()
    return !q || `${p.name} ${p.surname} ${p.employee_number ?? ''}`.toLowerCase().includes(q)
  })

  if (loading) return <p className="p-4 text-[13px] text-text-secondary">Loading leave balances…</p>

  const head = (
    <tr className="border-b border-divider bg-surface-elevated">
      {!single && <th className="w-8 px-3 py-2"><input type="checkbox" aria-label="Select all"
        checked={shownPeople.length > 0 && shownPeople.every(p => selected.has(p.id))}
        onChange={e => setSelected(e.target.checked ? new Set(shownPeople.map(p => p.id)) : new Set())} /></th>}
      <th className="text-left px-3 py-2 text-[11px] font-semibold text-text-secondary">{single ? 'Leave type' : 'Employee'}</th>
      <th className="text-right px-3 py-2 text-[11px] font-semibold text-text-secondary">Annual (days)</th>
      <th className="text-right px-3 py-2 text-[11px] font-semibold text-text-secondary">Used</th>
      <th className="text-right px-3 py-2 text-[11px] font-semibold text-text-secondary">Remaining</th>
      <th className="text-left px-3 py-2 text-[11px] font-semibold text-text-secondary">Expires</th>
      <th className="text-left px-3 py-2 text-[11px] font-semibold text-text-secondary">Status</th>
    </tr>
  )

  const line = (rowKey: string, personId: string, key: string, title: React.ReactNode) => {
    const b = balanceOf(personId, key)
    const st = statusOf(b)
    const note = expiryNote(b.expiresOn)
    return (
      <tr key={rowKey} className={`border-b border-divider last:border-0 ${selected.has(personId) && !single ? 'bg-amber-50' : ''}`}>
        {!single && <td className="px-3 py-1.5"><input type="checkbox" checked={selected.has(personId)} onChange={e => {
          const next = new Set(selected); if (e.target.checked) next.add(personId); else next.delete(personId); setSelected(next)
        }} /></td>}
        <td className="px-3 py-1.5 text-[12px]">{title}</td>
        <td className="px-3 py-1.5 text-right">
          <DaysInput value={b.annual} onCommit={n => commit(personId, key, b, 'annual', n)} />
          {b.custom && Math.abs(b.annual - defaultFor(key)) > 0.005 && <span className="block text-[10.5px] text-text-secondary">company: {fmtDays(defaultFor(key))}</span>}
          {b.factor < 0.9999 && <span className="block text-[10.5px] text-text-secondary">{fmtDays(b.entitled)} earned so far</span>}
          {b.carried > 0 && <span className="block text-[10.5px] text-blue-700">+{fmtDays(b.carried)} carried{b.carriedExpiresOn ? `, expire ${b.carriedExpiresOn.split('-').reverse().join('-')}` : ''}</span>}
        </td>
        <td className="px-3 py-1.5 text-right">
          <DaysInput value={b.used} onCommit={n => commit(personId, key, b, 'used', n)} />
          {b.approved > 0 && <span className="block text-[10.5px] text-text-secondary">{fmtDays(b.approved)} approved</span>}
        </td>
        <td className="px-3 py-1.5 text-right"><DaysInput value={b.remaining} onCommit={n => commit(personId, key, b, 'remaining', n)} /></td>
        <td className="px-3 py-1.5">
          <input type="date" defaultValue={b.expiresOn ?? ''} key={b.expiresOn ?? 'none'} className={dateCell}
            onBlur={e => { if ((e.target.value || null) !== b.expiresOn) void commit(personId, key, b, 'expires', e.target.value) }} />
          {note && <span className="block text-[10.5px] text-amber-700">{note}</span>}
        </td>
        <td className="px-3 py-1.5"><span className={`text-[10px] font-bold uppercase px-1.5 py-0.5 rounded ${st.cls}`}>{st.label}</span></td>
      </tr>
    )
  }

  return (
    <div className="bg-surface border border-divider rounded-lg overflow-hidden">
      <div className="flex flex-wrap items-center gap-2 px-3 py-2 border-b border-divider">
        {single ? (
          <p className="text-[11px] font-semibold text-text-secondary uppercase tracking-wide">Leave balances {new Date().getFullYear()}</p>
        ) : (
          <>
            <div className="flex items-center gap-1.5 h-8 min-w-[160px] max-w-xs flex-1 bg-surface border border-border rounded-sm px-2">
              <span className="material-icons text-text-disabled text-[16px]">search</span>
              <input type="search" value={search} onChange={e => setSearch(e.target.value)} placeholder="Search employee…"
                className="flex-1 min-w-0 bg-transparent text-[13px] outline-none placeholder:text-text-disabled" />
            </div>
            {types.map(t => (
              <button key={t.key} type="button" onClick={() => setTypeKey(t.key)}
                className={`h-7 px-2.5 rounded-full border text-[12px] font-medium ${typeKey === t.key ? 'bg-blue-50 border-blue-300 text-blue-700' : 'border-divider text-text-secondary hover:text-text-primary'}`}>
                {t.label}
              </button>
            ))}
          </>
        )}
        <div className="flex-1" />
        <button type="button" onClick={() => setDialog(true)} className="h-8 px-3 rounded-sm border border-border text-[13px] font-medium hover:border-primary">
          Set expiry date…
        </button>
      </div>
      {msg && <p className={`px-3 py-2 text-[12px] ${msg.ok ? 'text-success' : 'text-error'}`}>{msg.text}</p>}
      <div className="overflow-x-auto">
        <table className="w-full" style={{ minWidth: 620 }}>
          <thead>{head}</thead>
          <tbody>
            {single
              ? types.map(t => line(t.key, employeeId!, t.key, <span className="font-medium text-text-primary">{t.label}</span>))
              : shownPeople.map(p => line(p.id, p.id, typeKey, (
                  <><span className="font-semibold text-text-primary">{p.name} {p.surname}</span>{p.employee_number && <span className="block text-[10.5px] text-text-secondary">{p.employee_number}</span>}</>
                )))}
            {!single && shownPeople.length === 0 && (
              <tr><td colSpan={7} className="px-3 py-6 text-center text-[13px] text-text-secondary">No employees found.</td></tr>
            )}
          </tbody>
        </table>
      </div>
      <p className="px-3 py-2 border-t border-divider text-[11px] text-text-secondary">
        {single ? '' : `${shownPeople.length} employee${shownPeople.length === 1 ? '' : 's'}${selected.size ? ` · ${selected.size} selected` : ''} · `}
        Changes save when you leave the box. Remaining = Annual (earned so far) + days carried over − Used; change one and the others follow. Approved leave this leave year is counted in Used.
      </p>
      {dialog && (
        <ExpiryDialog
          typeLabel={single ? null : types.find(t => t.key === typeKey)?.label ?? typeKey}
          selectedCount={single ? 1 : selected.size}
          totalCount={single ? 1 : people.length}
          busy={busy}
          onClose={() => setDialog(false)}
          onApply={(d, all, only) => { void applyExpiry(d, all, only) }}
        />
      )}
    </div>
  )
}
