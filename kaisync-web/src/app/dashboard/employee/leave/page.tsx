'use client'

import { EMPTY_PARENTAL, isParentalLeave, ParentalLeaveFields, parentalReason, type ParentalDetails } from '@/components/leave/ParentalLeaveFields'
import { useEffect, useRef, useState } from 'react'
import { useSearchParams } from 'next/navigation'
import { createClient } from '@/lib/supabase/client'
import { signWorkforceMedia } from '@/lib/media-read'
import { resolveCurrentMember } from '@/lib/supabase/resolve-company'
import { useEmployeeModuleGate } from '@/lib/employee-module-gate'
import {
  LEAVE_ATTACHMENT_ACCEPT,
  calcLeaveTotalDays,
  loadPublicHolidays,
  isCalendarDayLeave,
  getLeaveIcon,
} from '@/lib/leave-policy'
import {
  loadLeaveSettings,
  resolveLeaveTypeOptions,
  summarizeCompanyLeave,
  type LeaveSettingsMap,
} from '@/lib/leave-settings'
import { uploadLeaveAttachment } from '@/lib/employee-media'
import {
  ResponsiveDataView,
  DataCard,
  DataCardTitle,
  DataCardMeta,
  DataCardRow,
} from '@/components/ui/ResponsiveDataView'
import {
  StatusFilterTabs,
  TAB_ALL,
  MONEY_TH,
  MONEY_TD,
  countByStatusTab,
  filterByStatusTab,
} from '@/components/ui/StatusFilterTabs'
import {
  ResetFiltersButton,
  TextHeaderFilter,
  StatusHeaderFilter,
  matchText,
  statusTab,
} from '@/components/ui/MoneyListFilters'
import { getCodeSession } from '@/lib/auth/code-session'

interface LeaveRequest {
  id: string
  leave_type: string
  start_date: string
  end_date: string
  total_days: number
  status: string
  reason: string | null
  attachment_url: string | null
  decision_note: string | null
  created_at: string
}

function asRpcArray<T>(data: unknown): T[] {
  if (data == null) return []
  if (Array.isArray(data)) return data as T[]
  if (typeof data === 'string') {
    try {
      const parsed = JSON.parse(data) as unknown
      return Array.isArray(parsed) ? (parsed as T[]) : []
    } catch {
      return []
    }
  }
  return []
}

const STATUS_STYLES: Record<string, string> = {
  pending: 'bg-warning/10 text-warning',
  approved: 'bg-success/10 text-success',
  declined: 'bg-error/10 text-error',
  cancelled: 'bg-surface-elevated text-text-secondary',
}

const STATUS_TABS = [
  TAB_ALL,
  statusTab('pending', 'Pending', ['pending'], 'amber'),
  statusTab('approved', 'Approved', ['approved'], 'green'),
  statusTab('declined', 'Declined', ['declined'], 'red'),
  statusTab('cancelled', 'Cancelled', ['cancelled'], 'gray'),
]

const STATUS_OPTIONS = [
  { id: 'pending', label: 'Pending' },
  { id: 'approved', label: 'Approved' },
  { id: 'declined', label: 'Declined' },
  { id: 'cancelled', label: 'Cancelled' },
]

/** Page view switcher — same chrome as HR Leave Pending/Upcoming/Balances. */
const LEAVE_VIEW_TABS = [
  { id: 'requests', label: 'Leave Requests', match: null, idle: 'border-slate-200 text-slate-700 hover:bg-slate-50', active: 'bg-slate-700 text-white border-slate-700' },
  { id: 'balances', label: 'Leave Balances', match: null, idle: 'border-blue-200 text-blue-700 hover:bg-blue-50', active: 'bg-blue-600 text-white border-blue-600' },
]

function fmtDate(iso: string): string {
  return new Date(iso + 'T12:00:00').toLocaleDateString('en-ZA', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  })
}

