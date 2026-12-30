'use client'

/**
 * Company contributions and fringe benefits on the employee profile (30 Dec 2026). Only HR and the owner can see and
 * change them (database rule); every change is in the audit trail. Payroll puts them on each month's payslip: not paid in
 * cash, but taxed through PAYE and part of UIF pay (see lib/payroll/benefits.ts).
 */
import { useCallback, useEffect, useState } from 'react'
import { createClient } from '@/lib/supabase/client'
import { benefitsForPeriod, isRetirement, type BenefitRow } from '@/lib/payroll/benefits'

type Row = BenefitRow & { note: string | null }
type Form = { id: string | null; kind: string; label: string; how: 'amount' | 'percent'; amount: string; percent: string; carValue: string; plan: boolean; business80: boolean; pays: string; from: string; until: string; note: string }

const KIND_LABEL: Record<string, string> = {
  pension: 'Pension fund (company part)', provident: 'Provident fund (company part)', retirement_annuity: 'Retirement annuity (company part)',
  medical_aid: 'Medical aid (company part)', company_car: 'Company car', other: 'Other benefit',
}
const R = (v: number) => `R${v.toLocaleString('en-ZA', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
const day = (d: string) => new Date(`${d.slice(0, 10)}T00:00:00`).toLocaleDateString('en-ZA', { day: 'numeric', month: 'short', year: 'numeric' })
const num = (s: string) => { const n = Number(String(s).replace(/\s/g, '').replace(',', '.')); return Number.isFinite(n) ? n : NaN }
const todayIso = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Africa/Johannesburg' })
const monthStart = () => `${todayIso().slice(0, 7)}-01`
const EMPTY = (): Form => ({ id: null, kind: 'pension', label: '', how: 'amount', amount: '', percent: '', carValue: '', plan: false, business80: false, pays: '', from: monthStart(), until: '', note: '' })

export function BenefitsCard({ employeeId, salary }: { employeeId: string; salary: number }) {
  const [rows, setRows] = useState<Row[] | null>(null)
  const [companyId, setCompanyId] = useState<string | null>(null)
  const [canEdit, setCanEdit] = useState(false)
  const [form, setForm] = useState<Form | null>(null)
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)
  const [busy, setBusy] = useState(false)

  const load = useCallback(async () => {
    const supabase = createClient()
    const { data: e } = await supabase.from('employees').select('company_id').eq('id', employeeId).maybeSingle()
    const cid = (e as { company_id?: string } | null)?.company_id ?? null
    setCompanyId(cid)
    if (!cid) return
    const { data: role } = await supabase.rpc('get_my_role', { p_company_id: cid })
    const hr = role === 'owner' || role === 'hr'
    setCanEdit(hr)
    if (!hr) { setRows(null); return }
    const { data, error } = await supabase.from('employee_benefits' as never)
      .select('id, kind, label, amount, percent, car_value, car_maintenance_plan, business_use_80, employee_pays, starts_on, ends_on, note')
      .eq('employee_id', employeeId).order('starts_on', { ascending: false })
    setRows(error ? [] : ((data ?? []) as unknown as Row[]))
  }, [employeeId])
  useEffect(() => { void load() }, [load]) // eslint-disable-line react-hooks/set-state-in-effect

  if (!canEdit || rows === null) return null

  const today = todayIso()
  const current = (r: Row) => r.starts_on <= today && (!r.ends_on || r.ends_on >= today)
  const valueNow = (r: Row) => benefitsForPeriod([r], '0001-01-01', '9999-12-31', salary).items[0]

  function edit(r: Row) {
    setMsg(null)
    setForm({
      id: r.id, kind: r.kind, label: r.label, how: r.percent != null ? 'percent' : 'amount',
      amount: r.amount != null ? String(r.amount) : '', percent: r.percent != null ? String(r.percent) : '',
      carValue: r.car_value != null ? String(r.car_value) : '', plan: !!r.car_maintenance_plan, business80: !!r.business_use_80,
      pays: r.employee_pays ? String(r.employee_pays) : '', from: r.starts_on, until: r.ends_on ?? '', note: r.note ?? '',
    })
  }

  async function save() {
    if (!form || !companyId) return
    const f = form
    const car = f.kind === 'company_car', pct = isRetirement(f.kind) && f.how === 'percent'
    const label = f.label.trim() || KIND_LABEL[f.kind].replace(' (company part)', '')
    if (car && !(num(f.carValue) > 0)) { setMsg({ ok: false, text: 'Type the car\'s value (what the company paid, with VAT).' }); return }
    if (pct && !(num(f.percent) > 0 && num(f.percent) <= 100)) { setMsg({ ok: false, text: 'Type the % of salary (above 0, up to 100).' }); return }
    if (!car && !pct && !(num(f.amount) > 0)) { setMsg({ ok: false, text: 'Type the amount a month.' }); return }
    if (!f.from) { setMsg({ ok: false, text: 'Choose the date it starts.' }); return }
    if (f.until && f.until < f.from) { setMsg({ ok: false, text: 'The end date is before the start date.' }); return }
    const row = {
      company_id: companyId, employee_id: employeeId, kind: f.kind, label: label.slice(0, 60),
      amount: car || pct ? null : num(f.amount), percent: pct ? num(f.percent) : null,
      car_value: car ? num(f.carValue) : null, car_maintenance_plan: car && f.plan, business_use_80: car && f.business80,
      employee_pays: car && num(f.pays) > 0 ? num(f.pays) : 0, starts_on: f.from, ends_on: f.until || null, note: f.note.trim() || null,
    }
    setBusy(true); setMsg(null)
    const table = createClient().from('employee_benefits' as never)
    const { error } = f.id ? await table.update(row as never).eq('id', f.id) : await table.insert(row as never)
    setBusy(false)
    if (error) { setMsg({ ok: false, text: error.message.includes('row-level security') ? 'Only HR or the owner can change this.' : error.message }); return }
    setMsg({ ok: true, text: 'Saved. Press "Update payslips" on the Payroll page for payslips that are already made.' }); setForm(null); await load()
  }

  async function remove(r: Row) {
    if (!window.confirm(`Delete "${r.label}"? Payslips already approved keep it. To stop it from a date, set an end date instead.`)) return
    setBusy(true)
    const { error } = await createClient().from('employee_benefits' as never).delete().eq('id', r.id)
    setBusy(false)
    if (error) { setMsg({ ok: false, text: error.message }); return }
    setMsg({ ok: true, text: 'Deleted.' }); await load()
  }

  const th = 'text-left px-2 py-1.5 text-[11.5px] font-semibold text-text-primary bg-primary/10 whitespace-nowrap'
  const td = 'px-2 py-1.5 text-[12.5px] border-b border-divider align-top'
  const inp = 'h-8 rounded-md border border-border bg-surface px-2 text-[12.5px]'
  const lab = 'text-[12px] text-text-secondary'
  const f = form

  return (
    <div className="bg-surface border border-divider rounded-lg overflow-hidden mt-3">
      <div className="px-4 py-3 border-b border-divider">
        <p className="text-[14px] font-semibold text-text-primary">Company contributions and benefits</p>
        <p className="text-[12px] text-text-secondary">What the company pays or gives on top of pay, every month from the start date. Not paid in cash: payroll adds the taxable value for PAYE and UIF and puts it on the IRP5.</p>
      </div>
      <div className="p-4 space-y-3">
        {rows.length > 0 && (
          <div className="overflow-x-auto">
            <table className="border-collapse">
              <thead><tr><th className={th}>What</th><th className={`${th} text-right`}>A month</th><th className={`${th} text-right`}>Taxed</th><th className={th}>From</th><th className={th}>Until</th><th className={th} /></tr></thead>
              <tbody>
                {rows.map(r => {
                  const v = valueNow(r)
                  return (
                    <tr key={r.id} className={current(r) ? '' : 'text-text-secondary'}>
                      <td className={td}>{r.label}<br /><span className="text-[11.5px] text-text-secondary">{KIND_LABEL[r.kind] ?? r.kind}{r.percent != null ? ` · ${Number(r.percent)}% of salary` : ''}{r.note ? ` · ${r.note}` : ''}</span></td>
                      <td className={`${td} text-right whitespace-nowrap`}>{v ? R(v.value) : '—'}</td>
                      <td className={`${td} text-right whitespace-nowrap`}>{v ? R(v.taxable) : '—'}</td>
                      <td className={`${td} whitespace-nowrap`}>{day(r.starts_on)}</td>
                      <td className={`${td} whitespace-nowrap`}>{r.ends_on ? day(r.ends_on) : '—'}</td>
                      <td className={`${td} whitespace-nowrap`}>
                        <button type="button" className="text-primary text-[12.5px] mr-2" onClick={() => edit(r)}>Edit</button>
                        <button type="button" className="text-[#991B1B] text-[12.5px]" disabled={busy} onClick={() => void remove(r)}>Delete</button>
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}
        {msg && <p className={`text-[12.5px] ${msg.ok ? 'text-[#166534]' : 'text-[#991B1B]'}`}>{msg.text}</p>}
        {!f && <button type="button" className="h-8 px-3 rounded-md border border-border text-[12.5px]" onClick={() => { setMsg(null); setForm(EMPTY()) }}>Add a contribution or benefit</button>}
        {f && (
          <div className="border-l-2 border-primary pl-3 space-y-2">
            <div className="flex flex-wrap gap-2 items-end">
              <label className={lab}>What<br />
                <select aria-label="Benefit type" className={inp} value={f.kind} disabled={!!f.id} onChange={e => setForm({ ...f, kind: e.target.value, how: 'amount' })}>
                  {Object.entries(KIND_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                </select>
              </label>
              <label className={lab}>Name on the payslip<br /><input aria-label="Name" className={inp} maxLength={60} placeholder={KIND_LABEL[f.kind].replace(' (company part)', '')} value={f.label} onChange={e => setForm({ ...f, label: e.target.value })} /></label>
            </div>
            {isRetirement(f.kind) && (
              <div className="flex flex-wrap gap-3 text-[12.5px]">
                <label className="flex items-center gap-1"><input type="radio" checked={f.how === 'amount'} onChange={() => setForm({ ...f, how: 'amount' })} /> Fixed amount</label>
                <label className="flex items-center gap-1"><input type="radio" checked={f.how === 'percent'} onChange={() => setForm({ ...f, how: 'percent' })} /> % of salary</label>
              </div>
            )}
            {f.kind === 'company_car' ? (
              <div className="space-y-1.5">
                <div className="flex flex-wrap gap-2 items-end">
                  <label className={lab}>Car value (cost with VAT)<br /><input aria-label="Car value" className={`${inp} w-36`} inputMode="decimal" value={f.carValue} onChange={e => setForm({ ...f, carValue: e.target.value })} /></label>
                  <label className={lab}>They pay for private use (a month)<br /><input aria-label="Paid for private use" className={`${inp} w-36`} inputMode="decimal" value={f.pays} onChange={e => setForm({ ...f, pays: e.target.value })} /></label>
                </div>
                <label className="flex items-center gap-2 text-[12.5px]"><input type="checkbox" checked={f.plan} onChange={e => setForm({ ...f, plan: e.target.checked })} /> Bought with a maintenance plan (3.25% instead of 3.5%)</label>
                <label className="flex items-center gap-2 text-[12.5px]"><input type="checkbox" checked={f.business80} onChange={e => setForm({ ...f, business80: e.target.checked })} /> At least 80% of the driving is for business (PAYE on 20% instead of 80%)</label>
              </div>
            ) : isRetirement(f.kind) && f.how === 'percent' ? (
              <label className={lab}>% of salary<br /><input aria-label="Percent of salary" className={`${inp} w-24`} inputMode="decimal" value={f.percent} onChange={e => setForm({ ...f, percent: e.target.value })} /></label>
            ) : (
              <label className={lab}>{f.kind === 'other' ? 'Taxable value a month' : 'Company pays a month'}<br /><input aria-label="Amount a month" className={`${inp} w-36`} inputMode="decimal" value={f.amount} onChange={e => setForm({ ...f, amount: e.target.value })} /></label>
            )}
            <div className="flex flex-wrap gap-2 items-end">
              <label className={lab}>From<br /><input aria-label="From" type="date" className={inp} value={f.from} onChange={e => setForm({ ...f, from: e.target.value })} /></label>
              <label className={lab}>Until (optional)<br /><input aria-label="Until" type="date" className={inp} value={f.until} onChange={e => setForm({ ...f, until: e.target.value })} /></label>
              <label className={lab}>Note (optional)<br /><input aria-label="Note" className={inp} maxLength={200} value={f.note} onChange={e => setForm({ ...f, note: e.target.value })} /></label>
            </div>
            <div className="flex gap-2">
              <button type="button" disabled={busy} className="h-8 px-3 rounded-md bg-primary text-white text-[12.5px] disabled:opacity-50" onClick={() => void save()}>Save</button>
              <button type="button" className="h-8 px-3 rounded-md text-[12.5px]" onClick={() => setForm(null)}>Close</button>
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
