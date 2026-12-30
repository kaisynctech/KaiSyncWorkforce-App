'use client'

/**
 * Court orders on the employee profile (31 Dec 2026): garnishee, maintenance, SARS and other orders to deduct from pay.
 * Only HR and the owner can see and change them (database rule); every change is in the audit trail. Payroll puts each
 * order on the month's payslip as a deduction until it ends or is paid off (see lib/payroll/court-orders.ts).
 */
import { useCallback, useEffect, useState } from 'react'
import { createClient } from '@/lib/supabase/client'
import { refreshCurrentPendingPayslip } from '@/lib/payroll'
import {
  COURT_ORDER_KIND_LABEL, GARNISHEE_COMMISSION_MAX, GARNISHEE_LIMIT_PERCENT, owedOn, paidByOrder, type CourtOrderKind, type CourtOrderRow,
} from '@/lib/payroll/court-orders'

type Row = CourtOrderRow & { pay_to: string | null; note: string | null }
type Form = { id: string | null; kind: CourtOrderKind; payee: string; reference: string; payTo: string; monthly: string; total: string; before: string; commission: string; from: string; until: string; note: string }

const KIND_HELP: Record<CourtOrderKind, string> = {
  garnishee: 'Emoluments attachment order (Magistrates\' Courts Act s65J). All garnishee orders together may not be more than 25% of basic salary.',
  maintenance: 'Maintenance order: attachment of emoluments (Maintenance Act s28).',
  sars: 'SARS third-party appointment: deduct and pay to SARS (Tax Administration Act s179).',
  other: 'Any other order the company must deduct from pay.',
}
const R = (v: number) => `R${v.toLocaleString('en-ZA', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
const day = (d: string) => new Date(`${d.slice(0, 10)}T00:00:00`).toLocaleDateString('en-ZA', { day: 'numeric', month: 'short', year: 'numeric' })
const num = (s: string) => { const n = Number(String(s).replace(/\s/g, '').replace(',', '.')); return Number.isFinite(n) ? n : NaN }
const todayIso = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Africa/Johannesburg' })
const monthStart = () => `${todayIso().slice(0, 7)}-01`
const EMPTY = (): Form => ({ id: null, kind: 'garnishee', payee: '', reference: '', payTo: '', monthly: '', total: '', before: '', commission: '', from: monthStart(), until: '', note: '' })

export function CourtOrdersCard({ employeeId, salary }: { employeeId: string; salary: number }) {
  const [rows, setRows] = useState<Row[] | null>(null)
  const [paid, setPaid] = useState<Record<string, number>>({})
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
    const [{ data, error }, { data: slips }] = await Promise.all([
      supabase.from('employee_court_orders' as never)
        .select('id, kind, payee, reference, pay_to, monthly_amount, total_owed, paid_before, commission_percent, starts_on, ends_on, note')
        .eq('employee_id', employeeId).order('starts_on', { ascending: false }),
      supabase.from('payment_approvals').select('payslip_lines').eq('employee_id', employeeId).in('status', ['approved', 'paid']),
    ])
    setRows(error ? [] : ((data ?? []) as unknown as Row[]))
    setPaid(paidByOrder((slips ?? []) as { payslip_lines: unknown }[]))
  }, [employeeId])
  useEffect(() => { void load() }, [load]) // eslint-disable-line react-hooks/set-state-in-effect

  if (!canEdit || rows === null) return null

  const today = todayIso()
  const owed = (r: Row) => owedOn(r, paid[r.id] ?? 0)
  const running = (r: Row) => r.starts_on <= today && (!r.ends_on || r.ends_on >= today) && owed(r) !== 0
  const garnisheeNow = rows.filter(r => r.kind === 'garnishee' && running(r)).reduce((t, r) => t + Number(r.monthly_amount), 0)
  const limit = Math.round(salary * GARNISHEE_LIMIT_PERCENT) / 100

  function edit(r: Row) {
    setMsg(null)
    setForm({
      id: r.id, kind: r.kind as CourtOrderKind, payee: r.payee, reference: r.reference ?? '', payTo: r.pay_to ?? '',
      monthly: String(r.monthly_amount), total: r.total_owed != null ? String(r.total_owed) : '', before: Number(r.paid_before) ? String(r.paid_before) : '',
      commission: Number(r.commission_percent) ? String(r.commission_percent) : '', from: r.starts_on, until: r.ends_on ?? '', note: r.note ?? '',
    })
  }

  // Garnishee orders running with this one (as typed in the form), against 25% of basic salary.
  const formGarnishee = (f: Form) => (f.kind === 'garnishee' ? (num(f.monthly) || 0) : 0)
    + rows.filter(r => r.kind === 'garnishee' && running(r) && r.id !== f.id).reduce((t, r) => t + Number(r.monthly_amount), 0)

  async function save() {
    if (!form || !companyId) return
    const f = form
    if (!f.payee.trim()) { setMsg({ ok: false, text: 'Type who gets the money (the creditor, attorney, court or SARS).' }); return }
    if (!(num(f.monthly) > 0)) { setMsg({ ok: false, text: 'Type the amount to deduct each month.' }); return }
    if (f.total.trim() && !(num(f.total) > 0)) { setMsg({ ok: false, text: 'Check the total owed, or leave it empty.' }); return }
    if (f.before.trim() && !(num(f.before) >= 0)) { setMsg({ ok: false, text: 'Check the amount already paid, or leave it empty.' }); return }
    const commission = f.kind === 'garnishee' && f.commission.trim() ? num(f.commission) : 0
    if (!(commission >= 0 && commission <= GARNISHEE_COMMISSION_MAX)) { setMsg({ ok: false, text: `Commission can be 0% to ${GARNISHEE_COMMISSION_MAX}%.` }); return }
    if (!f.from) { setMsg({ ok: false, text: 'Choose the date it starts.' }); return }
    if (f.until && f.until < f.from) { setMsg({ ok: false, text: 'The end date is before the start date.' }); return }
    const row = {
      company_id: companyId, employee_id: employeeId, kind: f.kind, payee: f.payee.trim().slice(0, 80),
      reference: f.reference.trim().slice(0, 60) || null, pay_to: f.payTo.trim().slice(0, 200) || null,
      monthly_amount: num(f.monthly), total_owed: f.total.trim() ? num(f.total) : null, paid_before: f.before.trim() ? num(f.before) : 0,
      commission_percent: commission, starts_on: f.from, ends_on: f.until || null, note: f.note.trim().slice(0, 300) || null,
    }
    setBusy(true); setMsg(null)
    const supabase = createClient()
    const table = supabase.from('employee_court_orders' as never)
    const { error } = f.id ? await table.update(row as never).eq('id', f.id) : await table.insert(row as never)
    if (error) { setBusy(false); setMsg({ ok: false, text: error.message.includes('row-level security') ? 'Only HR or the owner can change this.' : error.message }); return }
    // This month's payslip follows straight away.
    await refreshCurrentPendingPayslip(supabase, companyId, employeeId)
    setBusy(false)
    setMsg({ ok: true, text: 'Saved. This month\'s payslip was updated; for other months press "Update payslips" on the Payroll page.' }); setForm(null); await load()
  }

  async function remove(r: Row) {
    if (!window.confirm(`Delete the order for ${r.payee}? Payslips already approved keep what was deducted. To stop it from a date, set an end date instead.`)) return
    setBusy(true)
    const supabase = createClient()
    const { error } = await supabase.from('employee_court_orders' as never).delete().eq('id', r.id)
    if (!error && companyId) await refreshCurrentPendingPayslip(supabase, companyId, employeeId)
    setBusy(false)
    if (error) { setMsg({ ok: false, text: error.message }); return }
    setMsg({ ok: true, text: 'Deleted. This month\'s payslip was updated.' }); await load()
  }

  const th = 'text-left px-2 py-1.5 text-[11.5px] font-semibold text-text-primary bg-primary/10 whitespace-nowrap'
  const td = 'px-2 py-1.5 text-[12.5px] border-b border-divider align-top'
  const inp = 'h-8 rounded-md border border-border bg-surface px-2 text-[12.5px]'
  const lab = 'text-[12px] text-text-secondary'
  const f = form

  return (
    <div className="bg-surface border border-divider rounded-lg overflow-hidden mt-3">
      <div className="px-4 py-3 border-b border-divider">
        <p className="text-[14px] font-semibold text-text-primary">Court orders</p>
        <p className="text-[12px] text-text-secondary">Garnishee, maintenance and SARS orders. Payroll deducts each one every month (after tax) until it ends or is paid off.</p>
      </div>
      <div className="p-4 space-y-3">
        {rows.length > 0 && (
          <div className="overflow-x-auto">
            <table className="border-collapse">
              <thead><tr><th className={th}>Order</th><th className={`${th} text-right`}>A month</th><th className={`${th} text-right`}>Paid</th><th className={`${th} text-right`}>Still owed</th><th className={th}>From</th><th className={th}>Until</th><th className={th} /></tr></thead>
              <tbody>
                {rows.map(r => {
                  const left = owed(r)
                  const paidAll = Number(r.paid_before) + (paid[r.id] ?? 0)
                  return (
                    <tr key={r.id} className={running(r) ? '' : 'text-text-secondary'}>
                      <td className={td}>{r.payee}<br /><span className="text-[11.5px] text-text-secondary">{COURT_ORDER_KIND_LABEL[r.kind as CourtOrderKind] ?? r.kind}{r.reference ? ` · ref ${r.reference}` : ''}{Number(r.commission_percent) ? ` · ${Number(r.commission_percent)}% commission` : ''}{r.note ? ` · ${r.note}` : ''}</span></td>
                      <td className={`${td} text-right whitespace-nowrap`}>{R(Number(r.monthly_amount))}</td>
                      <td className={`${td} text-right whitespace-nowrap`}>{R(paidAll)}</td>
                      <td className={`${td} text-right whitespace-nowrap`}>{left == null ? 'No total' : left === 0 ? 'Paid off' : R(left)}</td>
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
        {salary > 0 && garnisheeNow > limit + 0.004 && (
          <p className="text-[12.5px] text-[#92400E]">Garnishee orders now add up to {R(garnisheeNow)} a month, more than 25% of the basic salary ({R(limit)}). The law does not allow this: check the orders with the creditors or the court.</p>
        )}
        {msg && <p className={`text-[12.5px] ${msg.ok ? 'text-[#166534]' : 'text-[#991B1B]'}`}>{msg.text}</p>}
        {!f && <button type="button" className="h-8 px-3 rounded-md border border-border text-[12.5px]" onClick={() => { setMsg(null); setForm(EMPTY()) }}>Add a court order</button>}
        {f && (
          <div className="border-l-2 border-primary pl-3 space-y-2">
            <label className={lab}>Kind<br />
              <select aria-label="Kind of order" className={inp} value={f.kind} onChange={e => setForm({ ...f, kind: e.target.value as CourtOrderKind })}>
                {(Object.keys(COURT_ORDER_KIND_LABEL) as CourtOrderKind[]).map(k => <option key={k} value={k}>{COURT_ORDER_KIND_LABEL[k]}</option>)}
              </select>
            </label>
            <p className="text-[11.5px] text-text-secondary">{KIND_HELP[f.kind]}</p>
            <div className="flex flex-wrap gap-2 items-end">
              <label className={lab}>Pay to (creditor, attorney, court or SARS)<br /><input aria-label="Pay to" className={`${inp} w-64`} maxLength={80} value={f.payee} onChange={e => setForm({ ...f, payee: e.target.value })} /></label>
              <label className={lab}>Case or reference number<br /><input aria-label="Reference" className={inp} maxLength={60} value={f.reference} onChange={e => setForm({ ...f, reference: e.target.value })} /></label>
            </div>
            <label className={`${lab} block`}>How to pay them (bank details or payment reference, optional)<br /><input aria-label="How to pay" className={`${inp} w-full max-w-md`} maxLength={200} value={f.payTo} onChange={e => setForm({ ...f, payTo: e.target.value })} /></label>
            <div className="flex flex-wrap gap-2 items-end">
              <label className={lab}>Deduct a month (R)<br /><input aria-label="Amount a month" className={`${inp} w-32`} inputMode="decimal" value={f.monthly} onChange={e => setForm({ ...f, monthly: e.target.value })} /></label>
              <label className={lab}>Total owed (R, optional)<br /><input aria-label="Total owed" className={`${inp} w-32`} inputMode="decimal" placeholder="No total" value={f.total} onChange={e => setForm({ ...f, total: e.target.value })} /></label>
              <label className={lab}>Already paid before KaiSync (R)<br /><input aria-label="Already paid" className={`${inp} w-32`} inputMode="decimal" placeholder="0" value={f.before} onChange={e => setForm({ ...f, before: e.target.value })} /></label>
              {f.kind === 'garnishee' && (
                <label className={lab}>Company commission (0–5%)<br /><input aria-label="Commission percent" className={`${inp} w-24`} inputMode="decimal" placeholder="0" value={f.commission} onChange={e => setForm({ ...f, commission: e.target.value })} /></label>
              )}
            </div>
            {f.kind === 'garnishee' && <p className="text-[11.5px] text-text-secondary">The commission is kept from what is paid to the creditor; the person&apos;s deduction stays the same.</p>}
            {f.kind === 'garnishee' && salary > 0 && formGarnishee(f) > limit + 0.004 && (
              <p className="text-[12px] text-[#92400E]">With this order, garnishee orders add up to {R(formGarnishee(f))} a month: more than 25% of the basic salary ({R(limit)}). Check the order before saving.</p>
            )}
            <div className="flex flex-wrap gap-2 items-end">
              <label className={lab}>From<br /><input aria-label="From" type="date" className={inp} value={f.from} onChange={e => setForm({ ...f, from: e.target.value })} /></label>
              <label className={lab}>Until (optional)<br /><input aria-label="Until" type="date" className={inp} value={f.until} onChange={e => setForm({ ...f, until: e.target.value })} /></label>
              <label className={lab}>Note (optional)<br /><input aria-label="Note" className={inp} maxLength={300} value={f.note} onChange={e => setForm({ ...f, note: e.target.value })} /></label>
            </div>
            <div className="flex gap-2">
              <button type="button" disabled={busy} className="h-8 px-3 rounded-md bg-primary text-white text-[12.5px] disabled:opacity-50" onClick={() => void save()}>{busy ? 'Saving…' : 'Save'}</button>
              <button type="button" className="h-8 px-3 rounded-md text-[12.5px]" onClick={() => setForm(null)}>Close</button>
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