export default function EmployeeLeavePage() {
  const allowed = useEmployeeModuleGate('leave')
  const searchParams = useSearchParams()
  const [requests, setRequests] = useState<LeaveRequest[]>([])
  const [leaveSettings, setLeaveSettings] = useState<LeaveSettingsMap>({})
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [showForm, setShowForm] = useState(false)
  const applyOpenedRef = useRef(false)
  const [editRequest, setEditRequest] = useState<LeaveRequest | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const [formError, setFormError] = useState<string | null>(null)
  type MyBal = { leave_type: string; annual: number; entitled: number; carried: number; carried_expires_on: string | null; used: number; remaining: number; expires_on: string | null }
  const [myLeave, setMyLeave] = useState<{ show: boolean; allow_negative: boolean; min_notice_days: number; work_days_weekly?: number; balances: MyBal[] } | null>(null)
  const [publicHolidays, setPublicHolidays] = useState<Set<string> | null>(null)
  useEffect(() => {
    let alive = true
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    void loadPublicHolidays(createClient() as any).then(h => { if (alive) setPublicHolidays(h) })
    return () => { alive = false }
  }, [])
  const [companyId, setCompanyId] = useState<string | null>(null)
  const [empId, setEmpId] = useState<string | null>(null)
  const [removeExistingAttachment, setRemoveExistingAttachment] = useState(false)

  const [leaveType, setLeaveType] = useState('Annual Leave')
  const [startDate, setStartDate] = useState('')
  const [endDate, setEndDate] = useState('')
  const [reason, setReason] = useState('')
  const [parental, setParental] = useState<ParentalDetails>(EMPTY_PARENTAL)
  const [viewTab, setViewTab] = useState<'requests' | 'balances'>('requests')
  const [statusTabId, setStatusTabId] = useState<string>(TAB_ALL.id)
  const [typeFilter, setTypeFilter] = useState('')
  const [reasonFilter, setReasonFilter] = useState('')
  const [noteFilter, setNoteFilter] = useState('')
  const [statusFilter, setStatusFilter] = useState<string[]>([])
  const [balanceTypeFilter, setBalanceTypeFilter] = useState('')
  const fileRef = useRef<HTMLInputElement>(null)
  const tokRef = useRef<string | null>(null)

  useEffect(() => {
    if (allowed !== true) return
    void init()
  }, [allowed])

  useEffect(() => {
    if (allowed !== true || loading || applyOpenedRef.current) return
    if (searchParams.get('apply') === '1') {
      applyOpenedRef.current = true
      openForm()
    }
  }, [allowed, loading, searchParams])

  async function init() {
    setLoading(true)
    setLoadError(null)
    const supabase = createClient()
    const member = await resolveCurrentMember(supabase)
    if (!member) {
      setLoadError('Could not resolve your employee session. Please sign in again.')
      setLoading(false)
      return
    }
    setCompanyId(member.companyId)
    setEmpId(member.employeeId)

    // Prefer the live code-session token — cached members can hold a revoked token
    // after a re-login until the in-memory cache is cleared.
    const liveCodeTok = getCodeSession()?.session_token ?? null
    const tok = liveCodeTok
      ?? member.sessionToken
      ?? (await supabase.auth.getSession()).data.session?.access_token
      ?? null
    tokRef.current = tok

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const { data, error } = await (supabase.rpc as any)('employee_get_leave_requests', {
      p_company_id: member.companyId,
      p_employee_id: member.employeeId,
      p_session_token: tok,
    })
    if (error) {
      setRequests([])
      setLoadError(error.message || 'Could not load leave requests.')
    } else {
      setRequests(asRpcArray<LeaveRequest>(data))
    }
    const settingsRes = await loadLeaveSettings(supabase, member.companyId, {
      employeeId: member.employeeId,
      sessionToken: liveCodeTok ?? member.sessionToken,
    })
    if (settingsRes.ok) setLeaveSettings(settingsRes.data)
    // Balances and rules from Leave settings (HR-set days, leave year, carried days).
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const balRes = await (supabase.rpc as any)('employee_get_my_leave_balances', {
      p_company_id: member.companyId,
      p_employee_id: member.employeeId,
      p_session_token: tok,
    })
    if (!balRes.error && balRes.data) setMyLeave(balRes.data)
    setLoading(false)
  }

  function openForm(req?: LeaveRequest) {
    if (req) {
      setEditRequest(req)
      setLeaveType(req.leave_type)
      setStartDate(req.start_date)
      setEndDate(req.end_date)
      setReason(req.reason ?? '')
    } else {
      setEditRequest(null)
      setLeaveType('Annual Leave')
      setStartDate('')
      setEndDate('')
      setReason('')
    }
    setRemoveExistingAttachment(false)
    setFormError(null)
    if (fileRef.current) fileRef.current.value = ''
    setShowForm(true)
  }

  async function submit() {
    if (!empId || !companyId || !startDate || !endDate) {
      setFormError('Please fill in all required fields.')
      return
    }
    if (endDate < startDate) {
      setFormError('End date cannot be before start date.')
      return
    }
    if (isParentalLeave(leaveType) && !parental.childDate) {
      setFormError('Give the date the child was born or adopted (or is expected).')
      return
    }
    if (calcLeaveTotalDays(startDate, endDate, workDays, publicHolidays, leaveType) === 0) {
      setFormError('These dates are not your work days or are public holidays. Choose working days.')
      return
    }
    if (myLeave) {
      const days = calcLeaveTotalDays(startDate, endDate, workDays, publicHolidays, leaveType)
      const bal = myLeave.balances.find(b => b.leave_type.toLowerCase() === leaveType.toLowerCase())
      const alreadyCounted = editRequest && editRequest.status === 'approved' && editRequest.leave_type === leaveType ? Number(editRequest.total_days ?? 0) : 0
      if (!myLeave.allow_negative && bal && days > Number(bal.remaining) + alreadyCounted + 0.001) {
        setFormError(`You have ${Number(bal.remaining)} day(s) of ${leaveType} left. Ask HR if you need more.`)
        return
      }
    }
    setSubmitting(true)
    setFormError(null)

    const supabase = createClient()
    const tok = tokRef.current
    const file = fileRef.current?.files?.[0]

    let attachmentUrl: string | null = null
    if (file) {
      attachmentUrl = await uploadLeaveAttachment({
        supabase,
        companyId,
        employeeId: empId,
        file,
        sessionToken: tok,
      })
    } else if (editRequest) {
      attachmentUrl = removeExistingAttachment ? null : (editRequest.attachment_url ?? null)
    }

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const rpc = (fn: string, args: Record<string, unknown>) => (supabase.rpc as any)(fn, args)
    const totalDays = calcLeaveTotalDays(startDate, endDate, workDays, publicHolidays, leaveType)

    let error: { message: string } | null = null

    if (editRequest) {
      const res = await rpc('employee_update_leave_request', {
        p_id: editRequest.id,
        p_employee_id: empId,
        p_leave_type: leaveType,
        p_start_date: startDate,
        p_end_date: endDate,
        p_total_days: totalDays,
        p_reason: (isParentalLeave(leaveType) ? parentalReason(parental, reason) : reason) || null,
        p_attachment_url: attachmentUrl,
        p_session_token: tok,
      })
      error = res.error
    } else {
      const res = await rpc('employee_submit_leave_request', {
        p_company_id: companyId,
        p_employee_id: empId,
        p_leave_type: leaveType,
        p_start_date: startDate,
        p_end_date: endDate,
        p_total_days: totalDays,
        p_reason: (isParentalLeave(leaveType) ? parentalReason(parental, reason) : reason) || null,
        p_attachment_url: attachmentUrl,
        p_session_token: tok,
      })
      error = res.error
    }

    if (error) {
      setFormError(error.message)
    } else {
      setShowForm(false)
      await init()
    }
    setSubmitting(false)
  }

  if (allowed === null || (allowed && loading)) {
    return (
      <div className="flex items-center justify-center h-64 text-text-secondary text-[14px]">Loading…</div>
    )
  }
  if (allowed === false) return null

  const sorted = [...requests].sort((a, b) => {
    if (a.status === 'pending' && b.status !== 'pending') return -1
    if (b.status === 'pending' && a.status !== 'pending') return 1
    return new Date(b.created_at).getTime() - new Date(a.created_at).getTime()
  })

  const statusCounts = countByStatusTab(sorted, STATUS_TABS)
  const filtered = filterByStatusTab(sorted, STATUS_TABS, statusTabId).filter(r =>
    matchText(r.leave_type, typeFilter)
    && matchText(r.reason, reasonFilter)
    && matchText(r.decision_note, noteFilter)
    && (statusFilter.length === 0 || statusFilter.includes(r.status)),
  )
  const hasFilters = statusTabId !== TAB_ALL.id
    || !!typeFilter || !!reasonFilter || !!noteFilter || statusFilter.length > 0
  function resetFilters() {
    setStatusTabId(TAB_ALL.id)
    setTypeFilter('')
    setReasonFilter('')
    setNoteFilter('')
    setStatusFilter([])
  }

  const calcSummary = summarizeCompanyLeave(requests, leaveSettings)
  // Use the balances from Leave settings when the company shows them; hide balances when it doesn't.
  const summary = (myLeave && !myLeave.show ? [] : myLeave ? calcSummary.map(s => {
    const b = myLeave.balances.find(x => x.leave_type.toLowerCase() === s.leave_type.toLowerCase())
    return b ? { ...s, annual_days: Number(b.entitled) + Number(b.carried), days_approved: Number(b.used), days_remaining: Number(b.remaining) } : s
  }) : calcSummary).filter(s => s.leave_type.toLowerCase() !== 'unpaid leave')
  const workDays = Number(myLeave?.work_days_weekly) || 5
  const filteredBalances = summary.filter(s => matchText(s.leave_type, balanceTypeFilter))
  const hasBalanceFilters = !!balanceTypeFilter
  const typeOptions = resolveLeaveTypeOptions(leaveSettings)
  const leaveTypeChoices = typeOptions.some(t => t.key === leaveType)
    ? typeOptions
    : [...typeOptions, { key: leaveType, label: leaveType, annualDays: 0, color: '', icon: 'event_busy' }]
  const existingAttachment = editRequest?.attachment_url && !removeExistingAttachment
    ? editRequest.attachment_url
    : null

  return (
    <div className="h-full flex flex-col overflow-hidden">
      <div className="flex items-center justify-between px-4 py-3 border-b border-divider shrink-0 bg-surface">
        <h1 className="text-[18px] font-semibold text-text-primary">My Leave</h1>
        <button
          type="button"
          onClick={() => openForm()}
          className="flex items-center gap-1.5 bg-primary text-white text-[13px] font-semibold px-4 py-2 rounded-lg hover:bg-primary-dark transition-colors"
        >
          <span className="material-icons text-[16px]">add</span>Apply
        </button>
      </div>

      <div className="flex-1 overflow-y-auto p-4 space-y-3">
        {loadError && (
          <div className="rounded-xl px-4 py-3 bg-error-dark border border-error/30 flex items-start justify-between gap-3">
            <p className="text-[13px] text-error font-semibold">{loadError}</p>
            <button
              type="button"
              onClick={() => void init()}
              className="text-[12px] font-semibold text-primary shrink-0 hover:underline"
            >
              Retry
            </button>
          </div>
        )}

        <StatusFilterTabs
          tabs={LEAVE_VIEW_TABS}
          value={viewTab}
          counts={{ requests: requests.length, balances: summary.length }}
          onChange={id => setViewTab(id as 'requests' | 'balances')}
        />

        {viewTab === 'requests' && (
          <div>
            {sorted.length === 0 ? (
              <div className="flex flex-col items-center justify-center py-12 gap-2 text-text-secondary">
                <span className="material-icons text-[48px] text-text-disabled">event_available</span>
                <p className="text-[14px]">{loadError ? 'Leave requests could not be loaded' : 'No leave requests yet'}</p>
              </div>
            ) : (
              <>
                <div className="flex gap-2 pb-2 flex-wrap items-center">
                  <ResetFiltersButton disabled={!hasFilters} onReset={resetFilters} />
                  <StatusFilterTabs
                    tabs={STATUS_TABS}
                    value={statusTabId}
                    counts={statusCounts}
                    onChange={setStatusTabId}
                  />
                </div>
                {filtered.length === 0 ? (
                  <div className="flex flex-col items-center justify-center py-12 gap-2 text-text-secondary">
                    <span className="material-icons text-[48px] text-text-disabled">filter_alt_off</span>
                    <p className="text-[14px]">No leave requests match the current filters</p>
                  </div>
                ) : (
                  <ResponsiveDataView
                    table={
                      <div className="bg-surface border border-divider rounded-xl overflow-x-auto">
                        <table className="w-full" style={{ minWidth: 640 }}>
                          <thead>
                            <tr className="bg-surface-elevated border-b border-divider">
                              <th className={`${MONEY_TH} text-left`}>
                                <TextHeaderFilter label="Type" value={typeFilter} onChange={setTypeFilter} placeholder="Filter type…" />
                              </th>
                              <th className={`${MONEY_TH} text-left`}>Start</th>
                              <th className={`${MONEY_TH} text-left`}>End</th>
                              <th className={`${MONEY_TH} text-left`}>Days</th>
                              <th className={`${MONEY_TH} text-left`}>
                                <StatusHeaderFilter label="Status" options={STATUS_OPTIONS} selected={statusFilter} onChange={setStatusFilter} />
                              </th>
                              <th className={`${MONEY_TH} text-left`}>
                                <TextHeaderFilter label="Reason" value={reasonFilter} onChange={setReasonFilter} placeholder="Filter reason…" />
                              </th>
                              <th className={`${MONEY_TH} text-left`}>
                                <TextHeaderFilter label="Note" value={noteFilter} onChange={setNoteFilter} placeholder="Filter note…" />
                              </th>
                              <th className={`${MONEY_TH} text-center`}>Doc</th>
                              <th className={MONEY_TH} />
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-divider">
                            {filtered.map((req) => (
                              <tr key={req.id} className="hover:bg-surface-elevated transition-colors">
                                <td className={`${MONEY_TD} font-semibold text-text-primary whitespace-nowrap`}>{req.leave_type}</td>
                                <td className={`${MONEY_TD} text-text-secondary whitespace-nowrap`}>{fmtDate(req.start_date)}</td>
                                <td className={`${MONEY_TD} text-text-secondary whitespace-nowrap`}>{fmtDate(req.end_date)}</td>
                                <td className={`${MONEY_TD} text-text-secondary whitespace-nowrap`}>{req.total_days}d</td>
                                <td className={`${MONEY_TD} whitespace-nowrap`}>
                                  <span className={`text-[11px] font-semibold px-2 py-[2px] rounded-full capitalize ${STATUS_STYLES[req.status] ?? 'bg-surface-elevated text-text-secondary'}`}>
                                    {req.status}
                                  </span>
                                </td>
                                <td className={`${MONEY_TD} text-text-disabled max-w-[140px] truncate`}>
                                  {req.reason ? <span className="italic">&ldquo;{req.reason}&rdquo;</span> : '—'}
                                </td>
                                <td className={`${MONEY_TD} text-text-secondary max-w-[140px] truncate`}>
                                  {req.decision_note || '—'}
                                </td>
                                <td className={`${MONEY_TD} text-center`}>
                                  {req.attachment_url ? (
                                    <button
                                      type="button"
                                      onClick={async () => {
                                        const signedUrl = await signWorkforceMedia(createClient(), req.attachment_url, 60)
                                        if (signedUrl) window.open(signedUrl, '_blank')
                                      }}
                                      className="inline-flex items-center justify-center w-8 h-8 rounded-md border border-divider text-text-secondary hover:border-primary hover:text-primary transition-colors"
                                      title="View attachment"
                                    >
                                      <span className="material-icons text-[16px]">attach_file</span>
                                    </button>
                                  ) : (
                                    <span className="text-text-disabled">—</span>
                                  )}
                                </td>
                                <td className={MONEY_TD}>
                                  {req.status === 'pending' && (
                                    <button
                                      type="button"
                                      onClick={() => openForm(req)}
                                      className="text-[12px] text-primary font-semibold hover:underline whitespace-nowrap"
                                    >
                                      Edit
                                    </button>
                                  )}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    }
                    mobile={
                      <>
                        {filtered.map((req) => (
                          <DataCard key={req.id}>
                            <div className="flex items-start justify-between gap-2">
                              <div className="min-w-0">
                                <DataCardTitle>{req.leave_type}</DataCardTitle>
                                <DataCardMeta>{fmtDate(req.start_date)} – {fmtDate(req.end_date)} · {req.total_days}d</DataCardMeta>
                              </div>
                              <span className={`text-[11px] font-semibold px-2 py-[2px] rounded-full capitalize shrink-0 ${STATUS_STYLES[req.status] ?? 'bg-surface-elevated text-text-secondary'}`}>
                                {req.status}
                              </span>
                            </div>
                            {req.reason && <DataCardRow label="Reason" value={req.reason} />}
                            {req.status === 'pending' && (
                              <button
                                type="button"
                                onClick={() => openForm(req)}
                                className="mt-3 w-full h-11 rounded-lg bg-primary/10 text-primary text-[13px] font-semibold"
                              >
                                Edit
                              </button>
                            )}
                          </DataCard>
                        ))}
                      </>
                    }
                  />
                )}
              </>
            )}
          </div>
        )}

        {viewTab === 'balances' && (
          <div>
            {summary.length === 0 ? (
              <div className="flex flex-col items-center justify-center py-12 gap-2 text-text-secondary">
                <span className="material-icons text-[48px] text-text-disabled">account_balance_wallet</span>
                <p className="text-[14px]">No leave balances for this year</p>
              </div>
            ) : (
              <>
                <div className="flex gap-2 pb-2 flex-wrap items-center">
                  <ResetFiltersButton
                    disabled={!hasBalanceFilters}
                    onReset={() => setBalanceTypeFilter('')}
                  />
                </div>
                {filteredBalances.length === 0 ? (
                  <div className="flex flex-col items-center justify-center py-12 gap-2 text-text-secondary">
                    <span className="material-icons text-[48px] text-text-disabled">filter_alt_off</span>
                    <p className="text-[14px]">No leave balances match the current filters</p>
                  </div>
                ) : (
                  <ResponsiveDataView
                    table={
                      <div className="bg-surface border border-divider rounded-xl overflow-x-auto">
                        <table className="w-full" style={{ minWidth: 560 }}>
                          <thead>
                            <tr className="bg-surface-elevated border-b border-divider">
                              <th className={`${MONEY_TH} text-left`}>
                                <TextHeaderFilter label="Type" value={balanceTypeFilter} onChange={setBalanceTypeFilter} placeholder="Filter type…" />
                              </th>
                              <th className={`${MONEY_TH} text-right`}>Entitlement</th>
                              <th className={`${MONEY_TH} text-right`}>Taken</th>
                              <th className={`${MONEY_TH} text-right`}>Pending</th>
                              <th className={`${MONEY_TH} text-right`}>Remaining</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-divider">
                            {filteredBalances.map((s) => (
                              <tr key={s.leave_type} className="hover:bg-surface-elevated transition-colors">
                                <td className={`${MONEY_TD} font-semibold text-text-primary`}>
                                  <span className="inline-flex items-center gap-1.5">
                                    <span className="material-icons text-primary text-[16px]">{getLeaveIcon(s.leave_type)}</span>
                                    {s.leave_type}
                                  </span>
                                </td>
                                <td className={`${MONEY_TD} text-right tabular-nums text-text-secondary`}>{s.annual_days}d</td>
                                <td className={`${MONEY_TD} text-right tabular-nums text-text-secondary`}>{s.days_approved}d</td>
                                <td className={`${MONEY_TD} text-right tabular-nums text-text-secondary`}>
                                  {s.days_pending > 0 ? `${s.days_pending}d` : '—'}
                                </td>
                                <td className={`${MONEY_TD} text-right tabular-nums`}>
                                  <span className={`font-semibold ${
                                    s.days_remaining <= 0 ? 'text-error' : s.days_remaining <= 3 ? 'text-warning' : 'text-success'
                                  }`}>
                                    {s.days_remaining}d
                                  </span>
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    }
                    mobile={
                      <>
                        {filteredBalances.map((s) => (
                          <DataCard key={s.leave_type}>
                            <div className="flex items-start justify-between gap-2">
                              <div className="min-w-0 flex items-center gap-1.5">
                                <span className="material-icons text-primary text-[18px]">{getLeaveIcon(s.leave_type)}</span>
                                <DataCardTitle>{s.leave_type}</DataCardTitle>
                              </div>
                              <span className={`text-[13px] font-semibold tabular-nums shrink-0 ${
                                s.days_remaining <= 0 ? 'text-error' : s.days_remaining <= 3 ? 'text-warning' : 'text-success'
                              }`}>
                                {s.days_remaining}d left
                              </span>
                            </div>
                            <DataCardMeta>{s.annual_days}d entitlement</DataCardMeta>
                            <DataCardRow label="Taken" value={`${s.days_approved}d`} />
                            <DataCardRow label="Pending" value={s.days_pending > 0 ? `${s.days_pending}d` : '—'} />
                          </DataCard>
                        ))}
                      </>
                    }
                  />
                )}
              </>
            )}
          </div>
        )}
      </div>

      {showForm && (
        <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center p-4 bg-black/50">
          <div className="bg-surface rounded-2xl w-full max-w-md p-6 space-y-4 shadow-2xl">
            <div className="flex items-center justify-between">
              <h2 className="text-[17px] font-bold text-text-primary">
                {editRequest ? 'Edit Leave Request' : 'Apply for Leave'}
              </h2>
              <button type="button" onClick={() => setShowForm(false)} className="text-text-secondary hover:text-text-primary">
                <span className="material-icons">close</span>
              </button>
            </div>

            {formError && (
              <div className="rounded-xl px-4 py-3 bg-error-dark border border-error/30">
                <p className="text-[13px] text-error font-semibold">{formError}</p>
              </div>
            )}

            <div className="space-y-3">
              <div className="flex flex-col gap-1.5">
                <label className="text-[11px] font-semibold text-text-secondary uppercase tracking-wide">Leave Type</label>
                <select className="input" value={leaveType} onChange={(e) => setLeaveType(e.target.value)}>
                  {leaveTypeChoices.map((t) => (
                    <option key={t.key} value={t.key}>{t.label}</option>
                  ))}
                </select>
                {isParentalLeave(leaveType) && <div className="mt-2"><ParentalLeaveFields value={parental} onChange={setParental} /></div>}
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div className="flex flex-col gap-1.5">
                  <label className="text-[11px] font-semibold text-text-secondary uppercase tracking-wide">Start Date</label>
                  <input className="input" type="date" value={startDate} onChange={(e) => setStartDate(e.target.value)} />
                </div>
                <div className="flex flex-col gap-1.5">
                  <label className="text-[11px] font-semibold text-text-secondary uppercase tracking-wide">End Date</label>
                  <input className="input" type="date" value={endDate} onChange={(e) => setEndDate(e.target.value)} />
                </div>
              </div>
              {startDate && endDate && endDate >= startDate && (
                <p className="text-[12px] text-text-secondary">
                  Duration:{' '}
                  <span className="font-semibold text-text-primary">
                    {calcLeaveTotalDays(startDate, endDate, workDays, publicHolidays, leaveType)} {isCalendarDayLeave(leaveType) ? 'day' : 'working day'}{calcLeaveTotalDays(startDate, endDate, workDays, publicHolidays, leaveType) !== 1 ? 's' : ''}
                  </span>
                  <span className="text-text-tertiary">{isCalendarDayLeave(leaveType) ? ' (calendar days)' : ' (only your work days count; public holidays not counted)'}</span>
                </p>
              )}
              <div className="flex flex-col gap-1.5">
                <label className="text-[11px] font-semibold text-text-secondary uppercase tracking-wide">Reason (optional)</label>
                <textarea className="input resize-none" rows={3} value={reason} onChange={(e) => setReason(e.target.value)} />
              </div>
              <div className="flex flex-col gap-1.5">
                <label className="text-[11px] font-semibold text-text-secondary uppercase tracking-wide">Supporting Document (optional)</label>
                {existingAttachment && (
                  <div className="flex items-center justify-between text-[12px] text-text-secondary bg-surface-elevated border border-divider rounded-lg px-3 py-2">
                    <span className="truncate">Current attachment on file</span>
                    <button
                      type="button"
                      className="text-error font-semibold shrink-0 ml-2"
                      onClick={() => setRemoveExistingAttachment(true)}
                    >
                      Remove
                    </button>
                  </div>
                )}
                <input ref={fileRef} type="file" accept={LEAVE_ATTACHMENT_ACCEPT} className="text-[13px] text-text-secondary" />
              </div>
            </div>

            <div className="flex gap-3 pt-2">
              <button
                type="button"
                onClick={() => setShowForm(false)}
                disabled={submitting}
                className="flex-1 h-11 rounded-xl border border-divider text-[14px] font-semibold text-text-secondary hover:bg-surface-elevated transition-colors"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => void submit()}
                disabled={submitting}
                className="flex-1 h-11 rounded-xl bg-primary text-white text-[14px] font-semibold hover:bg-primary-dark transition-colors disabled:opacity-60"
              >
                {submitting ? 'Submitting…' : editRequest ? 'Save Changes' : 'Submit Request'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
