'use client'

/**
 * Payslip › Claims (23 Dec 2026): allowances, staff claims and commission paid with this salary.
 * Every change is saved through the payroll function, which works the payslip (PAYE, UIF, net) out again.
 */

import { useEffect, useMemo, useState } from 'react'
import { createClient } from '@/lib/supabase/client'
import { savePayItems, type PayItemsEdit } from '@/lib/payroll'
import type { PayItem, PayItems } from '@/lib/payroll/pay-items'

const fmtR = (n: number) => `R ${(n ?? 0).toLocaleString('en-ZA', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
const head = 'px-1.5 py-1 text-[10px] font-semibold uppercase tracking-wide text-text-secondary whitespace-nowrap bg-surface-elevated text-left'
const cell = 'px-1.5 py-[3px] text-[11px] leading-4 align-top text-text-primary'
const field = 'h-8 rounded-md border border-border bg-surface px-2 text-[12px] text-text-primary outline-none'

type ClaimRow = { id: string; kind: string; claim_date: string; amount: number; km: number | null; rate_per_km: number | null; description: string | null; payment_approval_id: string | null }
type CommissionRow = { id: string; employee_id?: string; quote_number: string | null; to_pay: number; percent: number; basis: string; base_amount: number; status: string }
type OneOffKind = NonNullable<PayItemsEdit['one_offs']>[number]['kind']

const KIND_LABEL: Record<string, string> = { travel: 'Travel', toll: 'Tolls', parking: 'Parking', meal: 'Meals away', parts: 'Parts bought', other: 'Other' }
const ONE_OFF_LABEL: Record<OneOffKind, string> = {
  subsistence: 'Subsistence (nights away)',
  reimbursement: 'Reimbursement (costs paid back)',
  taxable_allowance: 'Other taxable allowance',
  travel_allowance: 'Travel allowance (this month only)',
}

export function PayslipClaimsTab(props: {
  companyId: string
  paymentId: string
  employeeId: string
  periodEnd: string
  canEdit: boolean
  payItems: PayItems | null
  onSaved: () => void
}) {
  const { companyId, paymentId, employeeId, periodEnd, canEdit, payItems, onSaved } = props
  const [claimsMode, setClaimsMode] = useState<'payroll' | 'separate'>('payroll')
  const [claims, setClaims] = useState<ClaimRow[]>([])
  const [commission, setCommission] = useState<CommissionRow[]>([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [oneOff, setOneOff] = useState<{ kind: OneOffKind; label: string; amount: string; nights: string; meals: boolean }>({ kind: 'subsistence', label: '', amount: '', nights: '1', meals: true })
  const [hrComm, setHrComm] = useState({ label: '', amount: '', detail: '' })

  useEffect(() => {
    const supabase = createClient()
    void (async () => {
      const { data } = await supabase.from('staff_claims' as never)
        .select('id, kind, claim_date, amount, km, rate_per_km, description, payment_approval_id')
        .eq('company_id', companyId).eq('employee_id', employeeId).eq('status', 'approved').lte('claim_date', periodEnd)
        .order('claim_date', { ascending: true })
      setClaims(((data ?? []) as unknown as ClaimRow[]).filter(c => !c.payment_approval_id || c.payment_approval_id === paymentId))
      // How this person's claims are paid: their own setting, else the company's ('payroll' by default).
      const [{ data: person }, { data: settings }] = await Promise.all([
        supabase.from('employees').select('claims_pay_mode' as never).eq('id', employeeId).maybeSingle(),
        supabase.from('company_settings').select('payroll_preferences').eq('company_id', companyId).maybeSingle(),
      ])
      const own = (person as { claims_pay_mode?: string | null } | null)?.claims_pay_mode
      const company = ((settings as { payroll_preferences?: Record<string, unknown> | null } | null)?.payroll_preferences ?? {}).claims_pay_mode
      setClaimsMode(own === 'payroll' || own === 'separate' ? own : company === 'separate' ? 'separate' : 'payroll')
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const { data: ov } = await (supabase.rpc as any)('commission_overview', { p_company_id: companyId })
      const rows = ((ov as { rows?: CommissionRow[] } | null)?.rows ?? []).filter(r => r.employee_id === employeeId && r.status !== 'cancelled' && Number(r.to_pay) > 0)
      setCommission(rows)
    })()
  }, [companyId, employeeId, periodEnd, paymentId, payItems])

  const items = payItems
  const excludedClaims = useMemo(() => new Set(items?.excluded_claims ?? []), [items])
  const excludedCommission = useMemo(() => new Set(items?.excluded_commission ?? []), [items])
  const oneOffs = (items?.allowances ?? []).filter(i => i.source === 'payslip')
  const hrCommission = (items?.commission ?? []).filter(i => i.source === 'hr')
  const claimItem = (id: string) => items?.claims.find(c => c.id === id)
  const commItem = (id: string) => items?.commission.find(c => c.commission_id === id)

  async function save(edit: PayItemsEdit) {
    setBusy(true)
    setError(null)
    const res = await savePayItems(createClient(), companyId, paymentId, edit)
    setBusy(false)
    if (!res.ok) { setError(res.message); return }
    onSaved()
  }
  const oneOffEdit = (list: PayItem[]) => list.map(i => ({ id: i.id, kind: i.kind as OneOffKind, label: i.label, amount: i.amount, nights: i.nights, meals: i.meals, business80: i.business80 }))
  const hrEdit = (list: PayItem[]) => list.map(i => ({ id: i.id, label: i.label, amount: i.amount, detail: i.detail ?? undefined }))

  function toggleClaim(id: string) {
    const next = new Set(excludedClaims)
    if (next.has(id)) next.delete(id); else next.add(id)
    void save({ excluded_claims: [...next] })
  }
  function toggleCommission(id: string) {
    const next = new Set(excludedCommission)
    if (next.has(id)) next.delete(id); else next.add(id)
    void save({ excluded_commission: [...next] })
  }
  function addOneOff() {
    const amount = Number(oneOff.amount.replace(',', '.'))
    if (!(amount > 0)) { setError('Type an amount above R0.'); return }
    const nights = Math.round(Number(oneOff.nights))
    if (oneOff.kind === 'subsistence' && !(nights >= 1)) { setError('Type how many nights away.'); return }
    void save({ one_offs: [...oneOffEdit(oneOffs), { kind: oneOff.kind, label: oneOff.label.trim(), amount, nights: oneOff.kind === 'subsistence' ? nights : undefined, meals: oneOff.meals }] })
    setOneOff(o => ({ ...o, label: '', amount: '' }))
  }
  function addHrCommission() {
    const amount = Number(hrComm.amount.replace(',', '.'))
    if (!(amount > 0)) { setError('Type a commission amount above R0.'); return }
    void save({ hr_commission: [...hrEdit(hrCommission), { label: hrComm.label.trim() || 'Commission', amount, detail: hrComm.detail.trim() || undefined }] })
    setHrComm({ label: '', amount: '', detail: '' })
  }

  const taxedText = (i: PayItem) => (i.taxable >= i.amount - 0.004 ? 'Taxed' : i.taxable > 0 ? `${fmtR(i.taxable)} taxed` : 'Not taxed')

  return (
    <div className="space-y-4">
      {error && <p className="rounded-md border border-error bg-surface px-3 py-2 text-[12px] text-error">{error}</p>}

      <div className="card px-3 py-2 space-y-2">
        <p className="section-label">ALLOWANCES</p>
        {(items?.allowances.length ?? 0) === 0 ? (
          <p className="text-[12px] text-text-secondary">No allowances on this payslip. Allowances paid every month are set on the employee&apos;s profile.</p>
        ) : (
          <div className="overflow-x-auto"><table className="w-full" style={{ minWidth: 560 }}>
            <thead><tr><th className={head}>Allowance</th><th className={head}>How it was worked out</th><th className={`${head} text-right`}>Amount</th><th className={head}>Tax</th><th className={head}>IRP5</th><th className={head}></th></tr></thead>
            <tbody>{items!.allowances.map(i => (
              <tr key={i.id} className="border-b border-divider last:border-0">
                <td className={cell}>{i.label}<div className="text-[10px] text-text-secondary">{i.source === 'profile' ? 'Every month (profile)' : 'This payslip only'}</div></td>
                <td className={cell}>{i.detail}</td>
                <td className={`${cell} text-right whitespace-nowrap`}>{fmtR(i.amount)}</td>
                <td className={`${cell} whitespace-nowrap`}>{taxedText(i)}</td>
                <td className={cell}>{i.irp5 ?? '—'}</td>
                <td className={`${cell} text-right`}>{canEdit && i.source === 'payslip' && (
                  <button type="button" disabled={busy} onClick={() => void save({ one_offs: oneOffEdit(oneOffs.filter(o => o.id !== i.id)) })} className="text-[11px] text-error hover:opacity-70">Remove</button>
                )}</td>
              </tr>
            ))}</tbody>
          </table></div>
        )}
        {canEdit && (
          <div className="flex flex-wrap items-end gap-2 pt-1">
            <label className="text-[11px] text-text-secondary">Add for this payslip<br />
              <select value={oneOff.kind} onChange={e => setOneOff(o => ({ ...o, kind: e.target.value as OneOffKind }))} className={field}>
                {(Object.keys(ONE_OFF_LABEL) as OneOffKind[]).map(k => <option key={k} value={k}>{ONE_OFF_LABEL[k]}</option>)}
              </select>
            </label>
            <label className="text-[11px] text-text-secondary">What for<br /><input value={oneOff.label} onChange={e => setOneOff(o => ({ ...o, label: e.target.value }))} placeholder={oneOff.kind === 'subsistence' ? 'Trip to Durban' : 'Description'} className={`${field} w-40`} /></label>
            {oneOff.kind === 'subsistence' && (<>
              <label className="text-[11px] text-text-secondary">Nights<br /><input type="number" min="1" value={oneOff.nights} onChange={e => setOneOff(o => ({ ...o, nights: e.target.value }))} className={`${field} w-16`} /></label>
              <label className="text-[11px] text-text-secondary inline-flex items-center gap-1 h-8"><input type="checkbox" checked={oneOff.meals} onChange={e => setOneOff(o => ({ ...o, meals: e.target.checked }))} /> Covers meals</label>
            </>)}
            <label className="text-[11px] text-text-secondary">Amount (R)<br /><input type="number" min="0" step="0.01" value={oneOff.amount} onChange={e => setOneOff(o => ({ ...o, amount: e.target.value }))} className={`${field} w-28 text-right`} /></label>
            <button type="button" disabled={busy} onClick={addOneOff} className="h-8 px-3 rounded-md bg-primary text-white text-[12px] font-semibold disabled:opacity-50">Add</button>
          </div>
        )}
      </div>

      <div className="card px-3 py-2 space-y-2">
        <p className="section-label">CLAIMS PAID WITH THE SALARY</p>
        {claimsMode === 'separate' ? (
          <p className="text-[12px] text-text-secondary">This person&apos;s claims are paid separately, not with the salary. Change it on their profile or in Payroll › Settings.</p>
        ) : claims.length === 0 ? (
          <p className="text-[12px] text-text-secondary">No approved claims waiting to be paid.</p>
        ) : (
          <div className="overflow-x-auto"><table className="w-full" style={{ minWidth: 560 }}>
            <thead><tr><th className={head}></th><th className={head}>Date</th><th className={head}>What</th><th className={`${head} text-right`}>Amount</th><th className={`${head} text-right`}>Taxed part</th><th className={head}>IRP5</th></tr></thead>
            <tbody>{claims.map(c => {
              const it = claimItem(c.id)
              const on = Boolean(it)
              return (
                <tr key={c.id} className="border-b border-divider last:border-0">
                  <td className={cell}><input type="checkbox" checked={on} disabled={!canEdit || busy} onChange={() => toggleClaim(c.id)} aria-label="Pay with this salary" /></td>
                  <td className={`${cell} whitespace-nowrap`}>{new Date(`${c.claim_date}T00:00:00`).toLocaleDateString('en-ZA', { day: 'numeric', month: 'short' })}</td>
                  <td className={cell}>{KIND_LABEL[c.kind] ?? 'Other'}{c.km ? ` ${c.km} km × ${fmtR(Number(c.rate_per_km))}` : ''}{c.description ? ` · ${c.description}` : ''}
                    {it?.detail && <div className="text-[10px] text-text-secondary">{it.detail}</div>}
                    {!on && <div className="text-[10px] text-warning">Left for a later payslip</div>}</td>
                  <td className={`${cell} text-right whitespace-nowrap`}>{fmtR(Number(c.amount))}</td>
                  <td className={`${cell} text-right whitespace-nowrap`}>{on ? fmtR(it!.taxable) : '—'}</td>
                  <td className={cell}>{on ? (it!.irp5 ?? '—') : '—'}</td>
                </tr>
              )
            })}</tbody>
          </table></div>
        )}
      </div>

      <div className="card px-3 py-2 space-y-2">
        <p className="section-label">COMMISSION</p>
        {commission.length + hrCommission.length === 0 ? (
          <p className="text-[12px] text-text-secondary">No commission to pay on this payslip.</p>
        ) : (
          <div className="overflow-x-auto"><table className="w-full" style={{ minWidth: 520 }}>
            <thead><tr><th className={head}></th><th className={head}>From</th><th className={head}>How it was worked out</th><th className={`${head} text-right`}>Amount</th><th className={head}></th></tr></thead>
            <tbody>
              {commission.map(r => {
                const it = commItem(r.id)
                const on = Boolean(it)
                return (
                  <tr key={r.id} className="border-b border-divider last:border-0">
                    <td className={cell}><input type="checkbox" checked={on} disabled={!canEdit || busy} onChange={() => toggleCommission(r.id)} aria-label="Pay with this salary" /></td>
                    <td className={cell}>Quote {r.quote_number ?? ''}{!on && <div className="text-[10px] text-warning">Left for a later payslip</div>}</td>
                    <td className={cell}>{Number(r.percent)}% of {r.basis === 'sale' ? 'sale value' : 'profit'} {fmtR(Number(r.base_amount))}</td>
                    <td className={`${cell} text-right whitespace-nowrap`}>{fmtR(on ? it!.amount : Number(r.to_pay))}</td>
                    <td className={cell}></td>
                  </tr>
                )
              })}
              {hrCommission.map(i => (
                <tr key={i.id} className="border-b border-divider last:border-0">
                  <td className={cell}><input type="checkbox" checked disabled aria-label="On this payslip" /></td>
                  <td className={cell}>{i.label}<div className="text-[10px] text-text-secondary">Typed by HR</div></td>
                  <td className={cell}>{i.detail}</td>
                  <td className={`${cell} text-right whitespace-nowrap`}>{fmtR(i.amount)}</td>
                  <td className={`${cell} text-right`}>{canEdit && <button type="button" disabled={busy} onClick={() => void save({ hr_commission: hrEdit(hrCommission.filter(h => h.id !== i.id)) })} className="text-[11px] text-error hover:opacity-70">Remove</button>}</td>
                </tr>
              ))}
            </tbody>
          </table></div>
        )}
        {canEdit && (
          <div className="flex flex-wrap items-end gap-2 pt-1">
            <label className="text-[11px] text-text-secondary">Add commission<br /><input value={hrComm.label} onChange={e => setHrComm(h => ({ ...h, label: e.target.value }))} placeholder="December sales target" className={`${field} w-44`} /></label>
            <label className="text-[11px] text-text-secondary">How it was worked out<br /><input value={hrComm.detail} onChange={e => setHrComm(h => ({ ...h, detail: e.target.value }))} placeholder="5% of R30 000 sales" className={`${field} w-44`} /></label>
            <label className="text-[11px] text-text-secondary">Amount (R)<br /><input type="number" min="0" step="0.01" value={hrComm.amount} onChange={e => setHrComm(h => ({ ...h, amount: e.target.value }))} className={`${field} w-28 text-right`} /></label>
            <button type="button" disabled={busy} onClick={addHrCommission} className="h-8 px-3 rounded-md bg-primary text-white text-[12px] font-semibold disabled:opacity-50">Add</button>
          </div>
        )}
        <p className="text-[11px] text-text-secondary">Commission is taxed (PAYE) but has no UIF. IRP5 code 3606.</p>
      </div>

      {items && items.totals.amount > 0 && (
        <div className="card px-3 py-2">
          <p className="section-label">ON THIS PAYSLIP</p>
          <table className="w-full max-w-md mt-1"><tbody>
            <tr><td className={cell}>Allowances</td><td className={`${cell} text-right`}>{fmtR(items.totals.allowances)}</td></tr>
            <tr><td className={cell}>Claims paid back</td><td className={`${cell} text-right`}>{fmtR(items.totals.claims)}</td></tr>
            <tr><td className={cell}>Commission</td><td className={`${cell} text-right`}>{fmtR(items.totals.amount - items.totals.allowances - items.totals.claims)}</td></tr>
            <tr className="border-t border-divider font-semibold"><td className={cell}>Total added to pay</td><td className={`${cell} text-right`}>{fmtR(items.totals.amount)}</td></tr>
            <tr><td className={cell}>Taxed (PAYE)</td><td className={`${cell} text-right`}>{fmtR(items.totals.taxable)}</td></tr>
            <tr><td className={cell}>Not taxed</td><td className={`${cell} text-right`}>{fmtR(items.totals.non_taxable)}</td></tr>
          </tbody></table>
          <p className="text-[11px] text-text-secondary mt-1">Claims and commission are marked paid when this payslip is approved. If it goes back to pending, that is undone.</p>
        </div>
      )}
    </div>
  )
}
