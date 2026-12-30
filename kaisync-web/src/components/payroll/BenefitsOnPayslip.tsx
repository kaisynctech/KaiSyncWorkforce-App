/**
 * Company contributions and fringe benefits on a payslip (30 Dec 2026). Not paid in cash, so not in gross or net pay;
 * PAYE and UIF include the taxed part. Set on the person's profile; the payroll function puts them on the payslip.
 */
import type { BenefitsOnSlip } from '@/lib/payroll/benefits'

const R = (v: number) => `R${v.toLocaleString('en-ZA', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`

export function BenefitsOnPayslip({ benefits }: { benefits: BenefitsOnSlip }) {
  if (benefits.items.length === 0) return null
  const th = 'text-left px-2 py-1.5 text-[11.5px] font-semibold text-text-primary bg-primary/10 whitespace-nowrap'
  const td = 'px-2 py-1.5 text-[12.5px] border-b border-divider align-top'
  return (
    <div className="card px-4 py-3 space-y-2">
      <div>
        <p className="section-label">BENEFITS (NOT PAID IN CASH)</p>
        <p className="text-[12.5px] text-text-secondary">Paid or given by the company. Not part of net pay, but PAYE and UIF include the taxed part. Change them on the person&apos;s profile, then press &quot;Update payslips&quot;.</p>
      </div>
      <div className="overflow-x-auto">
        <table className="border-collapse">
          <thead><tr><th className={th}>Benefit</th><th className={`${th} text-right`}>Value</th><th className={`${th} text-right`}>Taxed</th><th className={th}>How</th><th className={th}>IRP5</th></tr></thead>
          <tbody>
            {benefits.items.map(i => (
              <tr key={i.id}>
                <td className={td}>{i.label}</td>
                <td className={`${td} text-right whitespace-nowrap`}>{R(i.value)}</td>
                <td className={`${td} text-right whitespace-nowrap`}>{R(i.taxable)}</td>
                <td className={`${td} text-text-secondary`}>{i.detail}</td>
                <td className={td}>{i.irp5}</td>
              </tr>
            ))}
            <tr><td className={`${td} font-semibold`}>Total</td><td className={`${td} text-right font-semibold whitespace-nowrap`}>{R(benefits.totals.value)}</td><td className={`${td} text-right font-semibold whitespace-nowrap`}>{R(benefits.totals.taxable)}</td><td className={td} /><td className={td} /></tr>
          </tbody>
        </table>
      </div>
    </div>
  )
}
