'use client'

import { ErrorWithUpgrade } from '@/components/billing/ErrorWithUpgrade'
import { useEffect, useState } from 'react'
import { useRouter } from 'next/navigation'
import Link from 'next/link'
import { createClient } from '@/lib/supabase/client'
import { SalaryFromTakeHome } from '@/components/payroll/SalaryFromTakeHome'
import { resolveCurrentMember } from '@/lib/supabase/resolve-company'
import { SectionCard, FormField, entryClass } from '@/components/SectionCard'
import { FormSelect } from '@/components/FormSelect'
import { FormDateInput } from '@/components/FormDateInput'
import { Toggle } from '@/components/Toggle'
import { missingRateMessage, resolvePayRates } from '@/lib/pay-rates'
import {
  CREATE_ACCESS_LEVELS,
  EMPLOYMENT_TYPES,
} from '@/lib/employee-taxonomy'
import { createEmployee, listBranches, listManagerOptions, listShiftTemplates } from '@/lib/employees'
import { sendEmployeeInvite } from '@/lib/employee-invite'
import { getEmployeeNumberSettings, nextEmployeeNumberPreview, type EmployeeNumberSettings } from '@/lib/employee-numbers'
import type { Branch, ShiftTemplate, Employee } from '@/types/database'

const ACCOUNT_TYPES = ['Cheque', 'Savings', 'Transmission']

