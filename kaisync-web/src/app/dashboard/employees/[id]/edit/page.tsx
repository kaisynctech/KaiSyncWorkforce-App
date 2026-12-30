'use client'

import { EmployeeAllowances } from '@/components/payroll/EmployeeAllowances'
import { ErrorWithUpgrade } from '@/components/billing/ErrorWithUpgrade'
import { useEffect, useRef, useState } from 'react'
import { useParams, useRouter } from 'next/navigation'
import Link from 'next/link'
import { createClient } from '@/lib/supabase/client'
import { SalaryFromTakeHome } from '@/components/payroll/SalaryFromTakeHome'
import { resolveCurrentMember } from '@/lib/supabase/resolve-company'
import { cn } from '@/lib/utils'
import { SectionCard, FormField, entryClass } from '@/components/SectionCard'
import { FormSelect } from '@/components/FormSelect'
import { FormDateInput } from '@/components/FormDateInput'
import { Toggle } from '@/components/Toggle'
import { missingRateMessage, resolvePayRates } from '@/lib/pay-rates'
import { StepUpDialog } from '@/components/step-up-dialog'
import {
  CREATE_ACCESS_LEVELS,
  EMPLOYMENT_TYPES,
  normalizeAccessLevel,
  normalizeEmploymentType,
} from '@/lib/employee-taxonomy'
import { sendEmployeeInvite } from '@/lib/employee-invite'
import { listExtraBranchIds, saveExtraBranches } from '@/lib/employee-branches'
import {
  deleteEmployee,
  getEmployee,
  listBranches,
  listManagerOptions,
  listShiftTemplates,
  setEmployeeActive,
  updateEmployee,
} from '@/lib/employees'
import { refreshCurrentPendingPayslip } from '@/lib/payroll'
import { bceaNoticeWeeks, isFixedTerm } from '@/lib/contract-details'

