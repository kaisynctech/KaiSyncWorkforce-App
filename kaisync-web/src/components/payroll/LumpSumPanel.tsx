'use client'

/**
 * Lump sums paid with a SARS tax directive (31 Dec 2026): severance (3901), other lump sums on leaving (3907) and pay for
 * earlier tax years from a settlement, arbitration award or court order (3623). HR applies for the directive on SARS
 * eFiling (IRP3(a) for severance and lump sums); SARS sets the tax. The payslip line carries the code, the tax, the
 * directive number and date (see lib/payroll/back-pay.ts), so PAYE = monthly PAYE + the directive's tax, and the IRP5
 * gets the code and the directive.
 */
import { useState } from 'react'
import {
  LUMP_SUM_CODES, LUMP_SUM_NAME, cleanDirective, lumpSumLineId, lumpSumsOf, type LumpSumCode,
} from '@/lib/payroll/back-pay'

type Line = { id: string; label: string; amount: number }
const R = (v: number) => `R${v.toLocaleString('en-ZA', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
const day = (d: string) => new Date(`${d}T00:00:00`).toLocaleDateString('en-ZA', { day: 'numeric', month: 'short', year: 'numeric' })
const num = (s: string) => { const n = Number(String(s).replace(/\s/g, '').replace(',', '.')); return Number.isFinite(n) ? n : NaN }
const HELP: Record<LumpSumCode, string> = {
  '3901': 'Paid because of retrenchment (staff cut or the company closed), or when the person is 55 or older or can no longer work because of ill health. IRP5 3901; tax in 4115.',
  '3907': 'Any other lump sum paid because the person leaves, that is not a severance benefit. IRP5 3907; tax in 4102.',
  '3623': 'Back pay (antedated salary) for an earlier tax year, e.g. from a pay increase, settlement, arbitration award or court order. IRP5 3623; tax in 4102.',
}

export function LumpSumPanel({ editable, extraEarnings, today, onApply }: {
  editable: boolean
  extraEarnings: Line[]
  today: string
  onApply: (earnings: Line[]) => void
}) {
  const [open, setOpen] = useState(false)
  const [f, setF] = useState({ code: '3901' as LumpSumCode, directive: '', issued: '', amount: '', tax: '' })
  const [error, setError] = useState<string | null>(null)
  const onSlip = lumpSumsOf(extraEarnings)

  function add() {
    const directive = cleanDirective(f.directive)
    const amount = num(f.amount), tax = num(f.tax)
    if (!directive) { setError('Type the directive number from SARS.'); return }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(f.issued) || f.issued > today || f.issued < '2000-01-01') { setError('Choose the date SARS issued the directive.'); return }
    if (!(amount > 0)) { setError('Type the lump sum on the directive.'); return }
    if (!(tax >= 0) || tax > amount) { setError('Type the tax SARS set on the directive (R0 up to the lump sum).'); return }
    if (onSlip.some(l => l.directive === directive && l.code === f.code)) { setError('This directive is already on the payslip.'); return }
    if (onSlip.length >= 5) { setError('SARS allows at most 5 directives on one tax certificate.'); return }
    const line: Line = {
      id: lumpSumLineId({ code: f.code, tax: Math.round(tax * 100) / 100, directive, issued: f.issued }),
      label: `${LUMP_SUM_NAME[f.code]} (directive ${directive})`.slice(0, 80),
      amount: Math.round(amount * 100) / 100,
    }
    setError(null); setOpen(false); setF({ code: '3901', directive: '', issued: '', amount: '', tax: '' })
    onApply([...extraEarnings, line])
  }

  if (!onSlip.length && !editable) return null
  const th = 'text-left px-2 py-1.5 text-[11.5px] font-semibold text-text-primary bg-primary/10 whitespace-nowrap'
  const td = 'px-2 py-1.5 text-[12.5px] border-b border-divider align-top'
  const inp = 'h-8 rounded-md border border-border bg-surface px-2 text-[12.5px]'
  const lab = 'text-[12px] text-text-secondary'

  return (
    <div className="mt-4 rounded-lg border border-divider p-3">
      <p className="text-[12px] font-semibold tracking-wide text-text-primary">LUMP SUMS WITH A SARS TAX DIRECTIVE</p>
      <p className="text-[12px] text-text-secondary">Severance, other lump sums when someone leaves, and pay for earlier tax years. Apply for the directive on SARS eFiling first; PAYE takes off exactly the tax on the directive.</p>
      {onSlip.length > 0 && (
        <div className="mt-2 overflow-x-auto">
          <table className="border-collapse">
            <thead><tr><th className={th}>Lump sum</th><th className={th}>Directive</th><th className={`${th} text-right`}>Amount</th><th className={`${th} text-right`}>Tax (SARS)</th><th className={th}>IRP5</th></tr></thead>
            <tbody>
              {onSlip.map(l => (
                <tr key={`${l.code}-${l.directive}`}>
                  <td className={td}>{LUMP_SUM_NAME[l.code]}</td>
                  <td className={`${td} whitespace-nowrap`}>{l.directive}<br /><span className="text-[11.5px] text-text-secondary">issued {day(l.issued)}</span></td>
                  <td className={`${td} text-right whitespace-nowrap`}>{R(l.amount)}</td>
                  <td className={`${td} text-right whitespace-nowrap`}>{R(l.tax)}</td>
                  <td className={`${td} whitespace-nowrap`}>{l.code} · tax {l.code === '3901' ? '4115' : '4102'}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="mt-1 text-[11.5px] text-text-secondary">To change one, remove its line above and add it again. Not part of next month&apos;s payslip.</p>
        </div>
      )}
      {editable && !open && (
        <button type="button" className="mt-2 h-8 px-3 rounded-md border border-border text-[12.5px]" onClick={() => { setError(null); setOpen(true) }}>Add a lump sum with a directive</button>
      )}
      {editable && open && (
        <div className="mt-2 border-l-2 border-primary pl-3 space-y-2">
          <label className={lab}>What it is<br />
            <select aria-label="Kind of lump sum" className={inp} value={f.code} onChange={e => setF({ ...f, code: e.target.value as LumpSumCode })}>
              {LUMP_SUM_CODES.map(c => <option key={c} value={c}>{LUMP_SUM_NAME[c]} ({c})</option>)}
            </select>
          </label>
          <p className="text-[11.5px] text-text-secondary">{HELP[f.code]}</p>
          <div className="flex flex-wrap gap-2 items-end">
            <label className={lab}>Directive number<br /><input aria-label="Directive number" className={`${inp} w-44`} maxLength={20} value={f.directive} onChange={e => setF({ ...f, directive: e.target.value })} /></label>
            <label className={lab}>Date issued<br /><input aria-label="Date issued" type="date" className={inp} max={today} value={f.issued} onChange={e => setF({ ...f, issued: e.target.value })} /></label>
          </div>
          <div className="flex flex-wrap gap-2 items-end">
            <label className={lab}>Lump sum on the directive (R)<br /><input aria-label="Lump sum amount" className={`${inp} w-40`} inputMode="decimal" value={f.amount} onChange={e => setF({ ...f, amount: e.target.value })} /></label>
            <label className={lab}>Tax on the directive (R)<br /><input aria-label="Tax on the directive" className={`${inp} w-40`} inputMode="decimal" value={f.tax} onChange={e => setF({ ...f, tax: e.target.value })} /></label>
          </div>
          {error && <p className="text-[12px] text-[#991B1B]">{error}</p>}
          <div className="flex gap-2">
            <button type="button" className="h-8 px-3 rounded-md bg-primary text-white text-[12.5px]" onClick={add}>Add to the payslip</button>
            <button type="button" className="h-8 px-3 rounded-md text-[12.5px]" onClick={() => setOpen(false)}>Close</button>
          </div>
        </div>
      )}
    </div>
  )
}
