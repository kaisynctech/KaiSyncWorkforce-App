'use client'

import { LeaveBalancesTable } from '@/components/leave/LeaveBalancesTable'
import { LeaveCalendar } from '@/components/leave/LeaveCalendar'
import { LeaveLiability } from '@/components/leave/LeaveLiability'
import { LeaveSettingsPanel } from '@/components/leave/LeaveSettingsPanel'
import { balanceKey as lbKey, loadLeaveBalances, type LeaveBalance } from '@/lib/leave-balances'
import { useEffect, useRef, useState } from 'react'
import Link from 'next/link'
import { createClient } from '@/lib/supabase/client'
import { resolveCurrentMember } from '@/lib/supabase/resolve-company'
import { loadScopedEmployeeIds, viewerSeesAllCompany } from '@/lib/employee-scope'
import { decideLeaveRequest, formatLeaveDecideError } from '@/lib/leave'
import { getCompanyAnnualDays, loadLeaveSettings, type LeaveSettingsMap } from '@/lib/leave-settings'
import { formatDate, returnToWorkLabel, localISODate } from '@/lib/utils'
import {
  ResponsiveDataView,
  DataCard,
  DataCardTitle,
  DataCardMeta,
  DataCardRow,
} from '@/components/ui/ResponsiveDataView'
import { ModalShell } from '@/components/ui/ModalShell'
import { StatusFilterTabs, TAB_ALL, MONEY_TH, MONEY_TD } from '@/components/ui/StatusFilterTabs'
import {
  ResetFiltersButton,
  TextHeaderFilter,
  StatusHeaderFilter,
  matchText,
  statusTab,
} from '@/components/ui/MoneyListFilters'
import type { LeaveRequest } from '@/types/database'

type Tab = 'pending' | 'all' | 'upcoming'

type OnLeaveRecord = {
  id: string
  employee_id: string
  leave_type: string
  end_date: string
  employees: { name: string; surname: string } | null
}

type UpcomingLeave = {
  id: string
  employee_id: string
  leave_type: string
  start_date: string
  end_date: string
  total_days: number | null
  status: string
  employees: { name: string; surname: string } | null
}

const LEAVE_VIEW_TABS = [
  { id: 'pending', label: 'Pending', match: null, idle: 'border-amber-200 text-amber-700 hover:bg-amber-50', active: 'bg-amber-500 text-white border-amber-500' },
  { id: 'upcoming', label: 'Upcoming', match: null, idle: 'border-blue-200 text-blue-700 hover:bg-blue-50', active: 'bg-blue-600 text-white border-blue-600' },
  { id: 'all', label: 'All', match: null, idle: 'border-slate-200 text-slate-700 hover:bg-slate-50', active: 'bg-slate-700 text-white border-slate-700' },
]

const UPCOMING_STATUS_TABS = [
  statusTab('approved', 'Approved', ['approved'], 'green'),
  statusTab('pending', 'Pending', ['pending'], 'amber'),
  TAB_ALL,
]

const ALL_STATUS_TABS = [
  statusTab('pending', 'Pending', ['pending'], 'amber'),
  statusTab('approved', 'Approved', ['approved'], 'green'),
  statusTab('declined', 'Declined', ['declined', 'rejected'], 'red'),
  statusTab('cancelled', 'Cancelled', ['cancelled'], 'gray'),
  TAB_ALL,
]

const STATUS_BADGES: Record<string, { label: string; cls: string }> = {
  pending:   { label: 'Pending',   cls: 'bg-warning-dark text-warning' },
  approved:  { label: 'Approved',  cls: 'bg-success-dark text-success' },
  declined:  { label: 'Declined',  cls: 'bg-error-dark text-error' },
  rejected:  { label: 'Rejected',  cls: 'bg-error-dark text-error' },
  cancelled: { label: 'Cancelled', cls: 'bg-background text-text-disabled' },
}

function monthBounds(yearMonth: string): { start: string; end: string } {
  const [year, month] = yearMonth.split('-').map(Number)
  const lastDay = new Date(year, month, 0).getDate()
  return {
    start: `${yearMonth}-01`,
    end: `${yearMonth}-${String(lastDay).padStart(2, '0')}`,
  }
}

