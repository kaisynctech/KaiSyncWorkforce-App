'use client'

/**
 * Employee profile (23 Dec 2026): allowances paid every month until changed, and how this person's claims are paid.
 * Saved straight away (HR only, through row-level security and hr_set_employee_claims_mode); the person's pending
 * payslip picks them up the next time payslips are updated or the payslip is opened.
 */

import { useEffect, useState } from 'react'
import { createClient } from '@/lib/supabase/client'

type Allowance = { id: string; kind: 'travel' | 'taxable'; label: string; amount: number; business_use_80: boolean }
const fmtR = (n: number) => `R ${(n ?? 0).toLocaleString('en-ZA', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
const head = 'px-1.5 py-1 text-[10px] font-semibold uppercase tracking-wide text-text-secondary whitespace-nowrap bg-surface-elevated text-left'
const cell = 'px-1.5 py-[3px] text-[12px] leading-5 align-middle text-text-primary'
const field = 'h-8 rounded-md border border-border bg-surface px-2 text-[12px] text-text-primary outline-none'

export function EmployeeAllowances({ companyId, employeeId }: { companyId: string; employeeId: string }) {
  const [rows, setRows] = useState<Allowance[]>([])
  const [mode, setMode] = useState<'company' | 'payroll' | 'separate'>('company')
  const [draft, setDraft] = useState<{ kind: 'travel' | 'taxable'; label: string; amount: string; business80: boolean }>({ kind: 'travel', label: '', amount: '', business80: false })
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)

  async function load() {
    const supabase = createClient()
    const [{ data }, { data: emp }] = await Promise.all([
      supabase.from('employee_allowances' as never).select('id, kind, label, amount, business_use_80').eq('employee_id', employeeId).order('created_at'),
      supabase.from('employees').select('claims_pay_mode' as never).eq('id', employeeId).maybeSingle(),
    ])
    setRows(((data ?? []) as unknown as Allowance[]).map(r => ({ ...r, amount: Number(r.amount) })))
    const m = (emp as { claims_pay_mode?: string | null } | null)?.claims_pay_mode
    setMode(m === 'payroll' || m === 'separate' ? m : 'company')
  }
  useEffect(() => { void load() }, [employeeId]) // eslint-disable-line react-hooks/exhaustive-deps

  const hasTravel = rows.some(r => r.kind === 'travel')
  // Only one travel allowance per person: once there is one, new allowances are the other kind.
  const kind: 'travel' | 'taxable' = hasTravel ? 'taxable' : draft.kind

  async function add() {
    const amount = Number(draft.amount.replace(',', '.'))
    if (!(amount > 0)) { setMsg({ ok: false, text: 'Type an amount above R0.' }); return }
    if (kind === 'taxable' && !draft.label.trim()) { setMsg({ ok: false, text: 'Type what the allowance is for, e.g. Cellphone.' }); return }
    setBusy(true)
    const { error } = await createClient().from('employee_allowances' as never).insert({
      company_id: companyId, employee_id: employeeId, kind,
      label: kind === 'travel' ? (draft.label.trim() || 'Travel allowance') : draft.label.trim(),
      amount, business_use_80: kind === 'travel' && draft.business80,
    } as never)
    setBusy(false)
    if (error) { setMsg({ ok: false, text: error.message.includes('one_travel') ? 'This person already has a travel allowance. Change that one instead.' : error.message }); return }
    setDraft({ kind: 'taxable', label: '', amount: '', business80: false })
    setMsg({ ok: true, text: 'Allowance saved. It is added to their pending payslip when payslips are updated.' })
    void load()
  }
  async function update(r: Allowance, patch: Partial<Allowance>) {
    setBusy(true)
    const { error } = await createClient().from('employee_allowances' as never).update(patch as never).eq('id', r.id)
    setBusy(false)
    setMsg(error ? { ok: false, text: error.message } : { ok: true, text: 'Allowance changed.' })
    void load()
  }
  async function remove(r: Allowance) {
    setBusy(true)
    const { error } = await createClient().from('employee_allowances' as never).delete().eq('id', r.id)
    setBusy(false)
    setMsg(error ? { ok: false, text: error.message } : { ok: true, text: 'Allowance removed.' })
    void load()
  }
  async function saveMode(next: 'company' | 'payroll' | 'separate') {
    setMode(next)
    const { error } = await createClient().rpc('hr_set_employee_claims_mode' as never, { p_employee_id: employeeId, p_mode: next } as never)
    setMsg(error ? { ok: false, text: error.message } : { ok: true, text: 'Saved how claims are paid.' })
  }

  return (
    <div className="space-y-2">
      <p className="text-[11px] font-semibold text-text-secondary tracking-wider uppercase pt-1">Allowances · every month until changed</p>
      {rows.length > 0 && (
        <div className="overflow-x-auto"><table className="w-full" style={{ minWidth: 460 }}>
          <thead><tr><th className={head}>Allowance</th><th className={`${head} text-right`}>A month</th><th className={head}>Tax</th><th className={head}>IRP5</th><th className={head}></th></tr></thead>
          <tbody>{rows.map(r => (
            <tr key={r.id} className="border-b border-divider last:border-0">
              <td className={cell}>{r.label}
                {r.kind === 'travel' && (
                  <label className="flex items-center gap-1 text-[11px] text-text-secondary">
                    <input type="checkbox" checked={r.business_use_80} disabled={busy} onChange={e => void update(r, { business_use_80: e.target.checked })} />
                    At least 80% business use (then PAYE on 20% only)
                  </label>
                )}
              </td>
              <td className={`${cell} text-right whitespace-nowrap`}>{fmtR(r.amount)}</td>
              <td className={`${cell} whitespace-nowrap`}>{r.kind === 'travel' ? `PAYE on ${r.business_use_80 ? '20%' : '80%'}` : 'Fully taxed'}</td>
              <td className={cell}>{r.kind === 'travel' ? '3701' : '3713'}</td>
              <td className={`${cell} text-right`}><button type="button" disabled={busy} onClick={() => void remove(r)} className="text-[11px] text-error hover:opacity-70">Remove</button></td>
            </tr>
          ))}</tbody>
        </table></div>
      )}
      <div className="flex flex-wrap items-end gap-2">
        <label className="text-[11px] text-text-secondary">Add allowance<br />
          <select value={kind} onChange={e => setDraft(d => ({ ...d, kind: e.target.value as 'travel' | 'taxable' }))} className={field}>
            {!hasTravel && <option value="travel">Travel allowance (car)</option>}
            <option value="taxable">Cellphone / other taxable</option>
          </select>
        </label>
        <label className="text-[11px] text-text-secondary">What for<br /><input value={draft.label} onChange={e => setDraft(d => ({ ...d, label: e.target.value }))} placeholder={kind === 'travel' ? 'Travel allowance' : 'Cellphone'} className={`${field} w-36`} /></label>
        <label className="text-[11px] text-text-secondary">A month (R)<br /><input type="number" min="0" step="0.01" value={draft.amount} onChange={e => setDraft(d => ({ ...d, amount: e.target.value }))} className={`${field} w-28 text-right`} /></label>
        {kind === 'travel' && (
          <label className="text-[11px] text-text-secondary inline-flex items-center gap-1 h-8"><input type="checkbox" checked={draft.business80} onChange={e => setDraft(d => ({ ...d, business80: e.target.checked }))} /> 80%+ business use</label>
        )}
        <button type="button" disabled={busy} onClick={() => void add()} className="h-8 px-3 rounded-md bg-primary text-white text-[12px] font-semibold disabled:opacity-50">Add</button>
      </div>
      <p className="text-[11px] text-text-secondary">Subsistence for nights away and one-off reimbursements are added on the payslip (Claims tab).</p>

      <p className="text-[11px] font-semibold text-text-secondary tracking-wider uppercase pt-2">Claims for this person</p>
      <select value={mode} onChange={e => void saveMode(e.target.value as 'company' | 'payroll' | 'separate')} className={`${field} w-full`}>
        <option value="company">Company setting</option>
        <option value="payroll">Pay with the salary</option>
        <option value="separate">Pay separately</option>
      </select>
      {msg && <p className={`text-[12px] ${msg.ok ? 'text-success' : 'text-error'}`}>{msg.text}</p>}
    </div>
  )
}
