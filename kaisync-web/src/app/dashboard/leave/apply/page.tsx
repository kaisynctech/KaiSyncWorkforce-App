'use client'

import { EMPTY_PARENTAL, isParentalLeave, ParentalLeaveFields, parentalReason, type ParentalDetails } from '@/components/leave/ParentalLeaveFields'
import { balanceKey, loadLeaveBalances, type LeaveBalance } from '@/lib/leave-balances'
import { Suspense, useEffect, useState } from 'react'
import { useRouter, useSearchParams } from 'next/navigation'
import Link from 'next/link'
import { createClient } from '@/lib/supabase/client'
import { resolveCurrentMember } from '@/lib/supabase/resolve-company'
import { EmployeePicker, personLabel, type PickedEmployee } from '@/components/EmployeePicker'
import { SectionCard, FormField, entryClass } from '@/components/SectionCard'
import { FormSelect } from '@/components/FormSelect'
import { FormDateInput } from '@/components/FormDateInput'
import { calcLeaveTotalDays, isCalendarDayLeave, loadPublicHolidays, LEAVE_TYPES } from '@/lib/leave-policy'
import {
  getCompanyAnnualDays,
  loadLeaveSettings,
  resolveLeaveTypeOptions,
  type LeaveSettingsMap,
} from '@/lib/leave-settings'