function overlapsMonth(startDate: string, endDate: string | null | undefined, yearMonth: string): boolean {
  const { start, end } = monthBounds(yearMonth)
  const rangeEnd = endDate || startDate
  return startDate <= end && rangeEnd >= start
}

function monthLabel(yearMonth: string) {
  const [year, month] = yearMonth.split('-').map(Number)
  return new Date(year, month - 1, 1).toLocaleDateString('en-ZA', { month: 'long', year: 'numeric' })
}

function shiftYearMonth(yearMonth: string, delta: number) {
  const [year, month] = yearMonth.split('-').map(Number)
  const next = new Date(year, month - 1 + delta, 1)
  return `${next.getFullYear()}-${String(next.getMonth() + 1).padStart(2, '0')}`
}

function currentYearMonth() {
  const now = new Date()
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`
}

export default function LeavePage() {
  const [requests, setRequests] = useState<LeaveRequest[]>([])
  const [onLeaveToday, setOnLeaveToday] = useState<OnLeaveRecord[]>([])
  const [companyId, setCompanyId] = useState<string | null>(null)
  const [leaveSettings, setLeaveSettings] = useState<LeaveSettingsMap>({})
  const [seesAll, setSeesAll] = useState(true)
  const [tab, setTab] = useState<Tab>('pending')
  const [view, setView] = useState<'requests' | 'calendar' | 'balances' | 'liability' | 'settings'>('requests')
  const [hrBalances, setHrBalances] = useState<Map<string, LeaveBalance> | null>(null)
  const [loading, setLoading] = useState(true)
  const [actionLoading, setActionLoading] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)

  const [employeeCol, setEmployeeCol] = useState('')
  const [leaveTypeFilter, setLeaveTypeFilter] = useState('')
  const [statusFilter, setStatusFilter] = useState('')
  const [showOnLeave, setShowOnLeave] = useState(false)

  const [noteModal, setNoteModal] = useState<{
    requestId: string
    decision: 'approved' | 'declined'
    employeeName: string
  } | null>(null)
  const [decisionNote, setDecisionNote] = useState('')
  const [upcoming, setUpcoming] = useState<UpcomingLeave[]>([])
  const [upcomingLoading, setUpcomingLoading] = useState(false)
  const [leaveMonth, setLeaveMonth] = useState(currentYearMonth)
  const [scopeIds, setScopeIds] = useState<Set<string> | null>(null)
  const upcomingRequestRef = useRef(0)

  useEffect(() => { void load() }, [])

  async function load() {
    const supabase = createClient()
    const member = await resolveCurrentMember(supabase)
    if (!member) { setError('not_linked'); setLoading(false); return }
    setCompanyId(member.companyId)

    const today = localISODate()

    const [scopeRes, settingsRes, reqsRes, onLeaveRes] = await Promise.all([
      loadScopedEmployeeIds(supabase, member.companyId, member.employeeId),
      loadLeaveSettings(supabase, member.companyId),
      supabase
        .from('leave_requests')
        .select('*, employees(name, surname, employee_number)')
        .eq('company_id', member.companyId)
        .order('created_at', { ascending: false }),
      supabase
        .from('leave_requests')
        .select('id, leave_type, end_date, employee_id, employees(name, surname)')
        .eq('company_id', member.companyId)
        .eq('status', 'approved')
        .lte('start_date', today)
        .gte('end_date', today)
        .order('end_date'),
    ])

    if (!scopeRes.ok) { setError(scopeRes.message); setLoading(false); return }
    if (reqsRes.error) { setError(reqsRes.error.message); setLoading(false); return }
    if (onLeaveRes.error) { setError(onLeaveRes.error.message); setLoading(false); return }
    const ids = scopeRes.seesAll ? null : scopeRes.ids
    setScopeIds(ids)
    setSeesAll(scopeRes.seesAll || viewerSeesAllCompany(scopeRes.viewer.access_level))
    if (settingsRes.ok) setLeaveSettings(settingsRes.data)
    void loadLeaveBalances(supabase, member.companyId).then(b => { if (!b.error) setHrBalances(b.balances) })

    const inScope = (employeeId: string) => !ids || ids.has(employeeId)
    setRequests(((reqsRes.data ?? []) as LeaveRequest[]).filter(r => inScope(r.employee_id)))
    setOnLeaveToday(
      ((onLeaveRes.data ?? []) as unknown as (OnLeaveRecord & { employee_id: string })[])
        .filter(r => inScope(r.employee_id))
    )
    setLoading(false)
  }

  function openDecide(
    requestId: string,
    decision: 'approved' | 'declined',
    employeeName: string
  ) {
    setActionError(null)
    setDecisionNote('')
    setNoteModal({ requestId, decision, employeeName })
  }

  async function confirmDecide() {
    if (!companyId || !noteModal) return
    setActionLoading(noteModal.requestId)
    setActionError(null)
    const supabase = createClient()
    const result = await decideLeaveRequest(supabase, {
      companyId,
      leaveRequestId: noteModal.requestId,
      decision: noteModal.decision,
      note: decisionNote,
    })
    setActionLoading(null)
    if (!result.ok) {
      setActionError(formatLeaveDecideError(result.message))
      return
    }
    setNoteModal(null)
    setDecisionNote('')
    await load()
  }

  async function loadUpcoming(yearMonth: string) {
    if (!companyId) return
    const request = ++upcomingRequestRef.current
    setUpcomingLoading(true)
    const supabase = createClient()
    const { start, end } = monthBounds(yearMonth)
    const { data, error: loadError } = await supabase
      .from('leave_requests')
      .select('id, employee_id, leave_type, start_date, end_date, total_days, status, employees(name, surname)')
      .eq('company_id', companyId)
      .in('status', ['approved', 'pending'])
      .lte('start_date', end)
      .gte('end_date', start)
      .order('start_date', { ascending: true })
    if (request !== upcomingRequestRef.current) return
    if (loadError) {
      setActionError(loadError.message)
      setUpcoming([])
      setUpcomingLoading(false)
      return
    }
    const inScope = (employeeId: string) => !scopeIds || scopeIds.has(employeeId)
    const rows = ((data ?? []) as unknown as (UpcomingLeave & { employees: UpcomingLeave['employees'] | UpcomingLeave['employees'][] })[]).map(row => {
      const linked = Array.isArray(row.employees) ? row.employees[0] ?? null : row.employees
      return { ...row, employees: linked }
    })
    if (request !== upcomingRequestRef.current) return
    setUpcoming(rows.filter(row => inScope(row.employee_id)))
    setUpcomingLoading(false)
  }

  function changeLeaveMonth(delta: number) {
    const next = shiftYearMonth(leaveMonth, delta)
    setLeaveMonth(next)
    if (tab === 'upcoming') void loadUpcoming(next)
  }

  function changeTab(id: string) {
    const next = id as Tab
    setTab(next)
    setStatusFilter('')
    if (next === 'upcoming') void loadUpcoming(leaveMonth)
  }

  const leaveTypes = Array.from(new Set(requests.map(r => r.leave_type))).sort()
  const leaveTypeOptions = leaveTypes.map(lt => ({ id: lt, label: lt.replace(/_/g, ' ') }))
  const upcomingLeaveTypes = Array.from(new Set(upcoming.map(r => r.leave_type))).sort()
  const upcomingLeaveTypeOptions = upcomingLeaveTypes.map(lt => ({ id: lt, label: lt.replace(/_/g, ' ') }))

  const yearStart = `${new Date().getFullYear()}-01-01`
  const usedByKey = requests
    .filter(r => r.status === 'approved' && r.start_date >= yearStart)
    .reduce<Record<string, number>>((acc, r) => {
      const key = `${r.employee_id}:${r.leave_type}`
      acc[key] = (acc[key] ?? 0) + (r.total_days ?? 0)
      return acc
    }, {})

  const pendingCount = requests.filter(r => r.status === 'pending').length

  const pendingInMonth = requests.filter(r =>
    r.status === 'pending' && overlapsMonth(r.start_date, r.end_date, leaveMonth)
  )

  const filtered = (tab === 'pending' ? pendingInMonth : requests).filter(r => {
    if (tab === 'pending' && r.status !== 'pending') return false
    if (tab === 'all' && statusFilter) {
      if (statusFilter === 'declined') {
        if (r.status !== 'declined' && r.status !== 'rejected') return false
      } else if (r.status !== statusFilter) return false
    }
    if (leaveTypeFilter && r.leave_type !== leaveTypeFilter) return false
    const emp = r.employees as { name?: string; surname?: string } | undefined
    const name = `${emp?.name ?? ''} ${emp?.surname ?? ''}`.trim()
    if (!matchText(name, employeeCol)) return false
    return true
  })

  const upcomingView = upcoming.filter(row => {
    if (leaveTypeFilter && row.leave_type !== leaveTypeFilter) return false
    if (statusFilter && row.status !== statusFilter) return false
    const name = `${row.employees?.name ?? ''} ${row.employees?.surname ?? ''}`.trim()
    if (!matchText(name, employeeCol)) return false
    return true
  })

  const leaveViewCounts = {
    pending: pendingCount,
    upcoming: upcoming.length,
    all: requests.length,
  }

  const statusSource =
    tab === 'upcoming' ? upcoming
    : tab === 'pending' ? pendingInMonth
    : requests

  const leaveStatusCounts = {
    all: statusSource.length,
    approved: statusSource.filter(r => r.status === 'approved').length,
    pending: statusSource.filter(r => r.status === 'pending').length,
    declined: statusSource.filter(r => r.status === 'declined' || r.status === 'rejected').length,
    cancelled: statusSource.filter(r => r.status === 'cancelled').length,
  }

  const filtersActive = !!(employeeCol || leaveTypeFilter || statusFilter)

  function resetFilters() {
    setEmployeeCol('')
    setLeaveTypeFilter('')
    setStatusFilter('')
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
    <div className="h-full flex flex-col">
      <div className="flex items-center justify-between px-4 py-3 shrink-0 bg-surface border-b border-divider">
        <div>
          <h1 className="text-[18px] font-semibold text-text-primary">
            {seesAll ? 'Leave Requests' : 'Team Leave'}
          </h1>
          <p className="text-[12px] text-text-secondary mt-0.5">{pendingCount} pending</p>
        </div>
        <Link
          href="/dashboard/leave/apply"
          className="h-9 px-3 rounded-sm border border-border text-[13px] font-medium text-text-primary hover:bg-surface-elevated transition-colors inline-flex items-center"
        >
          Apply for employee
        </Link>
      </div>

      {actionError && (
        <div className="mx-4 mt-3 rounded-sm border border-error/40 bg-error-dark/30 px-3 py-2 flex items-start justify-between gap-3 shrink-0">
          <p className="text-[13px] text-error">{actionError}</p>
          <button type="button" onClick={() => setActionError(null)} className="text-error shrink-0">
            <span className="material-icons text-[16px]">close</span>
          </button>
        </div>
      )}
      {error && error !== 'not_linked' && (
        <p className="px-4 py-2 text-error text-[13px] shrink-0">{error}</p>
      )}

      {seesAll && companyId && (
        <div className="shrink-0 flex gap-1 px-4 pt-3">
          {(['requests', 'calendar', 'balances', 'liability', 'settings'] as const).map(v => (
            <button key={v} type="button" onClick={() => setView(v)}
              className={`h-8 px-4 rounded text-[13px] font-medium ${view === v ? 'bg-primary text-white' : 'text-text-secondary hover:text-text-primary border border-divider bg-surface'}`}>
              {v === 'requests' ? 'Requests' : v === 'calendar' ? 'Calendar' : v === 'balances' ? 'Leave balances' : v === 'liability' ? 'Liability' : 'Settings'}
            </button>
          ))}
        </div>
      )}

      {view === 'balances' && seesAll && companyId && (
        <div className="flex-1 overflow-y-auto p-4">
          <LeaveBalancesTable companyId={companyId} />
        </div>
      )}

      {view === 'calendar' && seesAll && companyId && (
        <div className="flex-1 overflow-y-auto p-4">
          <LeaveCalendar companyId={companyId} />
        </div>
      )}

      {view === 'liability' && seesAll && companyId && (
        <div className="flex-1 overflow-y-auto p-4">
          <LeaveLiability companyId={companyId} />
        </div>
      )}

      {view === 'settings' && seesAll && companyId && (
        <div className="flex-1 overflow-y-auto p-4">
          <LeaveSettingsPanel companyId={companyId} />
        </div>
      )}

      <div className={`flex-1 overflow-y-auto p-4 space-y-3 ${view !== 'requests' && seesAll && companyId ? 'hidden' : ''}`}>
        {!loading && onLeaveToday.length > 0 && (
          <div className="bg-surface border border-divider rounded-lg overflow-hidden">
            <button
              type="button"
              onClick={() => setShowOnLeave(v => !v)}
              className="w-full flex items-center justify-between px-3 py-2 text-left hover:bg-background transition-colors"
            >
              <div className="flex items-center gap-2">
                <span className="material-icons text-[16px] text-warning">event_busy</span>
                <span className="text-[12px] font-medium text-text-primary">
                  On Leave Today ({onLeaveToday.length})
                </span>
              </div>
              <span className="material-icons text-[16px] text-text-secondary">
                {showOnLeave ? 'expand_less' : 'expand_more'}
              </span>
            </button>
            {showOnLeave && (
              <div className="border-t border-divider divide-y divide-divider">
                {onLeaveToday.map(r => (
                  <div key={r.id} className="flex items-center justify-between px-3 py-2 text-[12px]">
                    <Link href={`/dashboard/employees/${r.employee_id}?tab=leave`} className="font-medium text-text-primary hover:text-primary hover:underline">
                      {r.employees ? `${r.employees.name} ${r.employees.surname}` : 'Unknown'}
                    </Link>
                    <span className="text-text-secondary">
                      {r.leave_type.replace(/_/g, ' ')} · back {returnToWorkLabel(r.end_date)}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        <div className="flex items-center gap-2 flex-wrap">
          <StatusFilterTabs
            tabs={LEAVE_VIEW_TABS}
            value={tab}
            counts={leaveViewCounts}
            onChange={changeTab}
          />
          <div className="flex items-center gap-1 ml-auto">
            <button
              type="button"
              onClick={() => changeLeaveMonth(-1)}
              className="h-8 w-8 rounded-md border border-border bg-surface text-text-primary"
              aria-label="Previous month"
            >
              <span className="material-icons text-[18px]">chevron_left</span>
            </button>
            <span className="min-w-[120px] text-center text-[12px] font-semibold text-text-primary">
              {monthLabel(leaveMonth)}
            </span>
            <button
              type="button"
              onClick={() => changeLeaveMonth(1)}
              className="h-8 w-8 rounded-md border border-border bg-surface text-text-primary"
              aria-label="Next month"
            >
              <span className="material-icons text-[18px]">chevron_right</span>
            </button>
          </div>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          <ResetFiltersButton disabled={!filtersActive} onReset={resetFilters} />
          <StatusFilterTabs
            tabs={tab === 'all' ? ALL_STATUS_TABS : UPCOMING_STATUS_TABS}
            value={statusFilter || 'all'}
            counts={leaveStatusCounts}
            onChange={id => setStatusFilter(id === 'all' ? '' : id)}
          />
        </div>

        {tab === 'upcoming' ? (
          <div className="bg-surface rounded-lg border border-divider overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full" style={{ minWidth: 640 }}>
                <thead>
                  <tr className="bg-surface-elevated border-b border-divider">
                    <th className={`${MONEY_TH} text-left`}>
                      <TextHeaderFilter label="Employee" value={employeeCol} onChange={setEmployeeCol} placeholder="Employee…" />
                    </th>
                    <th style={{ width: 130 }} className={`${MONEY_TH} text-left`}>
                      <StatusHeaderFilter
                        label="Type"
                        options={upcomingLeaveTypeOptions}
                        selected={leaveTypeFilter ? [leaveTypeFilter] : []}
                        onChange={next => setLeaveTypeFilter(next[next.length - 1] ?? '')}
                      />
                    </th>
                    <th style={{ width: 100 }} className={`${MONEY_TH} text-left`}>From</th>
                    <th style={{ width: 100 }} className={`${MONEY_TH} text-left`}>To</th>
                    <th style={{ width: 60 }} className={`${MONEY_TH} text-right`}>Days</th>
                    <th style={{ width: 90 }} className={`${MONEY_TH} text-left`}>Back</th>
                    <th style={{ width: 90 }} className={`${MONEY_TH} text-left`}>Status</th>
                  </tr>
                </thead>
                <tbody>
                  {upcomingLoading ? (
                    <tr><td colSpan={7} className="py-12 text-center text-[12px] text-text-disabled">Loading…</td></tr>
                  ) : upcomingView.length === 0 ? (
                    <tr>
                      <td colSpan={7} className="py-12 text-center text-[13px] text-text-secondary">
                        {upcoming.length === 0
                          ? `No leave in ${monthLabel(leaveMonth)}`
                          : 'No leave matches your filters.'}
                      </td>
                    </tr>
                  ) : (
                    upcomingView.map(row => {
                      const badge = STATUS_BADGES[row.status] ?? STATUS_BADGES.cancelled
                      const name = row.employees ? `${row.employees.name} ${row.employees.surname}` : 'Unknown'
                      return (
                        <tr key={row.id} className="border-b border-divider last:border-0 hover:bg-background">
                          <td className={MONEY_TD}>
                            <Link href={`/dashboard/employees/${row.employee_id}?tab=leave`} className="font-medium text-text-primary hover:text-primary hover:underline">
                              {name}
                            </Link>
                          </td>
                          <td className={`${MONEY_TD} text-text-secondary capitalize`}>
                            {row.leave_type.replace(/_/g, ' ')}
                          </td>
                          <td className={`${MONEY_TD} text-text-secondary whitespace-nowrap`}>{formatDate(row.start_date)}</td>
                          <td className={`${MONEY_TD} text-text-secondary whitespace-nowrap`}>{formatDate(row.end_date)}</td>
                          <td className={`${MONEY_TD} text-right tabular-nums text-text-secondary`}>{row.total_days ?? '—'}</td>
                          <td className={`${MONEY_TD} text-text-secondary whitespace-nowrap`}>{returnToWorkLabel(row.end_date)}</td>
                          <td className={MONEY_TD}>
                            <span className={`px-1.5 py-0.5 rounded text-[10px] font-medium ${badge.cls}`}>
                              {badge.label}
                            </span>
                          </td>
                        </tr>
                      )
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>
        ) : (
          <div className="bg-surface rounded-lg border border-divider overflow-hidden">
            {loading ? (
              <p className="py-12 text-center text-[12px] text-text-disabled">Loading…</p>
            ) : filtered.length === 0 ? (
              <div className="py-12 text-center">
                <span className="material-icons text-[40px] text-text-disabled block mb-2">event_available</span>
                <p className="text-[13px] text-text-secondary">
                  {tab === 'pending'
                    ? (pendingCount === 0
                      ? 'No pending leave requests'
                      : pendingInMonth.length === 0
                        ? `No pending leave in ${monthLabel(leaveMonth)}`
                        : 'No leave matches your filters.')
                    : 'No leave requests match your filters'}
                </p>
              </div>
            ) : (
              <ResponsiveDataView
                table={
                  <table className="w-full" style={{ minWidth: 640 }}>
                    <thead>
                      <tr className="bg-surface-elevated border-b border-divider">
                        <th className={`${MONEY_TH} text-left`}>
                          <TextHeaderFilter label="Employee" value={employeeCol} onChange={setEmployeeCol} placeholder="Employee…" />
                        </th>
                        <th style={{ width: 130 }} className={`${MONEY_TH} text-left`}>
                          <StatusHeaderFilter
                            label="Type"
                            options={leaveTypeOptions}
                            selected={leaveTypeFilter ? [leaveTypeFilter] : []}
                            onChange={next => setLeaveTypeFilter(next[next.length - 1] ?? '')}
                          />
                        </th>
                        <th style={{ width: 160 }} className={`${MONEY_TH} text-left`}>Dates</th>
                        <th style={{ width: 60 }} className={`${MONEY_TH} text-right`}>Days</th>
                        <th style={{ width: 90 }} className={`${MONEY_TH} text-left`}>Status</th>
                        <th style={{ width: 150 }} className={`${MONEY_TH} text-right`}>Actions</th>
                      </tr>
                    </thead>
                    <tbody>
                      {filtered.map(req => {
                        const emp = req.employees as {
                          name: string
                          surname: string
                          employee_number: string | null
                          paid_leave_balance?: number | null
                          sick_leave_balance?: number | null
                        } | undefined
                        const badge = STATUS_BADGES[req.status] ?? STATUS_BADGES.cancelled
                        const empName = emp ? `${emp.name} ${emp.surname}` : 'Unknown'
                        const balanceKey = `${req.employee_id}:${req.leave_type}`
                        const hrBal = hrBalances?.get(lbKey(req.employee_id, req.leave_type))
                        const used = hrBal ? hrBal.used : (usedByKey[balanceKey] ?? 0)
                        const annual = getCompanyAnnualDays(req.leave_type, leaveSettings)
                        const remaining = hrBal ? hrBal.remaining : Math.max(0, annual - used)

                        return (
                          <tr key={req.id} className="border-b border-divider last:border-0 hover:bg-background">
                            <td className={MONEY_TD}>
                              <Link href={`/dashboard/employees/${req.employee_id}?tab=leave`} className="font-medium text-text-primary hover:text-primary hover:underline">
                                {empName}
                              </Link>
                              {req.reason && (
                                <p className="text-[11px] text-text-secondary mt-0.5 truncate max-w-[220px]" title={req.reason}>
                                  {req.reason}
                                </p>
                              )}
                            </td>
                            <td className={`${MONEY_TD} text-text-secondary capitalize`}>
                              {req.leave_type.replace(/_/g, ' ')}
                              {req.status === 'pending' && (
                                <p className={`text-[11px] mt-0.5 ${
                                  remaining <= 0 ? 'text-error' : remaining <= 3 ? 'text-warning' : 'text-success'
                                }`}>
                                  {remaining} days remaining
                                </p>
                              )}
                            </td>
                            <td className={`${MONEY_TD} text-text-secondary whitespace-nowrap`}>
                              {formatDate(req.start_date)} – {formatDate(req.end_date)}
                            </td>
                            <td className={`${MONEY_TD} text-right tabular-nums text-text-secondary`}>{req.total_days}</td>
                            <td className={MONEY_TD}>
                              <span className={`px-1.5 py-0.5 rounded text-[10px] font-medium ${badge.cls}`}>
                                {badge.label}
                              </span>
                            </td>
                            <td className={`${MONEY_TD} text-right`}>
                              {req.status === 'pending' ? (
                                <div className="inline-flex gap-1.5">
                                  <button
                                    type="button"
                                    onClick={() => openDecide(req.id, 'declined', empName)}
                                    disabled={actionLoading === req.id}
                                    className="h-7 px-2 rounded-md text-[11px] font-medium bg-error-dark text-error hover:bg-red-100 disabled:opacity-50"
                                  >
                                    Decline
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => openDecide(req.id, 'approved', empName)}
                                    disabled={actionLoading === req.id}
                                    className="h-7 px-2 rounded-md text-[11px] font-medium bg-success-dark text-success hover:bg-green-100 disabled:opacity-50"
                                  >
                                    Approve
                                  </button>
                                </div>
                              ) : (
                                <span className="text-text-disabled">—</span>
                              )}
                            </td>
                          </tr>
                        )
                      })}
                    </tbody>
                  </table>
                }
                mobile={
                  <>
                    {filtered.map(req => {
                      const emp = req.employees as {
                        name: string
                        surname: string
                        employee_number: string | null
                        paid_leave_balance?: number | null
                        sick_leave_balance?: number | null
                      } | undefined
                      const badge = STATUS_BADGES[req.status] ?? STATUS_BADGES.cancelled
                      const empName = emp ? `${emp.name} ${emp.surname}` : 'Unknown'
                      const balanceKey = `${req.employee_id}:${req.leave_type}`
                      const hrBal = hrBalances?.get(lbKey(req.employee_id, req.leave_type))
                      const used = hrBal ? hrBal.used : (usedByKey[balanceKey] ?? 0)
                      const annual = getCompanyAnnualDays(req.leave_type, leaveSettings)
                      const remaining = hrBal ? hrBal.remaining : Math.max(0, annual - used)
                      return (
                        <DataCard key={req.id}>
                          <div className="flex items-start justify-between gap-2">
                            <div className="min-w-0">
                              <DataCardTitle>
                                <Link href={`/dashboard/employees/${req.employee_id}?tab=leave`} className="hover:underline">
                                  {empName}
                                </Link>
                              </DataCardTitle>
                              <DataCardMeta>{req.leave_type.replace(/_/g, ' ')} · {req.total_days} day{req.total_days !== 1 ? 's' : ''}</DataCardMeta>
                            </div>
                            <span className={`px-2 py-0.5 rounded-pill text-[11px] font-medium shrink-0 ${badge.cls}`}>
                              {badge.label}
                            </span>
                          </div>
                          <DataCardRow
                            label="Dates"
                            value={`${formatDate(req.start_date)} – ${formatDate(req.end_date)}`}
                          />
                          {req.status === 'pending' && (
                            <DataCardRow label="Remaining" value={`${remaining} days`} />
                          )}
                          {req.status === 'pending' && (
                            <div className="flex gap-2 mt-3">
                              <button
                                type="button"
                                onClick={() => openDecide(req.id, 'declined', empName)}
                                disabled={actionLoading === req.id}
                                className="flex-1 h-11 rounded-md text-[13px] font-medium bg-error-dark text-error disabled:opacity-50"
                              >
                                Decline
                              </button>
                              <button
                                type="button"
                                onClick={() => openDecide(req.id, 'approved', empName)}
                                disabled={actionLoading === req.id}
                                className="flex-1 h-11 rounded-md text-[13px] font-medium bg-success-dark text-success disabled:opacity-50"
                              >
                                Approve
                              </button>
                            </div>
                          )}
                        </DataCard>
                      )
                    })}
                  </>
                }
              />
            )}
          </div>
        )}
      </div>

      <ModalShell
        open={Boolean(noteModal)}
        onClose={() => setNoteModal(null)}
        title={noteModal ? `${noteModal.decision === 'approved' ? 'Approve' : 'Decline'} leave` : undefined}
        footer={
          noteModal ? (
            <>
              <button
                type="button"
                onClick={() => setNoteModal(null)}
                className="btn-outlined h-11 px-4 text-[13px]"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => void confirmDecide()}
                disabled={actionLoading === noteModal.requestId}
                className={`h-11 px-4 text-[13px] rounded-sm font-medium text-white disabled:opacity-50 ${
                  noteModal.decision === 'approved' ? 'bg-success hover:opacity-90' : 'bg-error hover:opacity-90'
                }`}
              >
                {actionLoading === noteModal.requestId
                  ? 'Saving…'
                  : noteModal.decision === 'approved'
                    ? 'Approve'
                    : 'Decline'}
              </button>
            </>
          ) : null
        }
      >
        {noteModal && (
          <>
            <p className="text-[13px] text-text-secondary mb-3">
              {noteModal.employeeName} — optional note for the decision record.
            </p>
            <textarea
              value={decisionNote}
              onChange={e => setDecisionNote(e.target.value)}
              rows={3}
              placeholder="Decision note (optional)"
              className="dark-entry w-full resize-none"
              autoFocus
            />
          </>
        )}
      </ModalShell>
    </div>
  )
}