const todayLocalIso = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}` }
import type { Branch, ShiftTemplate, Employee } from '@/types/database'

const ACCOUNT_TYPES = ['Cheque', 'Savings', 'Transmission']

export default function EditEmployeePage({
  embedded = false,
  onSaved,
}: {
  embedded?: boolean
  onSaved?: () => void
} = {}) {
  const { id } = useParams<{ id: string }>()
  const router = useRouter()

  const [employee, setEmployee] = useState<Employee | null>(null)
  const [companyId, setCompanyId] = useState<string | null>(null)
  const [callerRole, setCallerRole] = useState<string | null>(null)
  const [branches, setBranches] = useState<Branch[]>([])
  const [templates, setTemplates] = useState<ShiftTemplate[]>([])
  const [managers, setManagers] = useState<Pick<Employee, 'id' | 'name' | 'surname'>[]>([])
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [archiving] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [initialActive, setInitialActive] = useState(true)

  // Form state
  const [isActive, setIsActive] = useState(true)
  const [firstName, setFirstName] = useState('')
  const [lastName, setLastName] = useState('')
  const [email, setEmail] = useState('')
  const [phone, setPhone] = useState('')
  const [idNumber, setIdNumber] = useState('')
  const [employeeNumber, setEmployeeNumber] = useState('')
  const [position, setPosition] = useState('')
  const [department, setDepartment] = useState('')
  const [branchId, setBranchId] = useState('')
  const [secondBranchOn, setSecondBranchOn] = useState(false)
  const [secondBranchId, setSecondBranchId] = useState('')
  const [templateId, setTemplateId] = useState('')
  const [employmentType, setEmploymentType] = useState('permanent')
  const [accessLevel, setAccessLevel] = useState('employee')
  const [managerId, setManagerId] = useState('')
  const [employmentDate, setEmploymentDate] = useState('')
  const [inviteMsg, setInviteMsg] = useState<string | null>(null)
  const [monthlySalary, setMonthlySalary] = useState('')
  const [payByHour, setPayByHour] = useState(false)
  const [payBasis, setPayBasis] = useState('hourly')
  const [hourlyRateInput, setHourlyRateInput] = useState('')
  const [dailyRateInput, setDailyRateInput] = useState('')
  const [payeRate, setPayeRate] = useState('')
  const [exemptUif, setExemptUif] = useState(false)
  // ETI (Employment Tax Incentive): HR marks the two cases KaiSync can't see from the record.
  const [etiConnected, setEtiConnected] = useState(false)
  const [etiDomestic, setEtiDomestic] = useState(false)
  const [etiInitial, setEtiInitial] = useState('false|false')
  // Contract details (separate save; loaded on their own so the rest of the page never depends on them).
  const [contractEnd, setContractEnd] = useState('')
  const [fixedTermReason, setFixedTermReason] = useState('')
  const [probationEnd, setProbationEnd] = useState('')
  const [noticeWeeks, setNoticeWeeks] = useState('')
  const [contractInitial, setContractInitial] = useState<string | null>(null)
  // Sunday / public holiday pay rule (BCEA s16, s18), 23 Dec 2026.
  const [shRule, setShRule] = useState<'company' | 'senior_manager' | 'agreement'>('company')
  const [shAgreement, setShAgreement] = useState('')
  const [shSunday, setShSunday] = useState('')
  const [shHoliday, setShHoliday] = useState('')
  const [shInitial, setShInitial] = useState('company|||')
  const [etiStatus, setEtiStatus] = useState<string | null>(null)
  const [payFullMonthlySalary, setPayFullMonthlySalary] = useState(false)
  const [medicalAid, setMedicalAid] = useState('')
  const [medicalDependants, setMedicalDependants] = useState('')
  const [pension, setPension] = useState('')
  const [union, setUnion] = useState('')
  const [workDays, setWorkDays] = useState('5')
  const [dailyHours, setDailyHours] = useState('8')
  const [bankName, setBankName] = useState('')
  const [accountNumber, setAccountNumber] = useState('')
  const [bankBranchCode, setBankBranchCode] = useState('')
  const [accountType, setAccountType] = useState('')

  const [stepUpOpen, setStepUpOpen] = useState(false)
  const [stepUpBusy, setStepUpBusy] = useState(false)
  const [stepUpError, setStepUpError] = useState<string | null>(null)
  const stepUpResolverRef = useRef<((password: string | null) => void) | null>(null)

  function promptStepUpPassword(): Promise<string | null> {
    setStepUpError(null)
    setStepUpBusy(false)
    setStepUpOpen(true)
    return new Promise(resolve => {
      stepUpResolverRef.current = resolve
    })
  }

  function finishStepUpPrompt(password: string | null) {
    const resolve = stepUpResolverRef.current
    stepUpResolverRef.current = null
    setStepUpOpen(false)
    setStepUpBusy(false)
    setStepUpError(null)
    resolve?.(password)
  }

  useEffect(() => { loadData() }, [id])

  async function loadData() {
    const supabase = createClient()
    const member = await resolveCurrentMember(supabase)
    if (!member) { setError('not_linked'); setLoading(false); return }
    setCompanyId(member.companyId)

    const [empRes, br, tmpl, mgr, roleRes] = await Promise.all([
      getEmployee(supabase, member.companyId, id),
      listBranches(supabase, member.companyId),
      listShiftTemplates(supabase, member.companyId),
      listManagerOptions(supabase, member.companyId, id),
      supabase.rpc('get_my_role', { p_company_id: member.companyId }),
    ])

    setCallerRole(typeof roleRes.data === 'string' ? roleRes.data : null)

    if (!empRes.ok) { setError(empRes.message); setLoading(false); return }
    const emp = empRes.data
    if (!emp) { setLoading(false); return }

    setEmployee(emp)
    if (br.ok) setBranches(br.data)
    if (tmpl.ok) setTemplates(tmpl.data)
    if (mgr.ok) setManagers(mgr.data)

    // Populate form
    setIsActive(emp.is_active)
    setInitialActive(emp.is_active)
    setFirstName(emp.name)
    setLastName(emp.surname)
    setEmail(emp.email ?? '')
    setPhone(emp.phone ?? '')
    setIdNumber(emp.id_number ?? '')
    setEmployeeNumber(emp.employee_number ?? '')
    setPosition(emp.position ?? '')
    setDepartment(emp.department ?? '')
    setBranchId(emp.branch_id ?? '')
    const extra = await listExtraBranchIds(supabase, member.companyId, id)
    const extras = extra.ok ? extra.ids.filter(branch => branch !== emp.branch_id) : []
    setSecondBranchOn(extras.length > 0)
    setSecondBranchId(extras[0] ?? '')
    setTemplateId(emp.shift_template_id ?? '')
    setEmploymentType(normalizeEmploymentType(emp.employment_type))
    setAccessLevel(normalizeAccessLevel(emp.access_level))
    const raw = emp as Employee & {
      paye_rate_percent?: number | null
      uif_exempt?: boolean | null
      pay_full_monthly_salary?: boolean | null
      work_days_weekly?: number | null
      account_type?: string | null
    }
    setManagerId(emp.manager_id ?? '')
    setEmploymentDate(emp.employment_date ?? '')
    void createClient().from('employees').select('contract_end_date, fixed_term_reason, probation_end_date, notice_weeks' as never).eq('id', id).maybeSingle().then(({ data, error: cErr }) => {
      if (cErr || !data) return
      const c = data as unknown as { contract_end_date: string | null; fixed_term_reason: string | null; probation_end_date: string | null; notice_weeks: number | null }
      setContractEnd(c.contract_end_date ?? ''); setFixedTermReason(c.fixed_term_reason ?? ''); setProbationEnd(c.probation_end_date ?? ''); setNoticeWeeks(c.notice_weeks ? String(c.notice_weeks) : '')
      setContractInitial(`${c.contract_end_date ?? ''}|${c.fixed_term_reason ?? ''}|${c.probation_end_date ?? ''}|${c.notice_weeks ?? ''}`)
    })
    setMonthlySalary(emp.monthly_salary?.toString() ?? '')
    setPayByHour(emp.pay_by_hour ?? false)
    setPayBasis(emp.pay_basis ?? 'hourly')
    setHourlyRateInput(Number(emp.hourly_rate) > 0 ? Number(emp.hourly_rate).toFixed(2) : '')
    setDailyRateInput(Number(emp.daily_rate) > 0 ? Number(emp.daily_rate).toFixed(2) : '')
    setPayeRate((raw.paye_rate_percent ?? emp.paye_rate)?.toString() ?? '')
    setExemptUif(raw.uif_exempt ?? emp.exempt_from_uif ?? false)
    {
      const eti = emp as Employee & { eti_connected_person?: boolean | null; eti_domestic_worker?: boolean | null }
      setEtiConnected(Boolean(eti.eti_connected_person))
      setEtiDomestic(Boolean(eti.eti_domestic_worker))
      setEtiInitial(`${Boolean(eti.eti_connected_person)}|${Boolean(eti.eti_domestic_worker)}`)
      const sh = emp as Employee & { sunday_holiday_rule?: string | null; sunday_holiday_agreement?: string | null; sunday_holiday_agreement_sunday?: number | null; sunday_holiday_agreement_holiday?: number | null }
      const rule = sh.sunday_holiday_rule === 'senior_manager' || sh.sunday_holiday_rule === 'agreement' ? sh.sunday_holiday_rule : 'company'
      const agreement = sh.sunday_holiday_agreement ?? ''
      const sun = sh.sunday_holiday_agreement_sunday != null ? String(sh.sunday_holiday_agreement_sunday) : ''
      const hol = sh.sunday_holiday_agreement_holiday != null ? String(sh.sunday_holiday_agreement_holiday) : ''
      setShRule(rule)
      setShAgreement(agreement)
      setShSunday(sun)
      setShHoliday(hol)
      setShInitial(`${rule}|${agreement}|${sun}|${hol}`)
      const { data: last } = await supabase.from('payment_approvals').select('eti_note, eti_amount, period_end')
        .eq('employee_id', id).order('period_end', { ascending: false }).limit(1).maybeSingle()
      const l = last as { eti_note: string | null; eti_amount: number | null; period_end: string } | null
      setEtiStatus(l?.eti_note ? `${l.eti_note}${Number(l.eti_amount) > 0 ? ` · R${Number(l.eti_amount).toFixed(2)}` : ''} (payslip to ${l.period_end})` : null)
    }
    setPayFullMonthlySalary(Boolean(raw.pay_full_monthly_salary))
    setMedicalAid(emp.medical_aid_deduction?.toString() ?? '')
    setMedicalDependants(emp.medical_aid_dependants ? String(emp.medical_aid_dependants) : '')
    setPension(emp.pension_deduction?.toString() ?? '')
    setUnion(emp.union_deduction?.toString() ?? '')
    setWorkDays((raw.work_days_weekly ?? emp.work_days_per_week)?.toString() ?? '5')
    setDailyHours(emp.daily_hours?.toString() ?? '8')
    setBankName(emp.bank_name ?? '')
    setAccountNumber(emp.bank_account ?? '')
    setBankBranchCode(emp.bank_branch_code ?? '')
    setAccountType(
      raw.account_type
        ? raw.account_type.charAt(0).toUpperCase() + raw.account_type.slice(1).toLowerCase()
        : ''
    )

    setLoading(false)
  }

  const daysNum = parseFloat(workDays) || 5
  const hoursNum = parseFloat(dailyHours) || 8
  const salaryNum = parseFloat(monthlySalary) || 0
  const payRateInput = {
    monthlySalary: salaryNum,
    payByHour,
    payBasis,
    hourlyRate: parseFloat(hourlyRateInput) || 0,
    dailyRate: parseFloat(dailyRateInput) || 0,
    workDaysWeekly: daysNum,
    dailyHours: hoursNum,
  }
  const payRates = resolvePayRates(payRateInput)

  async function handleSave() {
    if (!companyId || !firstName.trim() || !lastName.trim()) {
      setError('First name and last name are required.')
      return
    }
    const rateProblem = missingRateMessage(payRateInput)
    if (rateProblem) {
      setError(rateProblem)
      return
    }
    if (shRule === 'agreement') {
      const sun = Number(shSunday)
      const hol = Number(shHoliday)
      if (!shAgreement.trim() || !shSunday.trim() || !shHoliday.trim() || !(sun >= 0 && sun <= 5) || !(hol >= 0 && hol <= 5)) {
        setError('Pay rules: give the agreement name and its Sunday and public holiday rates (0 to 5).')
        return
      }
    }
    setSaving(true)
    setError(null)
    const supabase = createClient()
    const branchName = branchId
      ? (branches.find(b => b.id === branchId)?.name ?? null)
      : null

    const updated = await updateEmployee(
      supabase,
      id,
      {
        companyId,
        name: firstName,
        surname: lastName,
        email,
        phone,
        idNumber,
        employeeNumber,
        position,
        department,
        branchId: branchId || null,
        branchName,
        shiftTemplateId: templateId || null,
        employmentType,
        workerType: 'employee',
        accessLevel,
        managerId: managerId || null,
        employmentDate: employmentDate || null,
        monthlySalary: salaryNum,
        payByHour,
        payBasis,
        payFullMonthlySalary,
        payeRatePercent: payeRate ? parseFloat(payeRate) : null,
        uifExempt: exemptUif,
        medicalAidDeduction: medicalAid ? parseFloat(medicalAid) : 0,
        medicalAidDependants: parseInt(medicalDependants, 10) || 0,
        pensionDeduction: pension ? parseFloat(pension) : 0,
        unionDeduction: union ? parseFloat(union) : 0,
        workDaysWeekly: daysNum,
        dailyHours: hoursNum,
        hourlyRate: payRates.hourlyRate,
        dailyRate: payRates.dailyRate,
        bankName,
        bankAccount: accountNumber,
        bankBranchCode,
        accountType,
      },
      { promptPassword: promptStepUpPassword }
    )

    if (!updated.ok) {
      setSaving(false)
      setError(updated.message)
      return
    }
    if (contractInitial !== null && `${contractEnd}|${fixedTermReason.trim()}|${probationEnd}|${noticeWeeks}` !== contractInitial) {
      if (contractEnd && employmentDate && contractEnd < employmentDate) { setSaving(false); setError('Profile saved. Contract details were not saved: the contract end date is before the employment date.'); return }
      if (noticeWeeks && (Number(noticeWeeks) < 1 || Number(noticeWeeks) > 52)) { setSaving(false); setError('Profile saved. Contract details were not saved: notice period must be 1 to 52 weeks.'); return }
      if (probationEnd && employmentDate && probationEnd < employmentDate) { setSaving(false); setError('Profile saved. Contract details were not saved: probation ends before the employment date.'); return }
      const { error: cErr } = await supabase.from('employees').update({
        contract_end_date: contractEnd || null, fixed_term_reason: fixedTermReason.trim() || null,
        probation_end_date: probationEnd || null, notice_weeks: noticeWeeks ? Number(noticeWeeks) : null,
      } as never).eq('id', id)
      if (cErr) { setSaving(false); setError(`Profile saved. Contract details were not saved: ${cErr.message}`); return }
    }
    if (`${etiConnected}|${etiDomestic}` !== etiInitial) {
      const { error: etiError } = await supabase.rpc('hr_set_employee_eti' as never, { p_employee_id: id, p_connected: etiConnected, p_domestic: etiDomestic } as never)
      if (etiError) { setSaving(false); setError(`Profile saved. ETI settings were not saved: ${etiError.message}`); return }
    }
    if (`${shRule}|${shAgreement}|${shSunday}|${shHoliday}` !== shInitial) {
      const { error: shError } = await supabase.rpc('hr_set_employee_sunday_holiday' as never, {
        p_employee_id: id,
        p_rule: shRule,
        p_agreement: shRule === 'agreement' ? shAgreement.trim() : null,
        p_sunday: shRule === 'agreement' ? Number(shSunday) : null,
        p_holiday: shRule === 'agreement' ? Number(shHoliday) : null,
      } as never)
      if (shError) { setSaving(false); setError(`Profile saved. Pay rules were not saved: ${shError.message}`); return }
    }
    void refreshCurrentPendingPayslip(supabase, companyId, id)

    const extraSaved = await saveExtraBranches(
      supabase,
      companyId,
      id,
      branchId || null,
      secondBranchOn && secondBranchId && secondBranchId !== branchId ? [secondBranchId] : [],
    )
    if (!extraSaved.ok) {
      setSaving(false)
      setError(`Profile saved. Other branches were not updated: ${extraSaved.message}`)
      return
    }

    // Active flag goes through audited RPC (also syncs company_relationships).
    if (isActive !== initialActive) {
      const activeResult = await setEmployeeActive(supabase, {
        companyId,
        employeeId: id,
        isActive,
      })
      if (!activeResult.ok) {
        setSaving(false)
        setError(`Profile saved. Active status was not changed: ${activeResult.message}`)
        return
      }
    }

    setSaving(false)
    if (embedded) {
      onSaved?.()
      return
    }
    router.push(`/dashboard/employees/${id}`)
  }

  async function handleSendInvite() {
    if (!email.trim()) {
      setInviteMsg('Email is required to send an invite.')
      return
    }
    setInviteMsg(null)
    const supabase = createClient()
    const result = await sendEmployeeInvite(supabase, { employeeId: id, email })
    setInviteMsg(result.ok ? 'Invite sent.' : result.message)
  }

  async function handleDelete() {
    if (!companyId) return
    const confirmed = confirm(
      'Permanently delete this employee? This cannot be undone. Related time punches for this employee will also be removed.'
    )
    if (!confirmed) return
    const typed = window.prompt('Type DELETE to confirm permanent removal:')
    if (typed !== 'DELETE') {
      setError('Delete cancelled — confirmation text did not match.')
      return
    }
    setDeleting(true)
    setError(null)
    const supabase = createClient()
    const result = await deleteEmployee(supabase, { companyId, employeeId: id })
    setDeleting(false)
    if (!result.ok) { setError(result.message); return }
    router.push('/dashboard/employees')
  }

  if (loading) {
    return <div className="flex items-center justify-center h-64 text-[14px] text-text-secondary">Loading…</div>
  }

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

  if (!employee) {
    return (
      <div className="flex flex-col items-center justify-center h-64 gap-2">
        <p className="text-[14px] text-text-secondary">Employee not found</p>
        <Link href="/dashboard/employees" className="text-primary text-[13px] hover:underline">Back to list</Link>
      </div>
    )
  }

  const fullName = `${firstName || employee.name} ${lastName || employee.surname}`

  return (
    <div className={embedded ? 'space-y-4' : 'flex flex-col h-full overflow-hidden'}>
      {/* Sticky header */}
      <div className={embedded ? 'space-y-3' : 'bg-surface border-b border-divider shrink-0 px-4 pt-4 pb-[14px] space-y-3'}>
        <div className="flex items-center justify-between gap-4 min-w-0">
          <div className="flex items-center gap-3 min-w-0">
            {!embedded && (
              <Link href={`/dashboard/employees/${id}`} aria-label="Back" className="btn-back shrink-0">
                <span className="material-icons">arrow_back</span>
              </Link>
            )}
            <div className="min-w-0">
              <p className="text-[19px] font-bold text-text-primary truncate">{embedded ? 'Edit profile' : fullName}</p>
              <p className="text-[12px] text-text-secondary">Editing employee record</p>
            </div>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <span className={cn('text-[13px] font-medium', isActive ? 'text-text-primary' : 'text-text-secondary')}>
              {isActive ? 'Active' : 'Inactive'}
            </span>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button type="button" onClick={handleSave} disabled={saving || deleting} className="btn-primary">
            {saving ? 'Saving…' : 'Save Changes'}
          </button>
          <button type="button" onClick={handleSendInvite} disabled={deleting} className="btn-secondary">
            Send Invite
          </button>
          <span className="text-[12px] text-text-secondary">To end employment or reactivate: Overview › Employment.</span>
          <button type="button" onClick={handleDelete} disabled={deleting || archiving} className="btn-danger">
            {deleting ? '…' : 'Delete'}
          </button>
        </div>

        <ErrorWithUpgrade message={error} />
        {inviteMsg && (
          <p className={cn(
            'text-[13px]',
            inviteMsg === 'Invite sent.' ? 'text-success' : 'text-error'
          )}>
            {inviteMsg}
          </p>
        )}
      </div>

      {/* Scrollable form */}
      <div className={embedded ? 'space-y-4 pb-8' : 'flex-1 overflow-y-auto p-4 space-y-4 pb-8'}>
        <SectionCard title="PERSONAL INFO">
          <FormField label="First name *">
            <input type="text" value={firstName} onChange={e => setFirstName(e.target.value)} placeholder="First name" className={entryClass} />
          </FormField>
          <FormField label="Last name *">
            <input type="text" value={lastName} onChange={e => setLastName(e.target.value)} placeholder="Last name" className={entryClass} />
          </FormField>
          <FormField label="Email">
            <input type="email" value={email} onChange={e => setEmail(e.target.value)} placeholder="employee@email.com" className={entryClass} />
          </FormField>
          <FormField label="Phone">
            <input type="tel" value={phone} onChange={e => setPhone(e.target.value)} placeholder="+27..." className={entryClass} />
          </FormField>
          <FormField label="ID / Passport number">
            <input type="text" value={idNumber} onChange={e => setIdNumber(e.target.value)} placeholder="e.g. 9001015009087" className={entryClass} />
          </FormField>
          <FormField label="Employee number" hint="Shown on payslips and reports. Not used to sign in.">
            <input type="text" value={employeeNumber} onChange={e => setEmployeeNumber(e.target.value)} placeholder="e.g. IV-0001" className={entryClass} />
          </FormField>
        </SectionCard>

        <SectionCard title="EMPLOYMENT">
          <FormField label="Position / Role">
            <input type="text" value={position} onChange={e => setPosition(e.target.value)} placeholder="e.g. Cleaner, Guard, Technician" className={entryClass} />
          </FormField>
          <FormField label="Department">
            <input type="text" value={department} onChange={e => setDepartment(e.target.value)} placeholder="e.g. Operations, Finance" className={entryClass} />
          </FormField>
          <FormSelect
            label="Main branch"
            value={branchId}
            onChange={e => {
              const next = e.target.value
              setBranchId(next)
              if (secondBranchId === next) setSecondBranchId('')
            }}
          >
            <option value="">None</option>
            {branches.map(b => <option key={b.id} value={b.id}>{b.name}</option>)}
          </FormSelect>
          {branches.some(b => b.id !== branchId) && (
            <FormField label="Second branch" hint="Clock-in is allowed at the main branch and this branch.">
              <label className="flex items-center gap-2 text-[13px] text-text-primary mb-2">
                <input
                  type="checkbox"
                  checked={secondBranchOn}
                  onChange={e => {
                    const on = e.target.checked
                    setSecondBranchOn(on)
                    if (on && !secondBranchId) {
                      const first = branches.find(b => b.id !== branchId)
                      if (first) setSecondBranchId(first.id)
                    }
                  }}
                />
                Add a second branch
              </label>
              {secondBranchOn && (
                <select
                  value={secondBranchId}
                  onChange={e => setSecondBranchId(e.target.value)}
                  className={entryClass}
                >
                  <option value="">Choose a branch</option>
                  {branches.filter(b => b.id !== branchId).map(b => (
                    <option key={b.id} value={b.id}>{b.name}</option>
                  ))}
                </select>
              )}
            </FormField>
          )}
          <FormSelect label="Time Template" value={templateId} onChange={e => setTemplateId(e.target.value)}>
            <option value="">None</option>
            {templates.map(t => <option key={t.id} value={t.id}>{t.name}</option>)}
          </FormSelect>
          <FormSelect
            label="Employment type"
            value={employmentType}
            onChange={e => setEmploymentType(e.target.value)}
            hint="Contract kind: permanent, contract, part-time, or student."
          >
            {EMPLOYMENT_TYPES.map(t => <option key={t.value} value={t.value}>{t.label}</option>)}
          </FormSelect>
          <FormSelect
            label="Access level"
            value={accessLevel}
            onChange={e => setAccessLevel(e.target.value)}
            hint={
              accessLevel === 'owner'
                ? 'Owner can only be changed via ownership transfer in Settings.'
                : 'App permissions. Owner is assigned via ownership transfer, not edit.'
            }
            disabled={accessLevel === 'owner'}
          >
            {accessLevel === 'owner' ? (
              <option value="owner">Owner</option>
            ) : (
              CREATE_ACCESS_LEVELS
                .filter(l => callerRole === 'owner' || l.value !== 'hr' || accessLevel === 'hr')
                .map(l => (
                  <option key={l.value} value={l.value}>{l.label}</option>
                ))
            )}
          </FormSelect>
          <FormSelect label="Reports to (manager)" value={managerId} onChange={e => setManagerId(e.target.value)}>
            <option value="">None</option>
            {managers.map(m => <option key={m.id} value={m.id}>{m.name} {m.surname}</option>)}
          </FormSelect>
          <FormDateInput label="Employment date" value={employmentDate} onChange={e => setEmploymentDate(e.target.value)} />
          {contractInitial !== null && (
            <>
              {(isFixedTerm({ employment_type: employmentType }) || contractEnd) && (
                <>
                  <FormDateInput label="Contract end date (fixed term)" value={contractEnd} onChange={e => setContractEnd(e.target.value)} />
                  <FormField label="Reason for the fixed term (e.g. project, seasonal, replacing someone on leave)">
                    <input value={fixedTermReason} maxLength={300} onChange={e => setFixedTermReason(e.target.value)} className={entryClass} />
                  </FormField>
                </>
              )}
              <FormDateInput label="Probation ends" value={probationEnd} onChange={e => setProbationEnd(e.target.value)} />
              <FormField label={`Notice period (weeks) · BCEA minimum now: ${bceaNoticeWeeks(employmentDate || null, todayLocalIso(), etiDomestic)}`}>
                <input type="number" min={1} max={52} step={1} value={noticeWeeks} placeholder="BCEA minimum" onChange={e => setNoticeWeeks(e.target.value.replace(/\D/g, ''))} className={entryClass} />
              </FormField>
            </>
          )}
        </SectionCard>

        <SectionCard title="RATES & HOURS">
          <FormField label="Monthly salary (R)">
            <input type="number" value={monthlySalary} onChange={e => setMonthlySalary(e.target.value)} placeholder="0.00" step="0.01" min="0" className={entryClass} />
          </FormField>
          {companyId && (
            <SalaryFromTakeHome companyId={companyId} employeeId={id}
              form={{ idNumber, pension, medicalAid, medicalDependants, union, uifExempt: exemptUif }}
              onUse={setMonthlySalary} />
          )}
          <div className="flex items-center justify-between py-1">
            <p className="text-[14px] font-medium text-text-primary">Pay by hour/day instead</p>
            <Toggle checked={payByHour} onChange={setPayByHour} label="Pay by hour/day instead" />
          </div>
          {payByHour && (
            <>
              <FormSelect label="Pay basis" value={payBasis} onChange={e => setPayBasis(e.target.value)}>
                <option value="hourly">Hourly</option>
                <option value="daily">Daily</option>
              </FormSelect>
              {payBasis === 'daily' ? (
                <FormField label="Day rate (R)">
                  <input type="number" value={dailyRateInput} onChange={e => setDailyRateInput(e.target.value)} placeholder="0.00" step="0.01" min="0" className={entryClass} />
                </FormField>
              ) : (
                <FormField label="Hourly rate (R)">
                  <input type="number" value={hourlyRateInput} onChange={e => setHourlyRateInput(e.target.value)} placeholder="0.00" step="0.01" min="0" className={entryClass} />
                </FormField>
              )}
            </>
          )}
          <FormField label="PAYE rate %">
            <input type="number" value={payeRate} onChange={e => setPayeRate(e.target.value)} placeholder="Company default" step="0.01" min="0" max="100" className={entryClass} />
          </FormField>
          <div className="flex items-center justify-between py-1">
            <div>
              <p className="text-[14px] font-medium text-text-primary">Pay full monthly salary</p>
              <p className="text-[12px] text-text-secondary">No clock-in required — payroll always pays the full salary.</p>
            </div>
            <Toggle checked={payFullMonthlySalary} onChange={setPayFullMonthlySalary} label="Pay full monthly salary" />
          </div>
          <div className="flex items-center justify-between py-1">
            <p className="text-[14px] font-medium text-text-primary">Exempt from UIF</p>
            <Toggle checked={exemptUif} onChange={setExemptUif} label="Exempt from UIF" />
          </div>
          <p className="text-[11px] font-semibold text-text-secondary tracking-wider uppercase pt-1">ETI (Employment Tax Incentive)</p>
          <p className="text-[12px] text-text-secondary -mt-1">
            Worked out from the ID number, date of birth, start date, pay and hours.{etiStatus ? ` Last payslip: ${etiStatus}.` : ''}
          </p>
          <div className="flex items-center justify-between py-1">
            <p className="text-[14px] font-medium text-text-primary">Connected person to the owner (no ETI)</p>
            <Toggle checked={etiConnected} onChange={setEtiConnected} label="Connected person to the owner" />
          </div>
          <div className="flex items-center justify-between py-1">
            <p className="text-[14px] font-medium text-text-primary">Domestic worker (no ETI)</p>
            <Toggle checked={etiDomestic} onChange={setEtiDomestic} label="Domestic worker" />
          </div>
          <p className="text-[11px] font-semibold text-text-secondary tracking-wider uppercase pt-1">Pay rules · Sunday and public holiday work</p>
          <p className="text-[12px] text-text-secondary -mt-1">
            Only change this when the law gives a different rule for this person. Whether they normally work Sundays comes from their schedule.
          </p>
          <FormField label="Rule">
            <select value={shRule} onChange={e => setShRule(e.target.value as 'company' | 'senior_manager' | 'agreement')} className={entryClass}>
              <option value="company">Company setting (the law by default)</option>
              <option value="senior_manager">Senior manager (BCEA s6 – no Sunday / public holiday rules)</option>
              <option value="agreement">Bargaining council / sectoral agreement</option>
            </select>
          </FormField>
          {shRule === 'agreement' && (
            <div className="grid grid-cols-2 gap-3">
              <div className="col-span-2">
                <FormField label="Agreement name">
                  <input type="text" value={shAgreement} onChange={e => setShAgreement(e.target.value)} placeholder="e.g. MEIBC Main Agreement" className={entryClass} />
                </FormField>
              </div>
              <FormField label="Sunday rate (×)" hint="Hours × hourly rate × this rate">
                <input type="number" value={shSunday} onChange={e => setShSunday(e.target.value)} placeholder="2" step="0.25" min="0" max="5" className={entryClass} />
              </FormField>
              <FormField label="Public holiday rate (×)" hint="Hours × hourly rate × this rate">
                <input type="number" value={shHoliday} onChange={e => setShHoliday(e.target.value)} placeholder="2" step="0.25" min="0" max="5" className={entryClass} />
              </FormField>
            </div>
          )}
          {companyId && <EmployeeAllowances companyId={companyId} employeeId={id} />}
          <p className="text-[11px] font-semibold text-text-secondary tracking-wider uppercase pt-1">Monthly deductions (R)</p>
          <div className="grid grid-cols-2 gap-3">
            <FormField label="Medical aid">
              <input type="number" value={medicalAid} onChange={e => setMedicalAid(e.target.value)} placeholder="0.00" step="0.01" min="0" className={entryClass} />
            </FormField>
            <FormField label="Medical aid dependants" hint="People on the medical aid besides the employee. Used for the PAYE medical credit.">
              <input type="number" value={medicalDependants} onChange={e => setMedicalDependants(e.target.value)} placeholder="0" step="1" min="0" max="20" className={entryClass} />
            </FormField>
            <FormField label="Pension">
              <input type="number" value={pension} onChange={e => setPension(e.target.value)} placeholder="0.00" step="0.01" min="0" className={entryClass} />
            </FormField>
            <FormField label="Union">
              <input type="number" value={union} onChange={e => setUnion(e.target.value)} placeholder="0.00" step="0.01" min="0" className={entryClass} />
            </FormField>
          </div>
          <p className="text-[11px] font-semibold text-text-secondary tracking-wider uppercase pt-1">Work schedule</p>
          <div className="grid grid-cols-2 gap-3">
            <FormField label="Work days per week">
              <input type="number" value={workDays} onChange={e => setWorkDays(e.target.value)} placeholder="5" step="0.5" min="1" max="7" className={entryClass} />
            </FormField>
            <FormField label="Daily hours">
              <input type="number" value={dailyHours} onChange={e => setDailyHours(e.target.value)} placeholder="8" step="0.25" min="1" max="24" className={entryClass} />
            </FormField>
          </div>
          {(salaryNum > 0 || payByHour) && (
            <div className="border-t border-divider pt-3">
              <p className="text-[11px] text-text-secondary mb-2">
                {payByHour && (payRateInput.hourlyRate > 0 || payRateInput.dailyRate > 0) ? 'Calculated from the rate above' : 'Auto-calculated from monthly salary'}
              </p>
              <div className="grid grid-cols-2 gap-3">
                <FormField label="Daily rate (R)">
                  <input readOnly value={payRates.dailyRate.toFixed(2)} className={`${entryClass} bg-surface-elevated text-primary cursor-default`} />
                </FormField>
                <FormField label="Hourly rate (R)">
                  <input readOnly value={payRates.hourlyRate.toFixed(2)} className={`${entryClass} bg-surface-elevated text-primary cursor-default`} />
                </FormField>
              </div>
            </div>
          )}
        </SectionCard>

        <SectionCard title="BANKING DETAILS">
          <FormField label="Bank name">
            <input type="text" value={bankName} onChange={e => setBankName(e.target.value)} placeholder="e.g. Nedbank" className={entryClass} />
          </FormField>
          <FormField label="Account number">
            <input type="text" value={accountNumber} onChange={e => setAccountNumber(e.target.value)} placeholder="12-digit account number" className={entryClass} />
          </FormField>
          <FormField label="Branch code">
            <input type="text" value={bankBranchCode} onChange={e => setBankBranchCode(e.target.value)} placeholder="6-digit branch code" className={entryClass} />
          </FormField>
          <FormSelect label="Account type" value={accountType} onChange={e => setAccountType(e.target.value)}>
            <option value="">Not set</option>
            {ACCOUNT_TYPES.map(t => <option key={t} value={t}>{t}</option>)}
          </FormSelect>
        </SectionCard>
      </div>

      <StepUpDialog
        open={stepUpOpen}
        busy={stepUpBusy}
        error={stepUpError}
        onCancel={() => finishStepUpPrompt(null)}
        onVerify={password => {
          setStepUpBusy(true)
          finishStepUpPrompt(password)
        }}
      />
    </div>
  )
}
