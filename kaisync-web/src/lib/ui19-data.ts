/** Loads what the UI-19 needs for a month (31 Dec 2026): employer details, people and that month's payslips. */
import type { SupabaseClient } from '@supabase/supabase-js'
import { loadPayrollSettings } from '@/lib/payroll-settings'
import { parseSarsDetails } from '@/lib/sars-codes'
import { monthBounds, type Ui19Employer, type Ui19Person, type Ui19Slip } from '@/lib/ui19'

const s = (v: unknown) => String(v ?? '').trim()

export async function loadUi19(supabase: SupabaseClient, companyId: string, month: string, employeeId?: string) {
  const { start, end } = monthBounds(month)
  let people = supabase.from('employees')
    .select('id, name, surname, id_number, id_type, employment_date, termination_date, termination_reason, uif_exempt, worker_type, is_active, daily_hours, work_days_weekly, pay_by_hour')
    .eq('company_id', companyId)
  let slips = supabase.from('payment_approvals').select('employee_id, status, gross_pay, regular_hours, overtime_hours, pay_basis, payslip_lines')
    .eq('company_id', companyId).gte('period_start', start).lte('period_start', end).neq('status', 'rejected')
  if (employeeId) { people = people.eq('id', employeeId); slips = slips.eq('employee_id', employeeId) }
  const [settings, company, pRes, sRes] = await Promise.all([
    loadPayrollSettings(supabase, companyId),
    supabase.from('companies').select('name, legal_name, registration_number, address, postal_address, contact_email, contact_phone').eq('id', companyId).maybeSingle(),
    people.limit(5000),
    slips.limit(10000),
  ])
  if (!settings.ok) throw new Error(settings.message)
  if (pRes.error) throw new Error(pRes.error.message)
  if (sRes.error) throw new Error(sRes.error.message)
  const st = settings.settings
  const d = parseSarsDetails(st.sars_details)
  const c = (company.data ?? {}) as Record<string, unknown>
  const street = [d.unit_number && `Unit ${d.unit_number}`, d.complex, [d.street_number, d.street].filter(Boolean).join(' '), d.suburb, d.city, d.postal_code].filter(Boolean).join(', ')
  const employer: Ui19Employer = {
    uifReference: s(st.uif_reference), payeReference: s(st.paye_reference).replace(/\s/g, ''),
    tradingName: s(d.trading_name) || s(c.name), physicalAddress: street || s(c.address), postalAddress: s(c.postal_address),
    registrationNumber: s(c.registration_number), email: s(d.contact_email) || s(c.contact_email), phone: s(d.contact_phone) || s(c.contact_phone),
    authorisedPerson: `${s(d.contact_first_name)} ${s(d.contact_surname)}`.trim(),
  }
  return { employer, people: (pRes.data ?? []) as unknown as Ui19Person[], slips: (sRes.data ?? []) as unknown as Ui19Slip[] }
}

/** What is missing on the employer part of the form. */
export function ui19EmployerIssues(e: Ui19Employer): string[] {
  const out: string[] = []
  if (!e.uifReference) out.push('UIF reference number is missing (Payroll settings)')
  if (!e.tradingName) out.push('Trading name is missing')
  if (!e.physicalAddress) out.push('Business address is missing (Payroll settings › SARS details)')
  if (!e.authorisedPerson) out.push('Authorised person is missing (Payroll settings › SARS contact person)')
  return out
}