function ApplyLeaveContent() {
  const router = useRouter()
  const searchParams = useSearchParams()
  const queryEmployeeId = searchParams.get('employeeId')

  const [selectedEmployeeId, setSelectedEmployeeId] = useState(queryEmployeeId ?? '')
  const [workDays, setWorkDays] = useState(5)
  const [publicHolidays, setPublicHolidays] = useState<Set<string> | null>(null)
  useEffect(() => {
    let alive = true
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    void loadPublicHolidays(createClient() as any).then(h => { if (alive) setPublicHolidays(h) })
    return () => { alive = false }
  }, [])
  const [picked, setPicked] = useState<PickedEmployee[]>([])
  const [employeeName, setEmployeeName] = useState('')
  const [companyId, setCompanyId] = useState<string | null>(null)
  const [leaveSettings, setLeaveSettings] = useState<LeaveSettingsMap>({})
  const [usedByType, setUsedByType] = useState<Record<string, number>>({})
  const [backHref, setBackHref] = useState('/dashboard/leave')
  const [leaveType, setLeaveType] = useState('Annual Leave')
  const [startDate, setStartDate] = useState('')
  const [endDate, setEndDate] = useState('')
  const [reason, setReason] = useState('')
  const [parental, setParental] = useState<ParentalDetails>(EMPTY_PARENTAL)
  const [error, setError] = useState<string | null>(null)
  const [isBusy, setIsBusy] = useState(false)
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    void bootstrap()
  }, [])

  useEffect(() => {
    if (!selectedEmployeeId || !companyId) return
    setBackHref(
      queryEmployeeId
        ? `/dashboard/employees/${selectedEmployeeId}`
        : '/dashboard/leave'
    )
    void loadEmployee(selectedEmployeeId)
  }, [selectedEmployeeId, companyId, queryEmployeeId])

  async function bootstrap() {
    setLoading(true)
    const supabase = createClient()
    const member = await resolveCurrentMember(supabase)
    if (!member) {
      setError('Your account is not linked to an active employee record.')
      setLoading(false)
      return
    }
    setCompanyId(member.companyId)

    // The employee picker searches on the server, so nobody's whole staff list is downloaded here.

    if (queryEmployeeId) {
      setSelectedEmployeeId(queryEmployeeId)
    }
    setLoading(false)
  }

  const [hrBalances, setHrBalances] = useState<Map<string, LeaveBalance> | null>(null)

  async function loadEmployee(empId: string) {
    if (!companyId) return
    const supabase = createClient()
    const { data: emp, error: empErr } = await supabase
      .from('employees')
      .select('name, surname, company_id, work_days_weekly')
      .eq('id', empId)
      .eq('company_id', companyId)
      .single()

    if (empErr || !emp) {
      setError(empErr?.message ?? 'Employee not found.')
      setEmployeeName('')
      return
    }
    setEmployeeName(`${emp.name} ${emp.surname}`)
    setWorkDays(Number((emp as { work_days_weekly?: number | null }).work_days_weekly) || 5)
    void loadLeaveBalances(supabase, companyId, empId).then(b => { if (!b.error) setHrBalances(b.balances) })
    setError(null)

    const yearStart = `${new Date().getFullYear()}-01-01`
    const [settingsRes, usedRes] = await Promise.all([
      loadLeaveSettings(supabase, companyId),
      supabase
        .from('leave_requests')
        .select('leave_type, total_days')
        .eq('employee_id', empId)
        .eq('status', 'approved')
        .gte('start_date', yearStart),
    ])
    if (settingsRes.ok) setLeaveSettings(settingsRes.data)
    if (usedRes.error) {
      setError(usedRes.error.message)
    }
    const used: Record<string, number> = {}
    for (const row of (usedRes.data ?? []) as { leave_type: string; total_days: number }[]) {
      used[row.leave_type] = (used[row.leave_type] ?? 0) + (row.total_days ?? 0)
    }
    setUsedByType(used)
  }

  async function submit() {
    if (!selectedEmployeeId || !companyId || !startDate || !endDate || !reason.trim()) {
      setError('Please fill in all required fields.')
      return
    }
    if (new Date(endDate) < new Date(startDate)) {
      setError('End date must be on or after start date.')
      return
    }
    if (isParentalLeave(leaveType) && !parental.childDate) {
      setError('Give the date the child was born or adopted (or is expected).')
      return
    }
    const totalDays = calcLeaveTotalDays(startDate, endDate, workDays, publicHolidays, leaveType)
    if (totalDays === 0) {
      setError("These dates are not this employee's work days or are public holidays. Choose working days.")
      return
    }
    setIsBusy(true)
    setError(null)
    const supabase = createClient()

    const { error: insertErr } = await supabase.from('leave_requests').insert({
      company_id: companyId,
      employee_id: selectedEmployeeId,
      leave_type: leaveType,
      start_date: startDate,
      end_date: endDate,
      half_day_start: false,
      half_day_end: false,
      total_days: totalDays,
      status: 'pending',
      reason: isParentalLeave(leaveType) ? parentalReason(parental, reason) : reason.trim(),
    })

    if (insertErr) {
      setError(insertErr.message)
      setIsBusy(false)
      return
    }
    router.push(
      queryEmployeeId
        ? `/dashboard/employees/${selectedEmployeeId}`
        : '/dashboard/leave'
    )
  }

  const totalDays = startDate && endDate ? calcLeaveTotalDays(startDate, endDate, workDays, publicHolidays, leaveType) : 0
  const typeOptions = resolveLeaveTypeOptions(leaveSettings)
  const annual = getCompanyAnnualDays(leaveType, leaveSettings)
  const hrBal = selectedEmployeeId ? hrBalances?.get(balanceKey(selectedEmployeeId, leaveType)) : undefined
  const used = hrBal ? hrBal.used : (usedByType[leaveType] ?? 0)
  const remaining = hrBal ? hrBal.remaining : Math.max(0, annual - used)

  if (loading) {
    return <div className="p-4 text-text-secondary text-[13px]">Loading…</div>
  }

  return (
    <div className="p-4 space-y-4 max-w-lg mx-auto pb-8 overflow-y-auto">
      <div className="flex items-center gap-2 mb-1">
        <Link href={backHref} className="text-text-secondary hover:text-text-primary transition-colors">
          <span className="material-icons text-[20px]">arrow_back</span>
        </Link>
        <h1 className="text-[19px] font-bold text-text-primary">Apply Leave</h1>
      </div>

      <SectionCard title="LEAVE APPLICATION">
        {queryEmployeeId ? (
          <FormField label="Employee">
            <input
              readOnly
              value={employeeName}
              className={`${entryClass} text-text-secondary cursor-default`}
            />
          </FormField>
        ) : (
          companyId && (
            <div className="space-y-1">
              <EmployeePicker
                companyId={companyId}
                label="Employee *"
                value={picked}
                onChange={next => { setPicked(next); setSelectedEmployeeId(next[0]?.id ?? '') }}
              />
              {picked[0] && <p className="text-[12px] text-text-primary">Applying for {personLabel(picked[0])}</p>}
            </div>
          )
        )}

        <FormSelect
          label="Leave type"
          value={leaveType}
          onChange={e => setLeaveType(e.target.value)}
        >
          {(typeOptions.length ? typeOptions : LEAVE_TYPES.map(t => ({ key: t.key, label: t.label }))).map(t => (
            <option key={t.key} value={t.key}>{t.label}</option>
          ))}
        </FormSelect>
        {isParentalLeave(leaveType) && <ParentalLeaveFields value={parental} onChange={setParental} />}

        <div className="bg-surface-elevated rounded-lg px-3 py-2 text-[13px] flex flex-wrap gap-x-4 gap-y-1">
          <span>
            <span className="text-text-secondary">Annual: </span>
            <span className="font-semibold text-text-primary">{hrBal ? hrBal.annual : annual}</span>
          </span>
          <span>
            <span className="text-text-secondary">Used YTD: </span>
            <span className="font-semibold text-text-primary">{used}</span>
          </span>
          <span>
            <span className="text-text-secondary">Remaining: </span>
            <span className={`font-semibold ${remaining <= 0 ? 'text-error' : 'text-success'}`}>
              {remaining}
            </span>
          </span>
        </div>

        <div className="grid grid-cols-[1fr_auto_1fr] gap-x-2 items-end">
          <FormDateInput
            label="Start date"
            value={startDate}
            onChange={e => setStartDate(e.target.value)}
          />
          <span className="text-text-secondary mb-3 text-[18px] self-end pb-3">–</span>
          <FormDateInput
            label="End date"
            value={endDate}
            onChange={e => setEndDate(e.target.value)}
          />
        </div>

        <div className="bg-surface-elevated rounded-lg px-3 py-2 text-[13px]">
          <span className="text-text-secondary">{isCalendarDayLeave(leaveType) ? 'Calendar days: ' : `Working days (${workDays}-day week; public holidays not counted): `}</span>
          <span className="text-primary font-semibold">{totalDays}</span>
          {totalDays > remaining && remaining >= 0 && (
            <span className="block text-[12px] text-amber-700 mt-1">This is more than the {remaining} day(s) left. You can still save it as HR.</span>
          )}
        </div>

        <FormField label="Reason *">
          <textarea
            rows={3}
            placeholder="Enter reason for leave…"
            value={reason}
            onChange={e => setReason(e.target.value)}
            className={`${entryClass} resize-none h-auto min-h-[80px] py-3`}
          />
        </FormField>
      </SectionCard>

      {error && <p className="text-error text-[13px] px-1">{error}</p>}

      <button
        onClick={() => void submit()}
        disabled={isBusy || !selectedEmployeeId || !startDate || !endDate || !reason.trim()}
        className="w-full h-11 bg-primary text-white rounded-md font-semibold text-[15px] hover:bg-primary-dark disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
      >
        {isBusy ? 'Submitting…' : 'Submit Leave Application'}
      </button>
    </div>
  )
}

export default function ApplyLeavePage() {
  return (
    <Suspense fallback={<div className="p-4 text-text-secondary text-[13px]">Loading…</div>}>
      <ApplyLeaveContent />
    </Suspense>
  )
}
