/**
 * Everything the year-end checks and the IRP5 / IT3(a) certificates need for one company and tax year, loaded
 * the same way for both (29 Dec 2026). Read-only.
 */
import type { SupabaseClient } from '@supabase/supabase-js'
import { loadPayrollSettings } from '@/lib/payroll-settings'
import { taxYearFromRow, type TaxYearTable } from '@/lib/payroll/sars-paye'
import { parseSarsDetails, sarsDetailsIssues, type SarsCodeSettings } from '@/lib/sars-codes'
import type { CheckFiling, CheckPerson, CheckSlip, OpeningAmount, OpeningEmp201, OpeningPerson } from '@/lib/sars-checks'
import type { CertPerson } from '@/lib/irp5-certificate'

export type YearData = {
  slips: CheckSlip[]
  people: (CheckPerson & CertPerson)[]
  opening: { people: OpeningPerson[]; amounts: OpeningAmount[]; emp201: OpeningEmp201[] }
  filings: CheckFiling[]
  codes: SarsCodeSettings
  refs: { paye: string; uif: string; sdl: string; sdlRegistered: boolean; etiSez: boolean }
  detailsIssues: string[]
  tables: TaxYearTable[]
  employer: { trading_name: string; paye_reference: string; sdl_reference: string; uif_reference: string; details: Record<string, unknown> }
}

const PEOPLE_COLS = 'id, name, surname, employee_number, id_number, tax_number, date_of_birth, address, email, bank_account, bank_branch_code, bank_name, account_type, worker_type, employment_date, termination_date, medical_aid_dependants, tax_directive_rate_percent, tax_directive_number, phone, id_type, passport_country, res_unit, res_complex, res_street_number, res_street, res_suburb, res_city, res_postal_code, res_country'

export async function loadYearData(supabase: SupabaseClient, companyId: string, taxYear: number): Promise<YearData> {
  const start = `${taxYear - 1}-03-01`, end = new Date(Date.UTC(taxYear, 2, 0)).toISOString().slice(0, 10)
  const slips: CheckSlip[] = []
  for (let from = 0; ; from += 1000) {
    const { data, error } = await supabase.from('payment_approvals')
      .select('id, employee_id, status, period_start, period_end, gross_pay, paye_amount, uif_employee, uif_employer, sdl_amount, eti_amount, eti_month, eti_remuneration, eti_hours, eti_wage_rate, eti_min_wage, earnings_breakdown, deductions_breakdown, payslip_lines, pay_items, sunday_holiday, benefits')
      .eq('company_id', companyId).gte('period_start', start).lte('period_start', end).order('period_start').order('id').range(from, from + 999)
    if (error) throw new Error(error.message)
    slips.push(...((data ?? []) as unknown as CheckSlip[]))
    if ((data ?? []).length < 1000) break
  }
  const [emp, ppl, amt, e201, fil, settings, company, tax] = await Promise.all([
    supabase.from('employees').select(PEOPLE_COLS).eq('company_id', companyId),
    supabase.from('payroll_opening_people' as never).select('employee_id, period_from, period_to, interim_certificate, import:payroll_opening_imports!inner(removed_at)').eq('company_id', companyId).eq('tax_year', taxYear).is('import.removed_at', null),
    supabase.from('payroll_opening_amounts' as never).select('employee_id, code, amount, import:payroll_opening_imports!inner(removed_at)').eq('company_id', companyId).eq('tax_year', taxYear).is('import.removed_at', null),
    supabase.from('payroll_opening_emp201' as never).select('month, paye, sdl, uif, eti, paid_amount, paid_on, prn, import:payroll_opening_imports!inner(removed_at)').eq('company_id', companyId).eq('tax_year', taxYear).is('import.removed_at', null),
    supabase.from('payroll_sars_filings' as never).select('period_start, paye, sdl, uif, eti, total_due, amount_paid, paid_on, prn').eq('company_id', companyId).gte('period_start', start).lte('period_start', end),
    loadPayrollSettings(supabase, companyId),
    supabase.from('companies').select('name').eq('id', companyId).maybeSingle(),
    supabase.from('payroll_tax_years' as never).select('*'),
  ])
  const err = [emp, ppl, amt, e201, fil].find(r => r.error)?.error
  if (err) throw new Error(err.message)
  if (!settings.ok) throw new Error(settings.message)
  const s = settings.settings
  const num = (v: unknown) => Number(v ?? 0)
  return {
    slips,
    people: (emp.data ?? []) as unknown as YearData['people'],
    opening: {
      people: (ppl.data ?? []) as unknown as OpeningPerson[],
      amounts: ((amt.data ?? []) as unknown as OpeningAmount[]).map(a => ({ ...a, amount: num(a.amount) })),
      emp201: ((e201.data ?? []) as unknown as OpeningEmp201[]).map(e => ({ ...e, paye: num(e.paye), sdl: num(e.sdl), uif: num(e.uif), eti: num(e.eti), paid_amount: e.paid_amount === null ? null : num(e.paid_amount) })),
    },
    filings: (fil.data ?? []) as unknown as CheckFiling[],
    codes: s.sars_codes,
    refs: { paye: s.paye_reference, uif: s.uif_reference, sdl: s.sdl_reference, sdlRegistered: s.sdl_registered, etiSez: s.eti_sez },
    detailsIssues: sarsDetailsIssues(parseSarsDetails(s.sars_details), ((company.data as { name?: string } | null)?.name) ?? ''),
    employer: {
      trading_name: (parseSarsDetails(s.sars_details).trading_name || ((company.data as { name?: string } | null)?.name) || '').trim(),
      paye_reference: String(s.paye_reference ?? '').replace(/\s/g, ''), sdl_reference: s.sdl_reference, uif_reference: s.uif_reference,
      details: parseSarsDetails(s.sars_details) as unknown as Record<string, unknown>,
    },
    tables: tax.error ? [] : ((tax.data ?? []) as Record<string, unknown>[]).map(taxYearFromRow).filter((t): t is TaxYearTable => t !== null),
  }
}