export default function CreateEmployeePage() {
  const router = useRouter()

  // Context
  const [companyId, setCompanyId] = useState<string | null>(null)
  const [callerRole, setCallerRole] = useState<string | null>(null)
  const [branches, setBranches] = useState<Branch[]>([])
  const [templates, setTemplates] = useState<ShiftTemplate[]>([])
  const [managers, setManagers] = useState<Pick<Employee, 'id' | 'name' | 'surname'>[]>([])

  // Personal
  const [firstName, setFirstName] = useState('')
  const [lastName, setLastName] = useState('')
  const [email, setEmail] = useState('')
  const [phone, setPhone] = useState('')
  const [idNumber, setIdNumber] = useState('')
  const [employeeNumber, setEmployeeNumber] = useState('')
  const [numberSettings, setNumberSettings] = useState<EmployeeNumberSettings | null>(null)

  // Employment
  const [position, setPosition] = useState('')
  const [department, setDepartment] = useState('')
  const [branchId, setBranchId] = useState('')
  const [templateId, setTemplateId] = useState('')
  const [employmentType, setEmploymentType] = useState('permanent')
  const [accessLevel, setAccessLevel] = useState('employee')
  const [managerId, setManagerId] = useState('')
  const [employmentDate, setEmploymentDate] = useState('')

  // Rates
  const [monthlySalary, setMonthlySalary] = useState('')
  const [payByHour, setPayByHour] = useState(false)
  const [payBasis, setPayBasis] = useState('hourly')
  const [hourlyRateInput, setHourlyRateInput] = useState('')
  const [dailyRateInput, setDailyRateInput] = useState('')
  const [payeRate, setPayeRate] = useState('')
  const [exemptUif, setExemptUif] = useState(false)
  const [medicalAid, setMedicalAid] = useState('')
  const [medicalDependants, setMedicalDependants] = useState('')
  const [pension, setPension] = useState('')
  const [union, setUnion] = useState('')
  const [workDays, setWorkDays] = useState('5')
  const [dailyHours, setDailyHours] = useState('8')

  // Banking
  const [bankName, setBankName] = useState('')
  const [accountNumber, setAccountNumber] = useState('')
  const [bankBranchCode, setBankBranchCode] = useState('')
  const [accountType, setAccountType] = useState('')

  // Invite
  const [sendInvite, setSendInvite] = useState(false)

  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)

  useEffect(() => { loadContext() }, [])

  async function loadContext() {
    const supabase = createClient()
    const member = await resolveCurrentMember(supabase)
    if (!member) { setError('not_linked'); return }
    setCompanyId(member.companyId)

    const [br, tmpl, mgr, roleRes, numRes] = await Promise.all([
      listBranches(supabase, member.companyId),
      listShiftTemplates(supabase, member.companyId),
      listManagerOptions(supabase, member.companyId),
      supabase.rpc('get_my_role', { p_company_id: member.companyId }),
      getEmployeeNumberSettings(supabase, member.companyId),
    ])

    if (numRes.ok) setNumberSettings(numRes.data)

    setCallerRole(typeof roleRes.data === 'string' ? roleRes.data : null)
    if (br.ok) setBranches(br.data)
    if (tmpl.ok) setTemplates(tmpl.data)
    if (mgr.ok) setManagers(mgr.data)
    if (!br.ok || !tmpl.ok || !mgr.ok) {
      setError([br, tmpl, mgr].find(r => !r.ok && 'message' in r)?.message ?? 'Failed to load form options.')
    }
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

  const selectedTemplate = templates.find(t => t.id === templateId)

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault()
    if (!companyId || !firstName.trim() || !lastName.trim()) {
      setError('First name and last name are required.')
      return
    }
    if (sendInvite && !email.trim()) {
      setError('Email is required when Send email invite is enabled.')
      return
    }
    const rateProblem = missingRateMessage(payRateInput)
    if (rateProblem) {
      setError(rateProblem)
      return
    }
    setSaving(true)
    setError(null)

    const supabase = createClient()
    const created = await createEmployee(supabase, {
      companyId,
      name: firstName,
      surname: lastName,
      email,
      phone,
      idNumber,
      employeeNumber,
      position,
      department,
      branchId,
      branchName: branches.find(b => b.id === branchId)?.name ?? null,
      shiftTemplateId: templateId,
      employmentType,
      workerType: 'employee',
      accessLevel,
      managerId,
      employmentDate,
      monthlySalary: salaryNum,
      payByHour,
      payBasis,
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
    })

    if (!created.ok) {
      setError(created.message)
      setSaving(false)
      return
    }

    if (sendInvite) {
      const invite = await sendEmployeeInvite(supabase, {
        employeeId: created.data.id,
        email: email.trim(),
      })
      if (!invite.ok) {
        setSaving(false)
        setError(`Employee created, but invite failed: ${invite.message}`)
        router.push(`/dashboard/employees/${created.data.id}`)
        return
      }
    }

    setSaving(false)
    router.push(`/dashboard/employees/${created.data.id}`)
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

  return (
    <form onSubmit={handleSubmit} className="p-4 space-y-4 max-w-2xl mx-auto pb-8">
      {/* Back nav */}
      <div className="flex items-center gap-2 mb-1">
        <Link href="/dashboard/employees" aria-label="Back to employees" className="btn-back">
          <span className="material-icons">arrow_back</span>
        </Link>
        <h1 className="text-[16px] font-semibold text-text-primary">New Employee</h1>
      </div>

      {/* PERSONAL INFO */}
      <SectionCard title="PERSONAL INFO">
        <FormField label="First name *">
          <input type="text" value={firstName} onChange={e => setFirstName(e.target.value)}
            placeholder="First name" required className={entryClass} />
        </FormField>
        <FormField label="Last name *">
          <input type="text" value={lastName} onChange={e => setLastName(e.target.value)}
            placeholder="Last name" required className={entryClass} />
        </FormField>
        <FormField label="Email">
          <input type="email" value={email} onChange={e => setEmail(e.target.value)}
            placeholder="employee@email.com" className={entryClass} />
        </FormField>
        <FormField label="Phone">
          <input type="tel" value={phone} onChange={e => setPhone(e.target.value)}
            placeholder="+27..." className={entryClass} />
        </FormField>
        <FormField label="ID / Passport number" hint="The employee uses this + company code to sign in.">
          <input type="text" value={idNumber} onChange={e => setIdNumber(e.target.value)}
            placeholder="e.g. 9001015009087" className={entryClass} />
        </FormField>
        <FormField
          label="Employee number"
          hint={nextEmployeeNumberPreview(numberSettings)
            ? `Leave blank to use the next number (${nextEmployeeNumberPreview(numberSettings)}).`
            : 'Optional. Set a number prefix in Settings to number staff automatically.'}
        >
          <input type="text" value={employeeNumber} onChange={e => setEmployeeNumber(e.target.value)}
            placeholder={nextEmployeeNumberPreview(numberSettings) ?? 'e.g. EMP-0001'} className={entryClass} />
        </FormField>
      </SectionCard>

      {/* EMPLOYMENT */}
      <SectionCard title="EMPLOYMENT">
        <FormField label="Position / Role">
          <input type="text" value={position} onChange={e => setPosition(e.target.value)}
            placeholder="e.g. Cleaner, Guard, Technician" className={entryClass} />
        </FormField>

        <FormField label="Department">
          <input type="text" value={department} onChange={e => setDepartment(e.target.value)}
            placeholder="e.g. Operations, Finance" className={entryClass} />
        </FormField>

        <FormSelect label="Branch" value={branchId} onChange={e => setBranchId(e.target.value)}>
          <option value="">Select branch (optional)</option>
          {branches.map(b => <option key={b.id} value={b.id}>{b.name}</option>)}
        </FormSelect>

        <div>
          <FormSelect label="Time Template" value={templateId} onChange={e => setTemplateId(e.target.value)}>
            <option value="">Select shift template (optional)</option>
            {templates.map(t => <option key={t.id} value={t.id}>{t.name}</option>)}
          </FormSelect>
          {selectedTemplate?.start_time && selectedTemplate?.end_time && (
            <div className="mt-2 bg-surface rounded-sm px-[10px] py-[6px] border border-primary/20">
              <p className="text-[13px] text-primary">
                {selectedTemplate.start_time} – {selectedTemplate.end_time}
              </p>
            </div>
          )}
        </div>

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
          hint="App permissions (who can manage HR, teams, etc.). Owner is assigned via ownership transfer, not create."
        >
          {CREATE_ACCESS_LEVELS
            .filter(l => callerRole === 'owner' || l.value !== 'hr')
            .map(l => (
            <option key={l.value} value={l.value}>{l.label}</option>
          ))}
        </FormSelect>

        <FormSelect
          label="Reports to (manager)"
          value={managerId}
          onChange={e => setManagerId(e.target.value)}
          hint="Links this person to a manager for attendance, teams, and project visibility."
        >
          <option value="">None</option>
          {managers.map(m => (
            <option key={m.id} value={m.id}>{m.name} {m.surname}</option>
          ))}
        </FormSelect>

        <FormDateInput label="Employment date" value={employmentDate}
          onChange={e => setEmploymentDate(e.target.value)} />
      </SectionCard>

      {/* RATES & HOURS */}
      <SectionCard title="RATES & HOURS">
        <FormField label="Monthly salary (R)">
          <input type="number" value={monthlySalary} onChange={e => setMonthlySalary(e.target.value)}
            placeholder="0.00" step="0.01" min="0" className={entryClass} />
        </FormField>
        {companyId && (
          <SalaryFromTakeHome companyId={companyId}
            form={{ idNumber, pension, medicalAid, medicalDependants, union, uifExempt: exemptUif }}
            onUse={setMonthlySalary} />
        )}

        <div className="flex items-center justify-between py-1">
          <div>
            <p className="text-[14px] font-medium text-text-primary">Pay by hour/day instead</p>
          </div>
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
                <input type="number" value={dailyRateInput} onChange={e => setDailyRateInput(e.target.value)}
                  placeholder="0.00" step="0.01" min="0" className={entryClass} />
              </FormField>
            ) : (
              <FormField label="Hourly rate (R)">
                <input type="number" value={hourlyRateInput} onChange={e => setHourlyRateInput(e.target.value)}
                  placeholder="0.00" step="0.01" min="0" className={entryClass} />
              </FormField>
            )}
          </>
        )}

        <FormField label="PAYE rate %">
          <input type="number" value={payeRate} onChange={e => setPayeRate(e.target.value)}
            placeholder="Company default" step="0.01" min="0" max="100" className={entryClass} />
        </FormField>

        <div className="flex items-center justify-between py-1">
          <p className="text-[14px] font-medium text-text-primary">Exempt from UIF</p>
          <Toggle checked={exemptUif} onChange={setExemptUif} label="Exempt from UIF" />
        </div>

        <p className="text-[11px] font-semibold text-text-secondary tracking-wider uppercase pt-1">
          Monthly deductions (R)
        </p>
        <div className="grid grid-cols-2 gap-3">
          <FormField label="Medical aid">
            <input type="number" value={medicalAid} onChange={e => setMedicalAid(e.target.value)}
              placeholder="0.00" step="0.01" min="0" className={entryClass} />
          </FormField>
          <FormField label="Medical aid dependants" hint="People on the medical aid besides the employee. Used for the PAYE medical credit.">
            <input type="number" value={medicalDependants} onChange={e => setMedicalDependants(e.target.value)} placeholder="0" step="1" min="0" max="20" className={entryClass} />
          </FormField>
          <FormField label="Pension">
            <input type="number" value={pension} onChange={e => setPension(e.target.value)}
              placeholder="0.00" step="0.01" min="0" className={entryClass} />
          </FormField>
          <FormField label="Union">
            <input type="number" value={union} onChange={e => setUnion(e.target.value)}
              placeholder="0.00" step="0.01" min="0" className={entryClass} />
          </FormField>
        </div>

        <p className="text-[11px] font-semibold text-text-secondary tracking-wider uppercase pt-1">
          Work schedule
        </p>
        <div className="grid grid-cols-2 gap-3">
          <FormField label="Work days per week">
            <input type="number" value={workDays} onChange={e => setWorkDays(e.target.value)}
              placeholder="5" step="0.5" min="1" max="7" className={entryClass} />
          </FormField>
          <FormField label="Daily hours">
            <input type="number" value={dailyHours} onChange={e => setDailyHours(e.target.value)}
              placeholder="8" step="0.25" min="1" max="24" className={entryClass} />
          </FormField>
        </div>

        {(salaryNum > 0 || (payByHour && (payRateInput.hourlyRate > 0 || payRateInput.dailyRate > 0))) && (
          <>
            <div className="border-t border-divider pt-3">
              <p className="text-[11px] text-text-secondary mb-2">
                {payByHour && (payRateInput.hourlyRate > 0 || payRateInput.dailyRate > 0) ? 'Calculated from the rate above' : 'Auto-calculated from monthly salary'}
              </p>
              <div className="grid grid-cols-2 gap-3">
                <FormField label="Daily rate (R)">
                  <input readOnly value={payRates.dailyRate.toFixed(2)}
                    className={`${entryClass} bg-surface-elevated text-primary cursor-default`} />
                </FormField>
                <FormField label="Hourly rate (R)">
                  <input readOnly value={payRates.hourlyRate.toFixed(2)}
                    className={`${entryClass} bg-surface-elevated text-primary cursor-default`} />
                </FormField>
              </div>
            </div>
          </>
        )}
      </SectionCard>

      {/* BANKING */}
      <SectionCard title="BANKING DETAILS">
        <FormField label="Bank name">
          <input type="text" value={bankName} onChange={e => setBankName(e.target.value)}
            placeholder="e.g. Nedbank" className={entryClass} />
        </FormField>
        <FormField label="Account number">
          <input type="text" value={accountNumber} onChange={e => setAccountNumber(e.target.value)}
            placeholder="12-digit account number" className={entryClass} />
        </FormField>
        <FormField label="Branch code">
          <input type="text" value={bankBranchCode} onChange={e => setBankBranchCode(e.target.value)}
            placeholder="6-digit branch code" className={entryClass} />
        </FormField>
        <FormSelect label="Account type" value={accountType} onChange={e => setAccountType(e.target.value)}>
          <option value="">Not set</option>
          {ACCOUNT_TYPES.map(t => <option key={t} value={t}>{t}</option>)}
        </FormSelect>
      </SectionCard>

      {/* INVITE */}
      <SectionCard>
        <div className="flex items-center justify-between">
          <div>
            <p className="text-[15px] font-medium text-text-primary">Send email invite</p>
            <p className="text-[11px] text-text-secondary">Requires email — sends a login link</p>
          </div>
          <Toggle checked={sendInvite} onChange={setSendInvite} label="Send email invite" />
        </div>
      </SectionCard>

      {error && error !== 'not_linked' && <ErrorWithUpgrade message={error} className="px-1" />}

      <button
        type="submit"
        disabled={saving || !firstName.trim() || !lastName.trim()}
        className="w-full h-[52px] bg-primary text-white rounded-md font-semibold text-[15px] hover:bg-primary-dark disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
      >
        {saving ? 'Creating…' : 'Create Employee'}
      </button>
    </form>
  )
}
