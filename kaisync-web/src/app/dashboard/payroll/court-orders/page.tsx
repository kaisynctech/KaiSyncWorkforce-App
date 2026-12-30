'use client'

/**
 * Payroll › Court orders (31 Dec 2026): what was deducted for each court order in a month and what to pay each
 * creditor, court or SARS (less the company's commission on garnishee orders). HR pays them; KaiSync does not.
 */
import { useCallback, useEffect, useState } from 'react'
import Link from 'next/link'
import { createClient } from '@/lib/supabase/client'
import { resolveCurrentMember } from '@/lib/supabase/resolve-company'
import { PayrollTabs } from '@/components/payroll/PayrollTabs'
import { COURT_ORDER_KIND_LABEL, isCourtOrderLine, orderIdOfLine, payOverFor, type CourtOrderKind, type CourtOrderRow } from '@/lib/payroll/court-orders'

type Order = CourtOrderRow & { pay_to: string | null; employee_id: string }
type Slip = { id: string; employee_id: string; status: string; payslip_lines: unknown; employees: { name: string | null; surname: string | null } | null }
type Row = { slipId: string; person: string; status: string; order: Order | null; label: string; deducted: number; commission: number; payOver: number }

const R = (v: number) => `R${v.toLocaleString('en-ZA', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
const pad = (n: number) => String(n).padStart(2, '0')
const STATUS: Record<string, string> = { pending: 'Not approved yet', approved: 'Approved', paid: 'Paid' }

export default function PayrollCourtOrdersPage() {
  const now = new Date()
  const [month, setMonth] = useState(`${now.getFullYear()}-${pad(now.getMonth() + 1)}`)
  const [rows, setRows] = useState<Row[] | null>(null)
  const [error, setError] = useState<string | null>(null)

  const load = useCallback(async (m: string) => {
    setRows(null); setError(null)
    const supabase = createClient()
    const member = await resolveCurrentMember(supabase)
    if (!member) { setError('You are not linked to a company.'); return }
    const [y, mo] = m.split('-').map(Number)
    const start = `${m}-01`, end = `${m}-${pad(new Date(y, mo, 0).getDate())}`
    const [{ data: slips, error: sErr }, { data: orders, error: oErr }] = await Promise.all([
      supabase.from('payment_approvals').select('id, employee_id, status, payslip_lines, employees(name, surname)')
        .eq('company_id', member.companyId).gte('period_start', start).lte('period_start', end).neq('status', 'rejected'),
      supabase.from('employee_court_orders' as never)
        .select('id, employee_id, kind, payee, reference, pay_to, monthly_amount, total_owed, paid_before, commission_percent, starts_on, ends_on')
        .eq('company_id', member.companyId),
    ])
    if (sErr || oErr) { setError((sErr ?? oErr)?.message ?? 'Could not load.'); return }
    const byId = new Map(((orders ?? []) as unknown as Order[]).map(o => [o.id, o]))
    const out: Row[] = []
    for (const s of (slips ?? []) as unknown as Slip[]) {
      const deds = (s.payslip_lines as { extraDeductions?: { id?: string; label?: string; amount?: number }[] } | null)?.extraDeductions ?? []
      for (const l of deds) {
        if (!isCourtOrderLine(l.id) || !(Number(l.amount) > 0)) continue
        const o = byId.get(orderIdOfLine(l.id)) ?? null
        const pay = payOverFor(o ?? { kind: 'other', commission_percent: 0 }, Number(l.amount))
        out.push({
          slipId: s.id, person: `${s.employees?.name ?? ''} ${s.employees?.surname ?? ''}`.trim(), status: s.status, order: o,
          label: String(l.label ?? ''), deducted: Number(l.amount), commission: pay.commission, payOver: pay.payOver,
        })
      }
    }
    out.sort((a, b) => (a.order?.payee ?? a.label).localeCompare(b.order?.payee ?? b.label) || a.person.localeCompare(b.person))
    setRows(out)
  }, [])
  useEffect(() => { void load(month) }, [load, month]) // eslint-disable-line react-hooks/set-state-in-effect

  const th = 'text-left px-2 py-1.5 text-[11.5px] font-semibold text-text-primary bg-primary/10 whitespace-nowrap'
  const td = 'px-2 py-1.5 text-[12.5px] border-b border-divider align-top'
  const total = (k: 'deducted' | 'commission' | 'payOver') => (rows ?? []).reduce((t, r) => t + r[k], 0)
  const notApproved = new Set((rows ?? []).filter(r => r.status === 'pending').map(r => r.slipId)).size

  return (
    <div className="h-full flex flex-col">
      <div className="px-4 pt-3 pb-3 border-b border-divider shrink-0 bg-surface">
        <h1 className="text-[18px] font-semibold text-text-primary">Payroll</h1>
        <PayrollTabs active="court" />
      </div>
      <div className="flex-1 min-h-0 overflow-auto p-4 space-y-3">
        <div>
          <p className="text-[14px] font-semibold text-text-primary">Court orders to pay</p>
          <p className="text-[12px] text-text-secondary">What was deducted from pay for each order this month, and what to pay each creditor, court or SARS. Garnishee orders: the company may keep its commission (up to 5%). Add or change orders on the person&apos;s profile.</p>
        </div>
        <label className="text-[12px] text-text-secondary">Month<br />
          <input type="month" aria-label="Month" value={month} onChange={e => e.target.value && setMonth(e.target.value)} className="h-8 rounded-md border border-border bg-surface px-2 text-[12.5px]" />
        </label>
        {error && <p className="text-[12.5px] text-[#991B1B]">{error}</p>}
        {!rows && !error && <p className="text-[12.5px] text-text-secondary">Loading…</p>}
        {rows && rows.length === 0 && <p className="text-[12.5px] text-text-secondary">No court order deductions on this month&apos;s payslips.</p>}
        {rows && rows.length > 0 && (
          <>
            {notApproved > 0 && <p className="text-[12.5px] text-[#92400E]">{notApproved} of these payslips {notApproved === 1 ? 'is' : 'are'} not approved yet: the amounts can still change.</p>}
            <div className="overflow-x-auto">
              <table className="border-collapse">
                <thead><tr>
                  <th className={th}>Pay to</th><th className={th}>Person</th>
                  <th className={`${th} text-right`}>Deducted</th><th className={`${th} text-right`}>Company keeps</th><th className={`${th} text-right`}>Pay to them</th>
                  <th className={th}>Payslip</th><th className={th}>How to pay</th>
                </tr></thead>
                <tbody>
                  {rows.map((r, i) => (
                    <tr key={`${r.slipId}-${i}`}>
                      <td className={td}>{r.order?.payee ?? r.label}<br /><span className="text-[11.5px] text-text-secondary">{r.order ? `${COURT_ORDER_KIND_LABEL[r.order.kind as CourtOrderKind] ?? r.order.kind}${r.order.reference ? ` · ref ${r.order.reference}` : ''}` : 'Order deleted'}</span></td>
                      <td className={td}>{r.person}</td>
                      <td className={`${td} text-right whitespace-nowrap`}>{R(r.deducted)}</td>
                      <td className={`${td} text-right whitespace-nowrap`}>{r.commission > 0 ? R(r.commission) : '—'}</td>
                      <td className={`${td} text-right whitespace-nowrap font-semibold`}>{R(r.payOver)}</td>
                      <td className={`${td} whitespace-nowrap`}><Link className="text-primary" href={`/dashboard/payroll/${r.slipId}`}>{STATUS[r.status] ?? r.status}</Link></td>
                      <td className={`${td} text-[12px]`}>{r.order?.pay_to ?? '—'}</td>
                    </tr>
                  ))}
                  <tr className="font-semibold">
                    <td className={td}>Total</td><td className={td} />
                    <td className={`${td} text-right whitespace-nowrap`}>{R(total('deducted'))}</td>
                    <td className={`${td} text-right whitespace-nowrap`}>{R(total('commission'))}</td>
                    <td className={`${td} text-right whitespace-nowrap`}>{R(total('payOver'))}</td>
                    <td className={td} /><td className={td} />
                  </tr>
                </tbody>
              </table>
            </div>
          </>
        )}
      </div>
    </div>
  )
}
