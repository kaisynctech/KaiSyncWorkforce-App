'use client'

import { useCallback, useEffect, useState } from 'react'
import { useRouter } from 'next/navigation'
import { PayrollTabs } from '@/components/payroll/PayrollTabs'
import { createClient } from '@/lib/supabase/client'
import { resolveCurrentMember } from '@/lib/supabase/resolve-company'
import {
  loadPayrollSettings,
  PAYROLL_SETTINGS_DEFAULTS,
  savePayrollSettings,
} from '@/lib/payroll-settings'
import type { PayrollSettings } from '@/types/database'
import { taxTableFor, taxYearFromRow, type TaxYearTable } from '@/lib/payroll/sars-paye'
import { SarsDetailsCard } from '@/components/payroll/SarsDetailsCard'

function Sw({ checked, onChange, id }: { checked: boolean; onChange: (v: boolean) => void; id?: string }) {
  return (
    <button type="button" id={id} role="switch" aria-checked={checked} onClick={() => onChange(!checked)}
      className="relative w-[44px] h-[26px] rounded-full transition-colors shrink-0"
      style={{ backgroundColor: checked ? '#3B82F6' : 'var(--color-border)' }}>
      <span className="absolute top-[3px] left-[3px] w-5 h-5 rounded-full bg-white transition-transform"
        style={{ transform: checked ? 'translateX(18px)' : 'translateX(0)' }} />
    </button>
  )
}

/** A setting row. `id` links the label to its control (pass the same id to the control). */
function Row({ label, id, children }: { label: string; id: string; children: React.ReactNode }) {
  return (
    <div className="grid grid-cols-[1fr_auto] items-center gap-3 py-1.5 border-b border-divider last:border-0">
      <label htmlFor={id} className="text-sm text-text-primary">{label}</label>
      <div className="flex items-center gap-1">{children}</div>
    </div>
  )
}

function NumInput({ value, onChange, width = 80, step, id, ariaLabel }: {
  value: number; onChange: (v: number) => void; width?: number; step?: number; id?: string; ariaLabel?: string
}) {
  return (
    <input type="number" id={id} aria-label={ariaLabel} value={value} step={step} min={0}
      onChange={e => onChange(parseFloat(e.target.value) || 0)}
      className="dark-entry text-right text-sm"
      style={{ width }} />
  )
}

const PAY_BASIS_OPTS: { value: string; label: string }[] = [
  { value: 'monthly', label: 'Monthly' },
  { value: 'hourly', label: 'Hourly' },
  { value: 'daily', label: 'Daily' },
  { value: 'monthly_salary', label: 'Monthly salary' },
]
const PENALTY_MODES: { value: string; label: string }[] = [
  { value: 'none', label: 'No deduction' },
  { value: 'deduct_days', label: 'Deduct days' },
  { value: 'deduct_hours', label: 'Deduct hours' },
  { value: 'deduct_percent', label: 'Deduct a percentage' },
  { value: 'per_day', label: 'Per day' },
  { value: 'per_occurrence', label: 'Each time' },
  { value: 'threshold', label: 'After a limit' },
]

