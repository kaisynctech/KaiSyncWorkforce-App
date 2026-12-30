'use client'

/**
 * Net to gross for a salary (31 Dec 2026): HR types the take-home pay agreed with the person and the app works out the
 * monthly salary (gross) that leaves it, with the same PAYE and UIF the payslips use. The salary is still saved as gross.
 */
import { useEffect, useMemo, useState } from 'react'
import { createClient } from '@/lib/supabase/client'
import { loadPayrollSettings } from '@/lib/payroll-settings'
import { taxTableFor, taxYearFromRow, type TaxYearTable } from '@/lib/payroll/sars-paye'
import { birthFromId } from '@/lib/sars-checks'
import type { BenefitRow } from '@/lib/payroll/benefits'
import { salaryForTakeHome, type SalaryContext } from '@/lib/payroll/net-to-gross'

const pad = (n: number) => String(n).padStart(2, '0')
const fmtR = (n: number) => `R ${n.toLocaleString('en-ZA', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
const num = (s: string) => { const n = parseFloat(s); return Number.isFinite(n) ? n : 0 }

type PersonTax = {
  date_of_birth: string | null; tax_directive_rate_percent: number | null; paye_fixed_amount: number | null
  uif_fixed_amount: number | null; uif_rate_percent: number | null
}

export type SalaryFormFigures = {
  idNumber: string; pension: string; medicalAid: string; medicalDependants: string; union: string; uifExempt: boolean
}

export function SalaryFromTakeHome({ companyId, employeeId, form, onUse }: {
  companyId: string
  employeeId?: string | null
  form: SalaryFormFigures
  onUse: (gross: string) => void
}) {
  const [open, setOpen] = useState(false)
  const [want, setWant] = useState('')
  const [other, setOther] = useState('')
  const [loaded, setLoaded] = useState<{ tables: TaxYearTable[]; uifRate: number; uifCeiling: number; person: PersonTax | null; benefits: BenefitRow[] } | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!open || loaded) return
    const supabase = createClient()
    void (async () => {
      const [ty, settings, person, benefits] = await Promise.all([
        supabase.from('payroll_tax_years').select('*'),
        loadPayrollSettings(supabase, companyId),
        employeeId
          ? supabase.from('employees').select('date_of_birth, tax_directive_rate_percent, paye_fixed_amount, uif_fixed_amount, uif_rate_percent').eq('id', employeeId).maybeSingle()
          : Promise.resolve({ data: null, error: null }),
        employeeId
          ? supabase.from('employee_benefits' as never).select('id, kind, label, amount, percent, car_value, car_maintenance_plan, business_use_80, employee_pays, starts_on, ends_on').eq('employee_id', employeeId)
          : Promise.resolve({ data: [], error: null }),
      ])
      if (person.error || benefits.error) { setError('Could not load this person\'s tax details. Try again.'); return }
      const s = settings.ok ? settings.settings : null
      setLoaded({
        tables: ((ty.data ?? []) as Record<string, unknown>[]).map(taxYearFromRow).filter((t): t is TaxYearTable => t != null),
        uifRate: s && s.uif_rate_percent > 0 ? s.uif_rate_percent : 1,
        uifCeiling: s && s.uif_ceiling_monthly > 0 ? s.uif_ceiling_monthly : 17712,
        person: (person.data ?? null) as PersonTax | null,
        benefits: (benefits.data ?? []) as unknown as BenefitRow[],
      })
    })()
  }, [open, loaded, companyId, employeeId])

  const now = new Date()
  const today = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`
  const periodStart = `${today.slice(0, 8)}01`
  const periodEnd = `${today.slice(0, 8)}${pad(new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate())}`

  const result = useMemo(() => {
    if (!loaded || !(num(want) > 0)) return null
    const p = loaded.person
    const table = taxTableFor(periodEnd, loaded.tables)
    const ctx: SalaryContext = {
      table,
      dateOfBirth: p?.date_of_birth ?? birthFromId(form.idNumber.trim(), today),
      ownPension: num(form.pension), ownMedicalAid: num(form.medicalAid), medicalAidDependants: num(form.medicalDependants),
      union: num(form.union), other: num(other),
      benefitRows: loaded.benefits, periodStart, periodEnd,
      uifRatePercent: Number(p?.uif_rate_percent) > 0 ? Number(p?.uif_rate_percent) : loaded.uifRate,
      uifCeiling: loaded.uifCeiling, uifExempt: form.uifExempt, uifFixed: Number(p?.uif_fixed_amount) || 0,
      directiveRatePercent: Number(p?.tax_directive_rate_percent) > 0 ? Number(p?.tax_directive_rate_percent) : null,
      payeFixed: Number(p?.paye_fixed_amount) || 0,
    }
    return { r: salaryForTakeHome(num(want), ctx), table }
  }, [loaded, want, other, form, periodStart, periodEnd, today])

  if (!open) {
    return (
      <button type="button" onClick={() => setOpen(true)} className="mt-1 text-[12px] font-medium text-primary hover:underline">
        Work out from take-home pay
      </button>
    )
  }

  const td = 'px-2 py-1.5 text-[12.5px] border-b border-divider'
  const inp = 'h-8 w-full rounded-md border border-border bg-surface px-2 text-[13px] text-text-primary outline-none'
  const r = result?.r ?? null

  return (
    <div className="mt-2 rounded-lg border border-divider p-3">
      <p className="text-[13px] font-semibold text-text-primary">Work out the salary from take-home pay</p>
      <p className="text-[12px] text-text-secondary">Type what the person should get in their bank account each month. The salary is worked out with this month&apos;s SARS tables, the deductions on this form{employeeId ? ' and the company benefits on their profile' : ''}.</p>
      <div className="mt-2 grid grid-cols-1 sm:grid-cols-2 gap-2">
        <label className="text-[12px] text-text-secondary">Take-home pay wanted (R)
          <input type="number" min="0" step="0.01" inputMode="decimal" aria-label="Take-home pay wanted" value={want} onChange={e => setWant(e.target.value)} className={inp} />
        </label>
        <label className="text-[12px] text-text-secondary">Other deductions a month, e.g. a loan (R, optional)
          <input type="number" min="0" step="0.01" inputMode="decimal" aria-label="Other deductions a month" value={other} onChange={e => setOther(e.target.value)} className={inp} />
        </label>
      </div>
      {error && <p className="mt-2 text-[12px] text-red-600">{error}</p>}
      {!loaded && !error && <p className="mt-2 text-[12px] text-text-secondary">Loading tax details…</p>}
      {loaded && num(want) > 0 && !r && <p className="mt-2 text-[12px] text-red-600">That take-home can&apos;t be reached. Check the figures.</p>}
      {r && (
        <div className="mt-2 overflow-x-auto">
          <table className="w-full border-collapse">
            <tbody>
              <tr><td className={`${td} font-semibold`}>Monthly salary (gross)</td><td className={`${td} text-right font-semibold`}>{fmtR(r.gross)}</td></tr>
              {r.benefitsTaxable > 0 && <tr><td className={td}>Company benefits taxed (not paid in cash)</td><td className={`${td} text-right`}>{fmtR(r.benefitsTaxable)}</td></tr>}
              <tr><td className={td}>PAYE</td><td className={`${td} text-right`}>− {fmtR(r.paye)}</td></tr>
              <tr><td className={td}>UIF</td><td className={`${td} text-right`}>− {fmtR(r.uif)}</td></tr>
              {r.ownDeductions > 0 && <tr><td className={td}>Own pension, medical aid and union</td><td className={`${td} text-right`}>− {fmtR(r.ownDeductions)}</td></tr>}
              {r.other > 0 && <tr><td className={td}>Other deductions</td><td className={`${td} text-right`}>− {fmtR(r.other)}</td></tr>}
              <tr><td className={`${td} font-semibold`}>Take-home pay</td><td className={`${td} text-right font-semibold`}>{fmtR(r.takeHome)}</td></tr>
            </tbody>
          </table>
          <p className="mt-1 text-[11.5px] text-text-secondary">Tax year {result ? `${result.table.startsOn.slice(0, 4)}/${result.table.endsOn.slice(2, 4)}` : ''}. Take-home will change when SARS tables, deductions or benefits change; the salary stays as saved.</p>
        </div>
      )}
      <div className="mt-2 flex gap-2">
        <button type="button" disabled={!r} onClick={() => { if (r) { onUse(r.gross.toFixed(2)); setOpen(false) } }}
          className="h-8 rounded-md bg-primary px-3 text-[12.5px] font-medium text-white disabled:opacity-50">Use this salary</button>
        <button type="button" onClick={() => setOpen(false)} className="h-8 rounded-md border border-border px-3 text-[12.5px] text-text-primary">Close</button>
      </div>
    </div>
  )
}
