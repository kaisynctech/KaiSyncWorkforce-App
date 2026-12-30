'use client'

/**
 * Court orders on a payslip (31 Dec 2026): what each order deducts this month, what is still owed after it, what to pay
 * the creditor (less the company's commission on garnishee orders), and warnings when garnishee orders are more than 25%
 * of basic salary or the deductions are more than the pay. The lines themselves are deduction lines "co:<order id>".
 */
import { useEffect, useState } from 'react'
import { createClient } from '@/lib/supabase/client'
import {
  COURT_ORDER_KIND_LABEL, garnisheeShare, isCourtOrderLine, orderIdOfLine, owedOn, paidByOrder, payOverFor,
  type CourtOrderKind, type CourtOrderRow,
} from '@/lib/payroll/court-orders'

type Line = { id: string; label: string; amount: number }
const R = (v: number) => `R${v.toLocaleString('en-ZA', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`

export function CourtOrdersOnPayslip({ paymentId, employeeId, periodStart, deductions, basic, grossMinusDeductions }: {
  paymentId: string
  employeeId: string
  periodStart: string
  deductions: Line[]
  basic: number
  /** Gross pay less all deductions (can be below zero). */
  grossMinusDeductions: number
}) {
  const lines = deductions.filter(l => isCourtOrderLine(l.id))
  const [orders, setOrders] = useState<CourtOrderRow[] | null>(null)
  const [paid, setPaid] = useState<Record<string, number>>({})
  const has = lines.length > 0

  useEffect(() => {
    if (!has) return
    const supabase = createClient()
    void (async () => {
      const [{ data }, { data: slips }] = await Promise.all([
        supabase.from('employee_court_orders' as never)
          .select('id, kind, payee, reference, monthly_amount, total_owed, paid_before, commission_percent, starts_on, ends_on')
          .eq('employee_id', employeeId),
        supabase.from('payment_approvals').select('id, payslip_lines').eq('employee_id', employeeId)
          .in('status', ['approved', 'paid']).lt('period_start', periodStart).neq('id', paymentId),
      ])
      setOrders((data ?? []) as unknown as CourtOrderRow[])
      setPaid(paidByOrder((slips ?? []) as { payslip_lines: unknown }[]))
    })()
  }, [has, employeeId, periodStart, paymentId])

  if (!has) return null
  const byId = new Map((orders ?? []).map(o => [o.id, o]))
  const share = garnisheeShare(lines, orders ?? [], basic)
  const th = 'text-left px-2 py-1.5 text-[11.5px] font-semibold text-text-primary bg-primary/10 whitespace-nowrap'
  const td = 'px-2 py-1.5 text-[12.5px] border-b border-divider align-top'

  return (
    <div className="mt-4 rounded-lg border border-divider p-3">
      <p className="text-[12px] font-semibold tracking-wide text-text-primary">COURT ORDERS</p>
      <p className="text-[12px] text-text-secondary">Deducted after tax. Change an order on the person&apos;s profile; an amount typed on this payslip stays as typed.</p>
      <div className="mt-2 overflow-x-auto">
        <table className="border-collapse">
          <thead><tr><th className={th}>Order</th><th className={`${th} text-right`}>This payslip</th><th className={`${th} text-right`}>Still owed after</th><th className={`${th} text-right`}>Pay to them</th></tr></thead>
          <tbody>
            {lines.map(l => {
              const o = byId.get(orderIdOfLine(l.id))
              const owed = o ? owedOn(o, (paid[o.id] ?? 0) + l.amount) : null
              const pay = o ? payOverFor(o, l.amount) : null
              return (
                <tr key={l.id}>
                  <td className={td}>{o ? o.payee : l.label}<br /><span className="text-[11.5px] text-text-secondary">{o ? `${COURT_ORDER_KIND_LABEL[o.kind as CourtOrderKind] ?? o.kind}${o.reference ? ` · ref ${o.reference}` : ''}` : orders ? 'Order deleted' : ''}</span></td>
                  <td className={`${td} text-right whitespace-nowrap`}>{R(l.amount)}</td>
                  <td className={`${td} text-right whitespace-nowrap`}>{!o ? '—' : owed == null ? 'No total' : R(owed)}</td>
                  <td className={`${td} text-right whitespace-nowrap`}>{pay ? R(pay.payOver) : '—'}{pay && pay.commission > 0 ? <><br /><span className="text-[11.5px] text-text-secondary">company keeps {R(pay.commission)}</span></> : null}</td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
      {orders && share.over && (
        <p className="mt-2 text-[12.5px] text-[#92400E]">Garnishee orders on this payslip are {R(share.total)} ({share.percent}% of the basic salary {R(basic)}). The law allows at most 25% ({R(share.limit)}): check the orders with the creditors or the court.</p>
      )}
      {grossMinusDeductions < -0.004 && (
        <p className="mt-2 text-[12.5px] text-[#991B1B]">The deductions are {R(-grossMinusDeductions)} more than the pay this month. Lower a deduction on this payslip before it is approved.</p>
      )}
    </div>
  )
}