export default function PayrollSettingsPage() {
  const router = useRouter()
  const [settings, setSettings] = useState<Partial<PayrollSettings>>({ ...PAYROLL_SETTINGS_DEFAULTS })
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [isBusy, setIsBusy] = useState(false)
  const [errorMessage, setErrorMessage] = useState('')
  const [savedMsg, setSavedMsg] = useState('')
  const [companyId, setCompanyId] = useState<string | null>(null)
  /** This tax year's SARS row (payroll_tax_years), shown read-only. */
  const [sars, setSars] = useState<{ table: TaxYearTable; row: Record<string, unknown> } | null>(null)

  const load = useCallback(async () => {
    setLoading(true)
    setErrorMessage('')
    const supabase = createClient()
    const member = await resolveCurrentMember(supabase)
    if (!member) { setError('not_linked'); setLoading(false); return }
    setCompanyId(member.companyId)

    const [result, ty] = await Promise.all([
      loadPayrollSettings(supabase, member.companyId),
      supabase.from('payroll_tax_years').select('*'),
    ])
    const rows = (ty.data ?? []) as Record<string, unknown>[]
    const tables = rows.map(taxYearFromRow).filter((t): t is TaxYearTable => t != null)
    const table = taxTableFor(null, tables)
    setSars({ table, row: rows.find(x => Number(x.tax_year) === table.taxYear) ?? {} })
    if (!result.ok) {
      setErrorMessage(result.message)
      setSettings({ ...PAYROLL_SETTINGS_DEFAULTS, company_id: member.companyId })
    } else {
      setSettings(result.settings)
    }
    setLoading(false)
  }, [])

  useEffect(() => { load() }, [load])

  const set = <K extends keyof PayrollSettings>(k: K, v: PayrollSettings[K]) =>
    setSettings(prev => ({ ...prev, [k]: v }))

  async function save() {
    if (!companyId) return
    setIsBusy(true)
    setErrorMessage('')
    setSavedMsg('')
    const supabase = createClient()
    const result = await savePayrollSettings(supabase, companyId, settings)
    if (!result.ok) setErrorMessage(result.message)
    else {
      // Payslips still waiting for approval pick up the SDL / ETI switches straight away.
      await supabase.rpc('hr_refresh_employer_costs' as never, { p_company_id: companyId } as never)
      setSavedMsg('Payroll settings saved.')
    }
    setIsBusy(false)
  }

  if (loading) return (
    <div className="flex items-center justify-center h-full">
      <span className="text-text-secondary text-[13px]">Loading…</span>
    </div>
  )

  if (error === 'not_linked') return (
    <div className="flex items-center justify-center h-full">
      <div className="text-center space-y-2">
        <span className="material-icons text-[48px] text-text-disabled">person_off</span>
        <p className="text-[14px] font-semibold text-text-primary">Account not linked</p>
        <p className="text-[13px] text-text-secondary">
          Your account is not linked to an active employee record.<br/>
          Please contact your administrator.
        </p>
      </div>
    </div>
  )

  const s = { ...PAYROLL_SETTINGS_DEFAULTS, ...settings } as PayrollSettings

  return (
    <div className="h-full flex flex-col">
      <div className="px-4 pt-3 pb-3 border-b border-divider shrink-0 bg-surface">
        <h1 className="text-[18px] font-semibold text-text-primary">Payroll</h1>
        <PayrollTabs active="settings" />
      </div>

      <div className="flex-1 overflow-y-auto p-4 space-y-4 max-w-2xl">
        <div className="card p-4">
          <p className="section-label">PAYROLL ENGINE</p>
          <p className="text-xs text-text-secondary mt-1">
            How payslips are worked out, taxed and released for this company.
          </p>
        </div>

        <div className="card p-4">
          <p className="section-label mb-3">PAY CALCULATION</p>
          <Row label="Default pay basis" id="ps-basis">
            <select id="ps-basis" value={s.payroll_default_pay_basis} onChange={e => set('payroll_default_pay_basis', e.target.value)}
              className="dark-entry appearance-none text-sm" style={{ width: 140 }}>
              {PAY_BASIS_OPTS.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
            </select>
          </Row>
          <Row label="Default hourly rate (R)" id="ps-1">
            <NumInput id="ps-1" value={s.default_hourly_rate} onChange={v => set('default_hourly_rate', v)} />
          </Row>
          <Row label="Overtime multiplier" id="ps-2">
            <NumInput id="ps-2" value={s.overtime_multiplier} onChange={v => set('overtime_multiplier', v)} step={0.1} />
          </Row>
          <Row label="Overtime after (hours a day)" id="ps-3">
            <NumInput id="ps-3" value={s.overtime_threshold_hours} onChange={v => set('overtime_threshold_hours', v)} />
          </Row>
          <Row label="Overtime for salary staff" id="ps-4">
            <Sw id="ps-4" checked={s.allow_overtime_for_salary} onChange={v => set('allow_overtime_for_salary', v)} />
          </Row>
          <Row label="Pay overtime only when approved (Attendance › Overtime)" id="ps-ot-approval">
            <Sw id="ps-ot-approval" checked={s.overtime_needs_approval} onChange={v => set('overtime_needs_approval', v)} />
          </Row>
          {s.overtime_needs_approval && <p className="text-[12px] text-text-secondary px-1 pb-1">Clocked overtime waits for HR to approve it (all, part or none) before it is paid. A day nobody approves pays no overtime. Approve it before you approve the payslips.</p>}
          <Row label="Full salary for mid-month joiners" id="ps-5">
            <Sw id="ps-5" checked={s.pay_full_salary_for_mid_month_joiners} onChange={v => set('pay_full_salary_for_mid_month_joiners', v)} />
          </Row>
          <div className="grid grid-cols-[1fr_auto] items-start gap-3 py-1.5">
            <div>
              <p className="text-sm text-text-primary">Public holidays not worked</p>
              <p className="text-[11px] text-text-secondary mt-0.5">A public holiday on someone&apos;s normal work day is always paid (BCEA s18). Salary staff keep their full salary; hourly and daily staff get a normal day&apos;s pay.</p>
            </div>
            <span className="text-[12px] font-semibold text-success whitespace-nowrap">Always paid</span>
          </div>
        </div>

        <div className="card p-4">
          <p className="section-label">CLAIMS AND COMMISSION</p>
          <p className="text-[12px] text-text-secondary mt-1 mb-3">How approved staff claims (travel, tolls, receipts) are paid. Each person can have their own setting on their profile.</p>
          <div role="radiogroup" aria-label="How claims are paid" className="space-y-2 mb-3">
            {([
              { v: 'payroll', t: 'With the salary (recommended)', d: 'Approved claims go onto the next payslip, taxed correctly and shown on the IRP5. They are marked paid when the payslip is approved.' },
              { v: 'separate', t: 'Separately', d: 'You pay claims yourself and mark them paid on the Claims tab. Travel paid above the SARS rate per km is then not taxed through payroll.' },
            ] as const).map(o => (
              <label key={o.v} className="flex items-start gap-2 cursor-pointer">
                <input type="radio" name="ps-claims-mode" className="mt-1" checked={(s.claims_pay_mode === 'separate' ? 'separate' : 'payroll') === o.v} onChange={() => set('claims_pay_mode', o.v)} />
                <span><span className="text-sm text-text-primary font-medium">{o.t}</span><br /><span className="text-[11px] text-text-secondary">{o.d}</span></span>
              </label>
            ))}
          </div>
          <p className="text-[12px] text-text-secondary">Commission is paid on the payslip so PAYE is deducted (no UIF on commission). It shows on each payslip&apos;s Claims tab, where HR can also add commission worked out any other way.</p>
        </div>

        <div className="card p-4">
          <p className="section-label">SUNDAY AND PUBLIC HOLIDAY WORK</p>
          <p className="text-[12px] text-text-secondary mt-1 mb-3">
            How much extra to pay when someone works on a Sunday or a public holiday. Each payslip shows how it was worked out, and paying less than the law needs a recorded reason.
          </p>
          <div role="radiogroup" aria-label="Sunday and public holiday pay" className="space-y-2 mb-2">
            {([
              { v: 'law', t: 'The law (BCEA) – recommended', d: 'Sundays: double, or 1.5× for people who normally work Sundays. Public holidays worked: at least double. People earning above the BCEA threshold or set as senior managers follow the law for them.' },
              { v: 'more', t: 'More than the law', d: 'Your own rates below. KaiSync still makes sure nobody gets less than the law.' },
            ] as const).map(o => (
              <label key={o.v} className="flex items-start gap-2 cursor-pointer">
                <input type="radio" name="ps-sh-mode" className="mt-1" checked={(s.sunday_holiday_mode === 'more' ? 'more' : 'law') === o.v} onChange={() => set('sunday_holiday_mode', o.v)} />
                <span>
                  <span className="block text-sm font-medium text-text-primary">{o.t}</span>
                  <span className="block text-[12px] text-text-secondary">{o.d}</span>
                </span>
              </label>
            ))}
          </div>
          {s.sunday_holiday_mode === 'more' && (
            <>
              <Row label="Sunday, for people who normally work Sundays (at least 1.5×)" id="ps-sh-1">
                <NumInput id="ps-sh-1" value={s.sunday_ordinary_rate} onChange={v => set('sunday_ordinary_rate', v)} step={0.25} />
              </Row>
              <Row label="Sunday, for everyone else (at least 2×)" id="ps-sh-2">
                <NumInput id="ps-sh-2" value={s.sunday_other_rate} onChange={v => set('sunday_other_rate', v)} step={0.25} />
              </Row>
              <Row label="Public holiday worked (at least 2×)" id="ps-sh-3">
                <NumInput id="ps-sh-3" value={s.holiday_worked_rate} onChange={v => set('holiday_worked_rate', v)} step={0.25} />
              </Row>
              <Row label="Also pay these rates to people above the threshold and senior managers" id="ps-sh-4">
                <Sw id="ps-sh-4" checked={s.sunday_holiday_above_threshold} onChange={v => set('sunday_holiday_above_threshold', v)} />
              </Row>
              {(s.sunday_ordinary_rate < 1.5 || s.sunday_other_rate < 2 || s.holiday_worked_rate < 2) && (
                <p className="text-[12px] text-error px-1 pt-1">Rates below the law are saved as the legal minimum (1.5×, 2×, 2×).</p>
              )}
            </>
          )}
          <p className="text-[12px] text-text-secondary px-1 pt-2">
            Someone on a bargaining council or sectoral agreement, or a senior manager, is set on their profile (Pay rules). Independent contractors are not on payroll.
          </p>
        </div>

        <div className="card p-4">
          <p className="section-label">TIME &amp; ATTENDANCE</p>
          <p className="text-xs text-text-secondary mt-1 mb-3">
            Used when building sessions and calculating late time for payroll.
            Overtime starts at the time set on the time template.
            Anyone without their own time template uses the company default template.
          </p>
          <Row label="Sign-in grace period (minutes)" id="ps-8">
            <NumInput id="ps-8" value={s.late_threshold_minutes} onChange={v => set('late_threshold_minutes', v)} />
          </Row>
          <Row label="Deduct absent days from pay" id="ps-9">
            <Sw id="ps-9" checked={s.deduct_absent_from_pay} onChange={v => set('deduct_absent_from_pay', v)} />
          </Row>
          <Row label="Salary staff: ignore attendance penalties" id="ps-10">
            <Sw id="ps-10" checked={s.salary_ignore_attendance_deductions} onChange={v => set('salary_ignore_attendance_deductions', v)} />
          </Row>
          <div className="pt-3">
            <button
              onClick={() => router.push('/dashboard/time-templates')}
              className="bg-surface-dark text-primary rounded-lg text-[13px] px-3.5 py-2.5 hover:opacity-80 transition-opacity">
              Manage Time Templates
            </button>
          </div>
        </div>

        <div className="card p-4">
          <p className="section-label mb-3">ATTENDANCE PENALTIES</p>
          {([
            ['When someone is absent', 'absent_penalty_mode', 'absent_penalty_threshold', 'absent_penalty_deduct_days', 'Limit (days)', 'Deduct (days)'],
            ['When someone is late', 'late_penalty_mode', 'late_penalty_threshold', 'late_penalty_deduct_hours', 'Limit (minutes)', 'Deduct (hours)'],
            ['When someone leaves early', 'early_penalty_mode', 'early_penalty_threshold', 'early_penalty_deduct_hours', 'Limit (minutes)', 'Deduct (hours)'],
          ] as [string, keyof PayrollSettings, keyof PayrollSettings, keyof PayrollSettings, string, string][]).map(
            ([label, modeK, threshK, deductK, tLabel, dLabel]) => (
              <div key={String(modeK)} className="mb-3">
                <Row label={label} id={`ps-${String(modeK)}`}>
                  <select id={`ps-${String(modeK)}`} value={s[modeK] as string} onChange={e => set(modeK, e.target.value as never)}
                    className="dark-entry appearance-none text-sm" style={{ width: 140 }}>
                    {PENALTY_MODES.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
                  </select>
                </Row>
                <div className="grid grid-cols-[1fr_auto] items-center gap-3 py-1.5 border-b border-divider last:border-0">
                  <span className="text-sm text-text-secondary">{tLabel} / {dLabel}</span>
                  <div className="flex items-center gap-1">
                    <NumInput ariaLabel={`${label}: ${tLabel}`} value={s[threshK] as number} onChange={v => set(threshK, v as never)} width={50} />
                    <span className="text-text-secondary text-sm">/</span>
                    <NumInput ariaLabel={`${label}: ${dLabel}`} value={s[deductK] as number} onChange={v => set(deductK, v as never)} width={50} />
                  </div>
                </div>
              </div>
            )
          )}
        </div>

        <div className="card p-4">
          <p className="section-label mb-3">STATUTORY &amp; TAX (SARS)</p>
          <Row label="UIF enabled" id="ps-11">
            <Sw id="ps-11" checked={s.uif_enabled} onChange={v => set('uif_enabled', v)} />
          </Row>
          <div className="grid grid-cols-[1fr_auto] items-center gap-3 py-1.5 border-b border-divider">
            <span className="text-sm text-text-primary">UIF rate % / ceiling (R)</span>
            <div className="flex items-center gap-1">
              <NumInput ariaLabel="UIF rate %" value={s.uif_rate_percent} onChange={v => set('uif_rate_percent', v)} width={50} step={0.1} />
              <span className="text-text-secondary text-sm">/</span>
              <NumInput ariaLabel="UIF ceiling (R)" value={s.uif_ceiling_monthly} onChange={v => set('uif_ceiling_monthly', v)} width={80} />
            </div>
          </div>
          <Row label="PAYE enabled" id="ps-12">
            <Sw id="ps-12" checked={s.paye_enabled} onChange={v => set('paye_enabled', v)} />
          </Row>
          <p className="text-[12px] text-text-secondary px-1 py-2">
            PAYE uses the SARS tables for each payslip&apos;s tax year (below). A fixed PAYE amount or a tax directive on the person still overrides the tables. A bonus is taxed as a once-off payment.
          </p>
        </div>

        <div className="card p-4">
          <p className="section-label mb-3">SARS REGISTRATION</p>
          <Row label="PAYE reference number" id="ps-paye-ref">
            <input id="ps-paye-ref" type="text" value={s.paye_reference} onChange={e => set('paye_reference', e.target.value)} placeholder="7…" className="dark-entry text-sm" style={{ width: 160 }} />
          </Row>
          <Row label="UIF reference number" id="ps-uif-ref">
            <input id="ps-uif-ref" type="text" value={s.uif_reference} onChange={e => set('uif_reference', e.target.value)} placeholder="U…" className="dark-entry text-sm" style={{ width: 160 }} />
          </Row>
          <Row label="SDL reference number" id="ps-sdl-ref">
            <input id="ps-sdl-ref" type="text" value={s.sdl_reference} onChange={e => set('sdl_reference', e.target.value)} placeholder="L…" className="dark-entry text-sm" style={{ width: 160 }} />
          </Row>
          <Row label="Registered for SDL (1% of pay, paid by the company)" id="ps-sdl">
            <Sw id="ps-sdl" checked={s.sdl_registered} onChange={v => set('sdl_registered', v)} />
          </Row>
          <Row label="Claim ETI (Employment Tax Incentive)" id="ps-eti">
            <Sw id="ps-eti" checked={s.eti_registered} onChange={v => set('eti_registered', v)} />
          </Row>
          <Row label="Business in a Special Economic Zone (no ETI age limit)" id="ps-sez">
            <Sw id="ps-sez" checked={s.eti_sez} onChange={v => set('eti_sez', v)} />
          </Row>
          <p className="text-[12px] text-text-secondary px-1 py-2">
            SDL applies when the company&apos;s pay is over R500 000 a year. Employer UIF (1%) is always added. ETI is worked out per person from their ID number, date of birth, start date, pay and hours; switch off people who are connected to the owner or are domestic workers on their profile.
          </p>
        </div>

        <SarsDetailsCard value={s.sars_details} onChange={v => set('sars_details', v)} />

        {sars && (
          <div className="card p-4">
            <p className="section-label mb-3">SARS FIGURES IN USE · TAX YEAR {sars.table.taxYear}</p>
            {(() => { const R = (n: unknown) => `R${Number(n ?? 0).toLocaleString('en-ZA', { maximumFractionDigits: 2 })}`; const r = sars.row; return (
              <dl className="grid grid-cols-[1fr_auto] gap-x-3 gap-y-1.5 text-[12.5px]">
                <dt className="text-text-secondary">Tax year</dt><dd className="text-right font-medium">{sars.table.startsOn} to {sars.table.endsOn}</dd>
                <dt className="text-text-secondary">Brackets</dt><dd className="text-right font-medium">{sars.table.brackets.map(b => `${Math.round(b.rate * 100)}%`).join(' · ')}</dd>
                <dt className="text-text-secondary">Rebates (under 65 / 65+ / 75+)</dt><dd className="text-right font-medium">{R(sars.table.rebatePrimary)} / {R(sars.table.rebateSecondary)} / {R(sars.table.rebateTertiary)}</dd>
                <dt className="text-text-secondary">Medical credit a month</dt><dd className="text-right font-medium">{R(sars.table.medicalCreditMain)} + {R(sars.table.medicalCreditOtherDependant)} per extra dependant</dd>
                <dt className="text-text-secondary">UIF</dt><dd className="text-right font-medium">{Number(r.uif_rate ?? 0.01) * 100}% + {Number(r.uif_rate ?? 0.01) * 100}% employer</dd>
                <dt className="text-text-secondary">SDL</dt><dd className="text-right font-medium">{Number(r.sdl_rate ?? 0.01) * 100}% (over {R(r.sdl_threshold_annual ?? 500000)} a year)</dd>
                <dt className="text-text-secondary">Minimum wage (for ETI)</dt><dd className="text-right font-medium">{R(r.nmw_hourly)} an hour</dd>
              </dl>
            ) })()}
            <p className="mt-2 text-[11.5px] text-text-secondary">Kept up to date by KaiSync. A new tax year is added after each February Budget; payslips from 1 March use it automatically.</p>
          </div>
        )}

        <div className="card p-4">
          <p className="section-label mb-3">PAYSLIPS &amp; RELEASE</p>
          <Row label="Payslip release day (0 = manual)" id="ps-13">
            <NumInput id="ps-13" value={s.payslip_release_day} onChange={v => set('payslip_release_day', v)} />
          </Row>
          <Row label="Auto-release on release day" id="ps-14">
            <Sw id="ps-14" checked={s.auto_release_payslips_on_release_day} onChange={v => set('auto_release_payslips_on_release_day', v)} />
          </Row>
          <Row label="Public holidays (dates, comma-separated)" id="ps-15">
            <input id="ps-15" type="text" value={s.public_holidays_text}
              onChange={e => set('public_holidays_text', e.target.value)}
              placeholder="2026-12-25, 2026-12-26"
              className="dark-entry text-sm" style={{ width: 160 }} />
          </Row>
        </div>

        {errorMessage && <p className="text-error text-sm text-center">{errorMessage}</p>}
        {savedMsg && <p className="text-success text-sm text-center">{savedMsg}</p>}

        <button onClick={save} disabled={isBusy}
          className="btn-primary w-full h-11 text-[14px] disabled:opacity-50">
          {isBusy ? 'Saving…' : 'Save Payroll Settings'}
        </button>
      </div>
    </div>
  )
}
