'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { useRouter } from 'next/navigation'
import Link from 'next/link'
import { createClient } from '@/lib/supabase/client'
import { resolveCurrentMember } from '@/lib/supabase/resolve-company'
import { useDashboardBootstrap } from '@/components/DashboardBootstrapContext'
import { type QueuedPunch, getQueue, enqueue, shouldQueuePunchFailure, isSessionAuthError, SESSION_ENDED_MESSAGE } from '@/lib/punch-queue'
import { flushQueuedPunchesFor } from '@/lib/punch-replay'
import { flushClockTrail, logClockStep, type ClockStep } from '@/lib/clock-trail'
import { FinishTimeCard, LateArrivalCard, ReminderSetupBar, StillWorkingCard, ensureClockReminders } from '@/components/attendance/ClockReminders'
import { DailyCheckPrompt } from '@/components/forms/DailyCheckPrompt'
import {
  loadCompanyWorkspace,
  loadEmployeeWorkspace,
  moduleFlagsForCompany,
  isPendingMembership,
  type CompanyWorkspace,
  type EmployeeWorkspace,
} from '@/lib/employee-workspace'
import { parseOverviewBundle } from '@/lib/employee-overview-bundle'
import { countUnreadAppNotifications, mapAppNotification, parseNotificationsRpcJson } from '@/lib/notification-feed'
import { ALL_MODULES_ENABLED, type EmployeeModuleFlags } from '@/lib/company-modules'
import { listAssignedBranchIds } from '@/lib/employee-branches'
import {
  getBranchGeofenceStatus,
  validateBranchClockIn,
  branchSignInRadiusMeters,
  employeeMustUseBranchGeofence,
  haversineMeters,
  type BranchRow,
  type BranchGeofenceStatus,
} from '@/lib/branch-geofence'
import {
  reverseGeocodeRequired,
  looksLikeCoordinates,
  requestDeviceCoordinatesFromGesture,
  locationPermission,
  locationProblemText,
  type DeviceLocationResult,
} from '@/lib/geo-location'
import { PwaInstallButton } from '@/components/PwaInstallButton'
import { ManualTimesheetForm } from '@/components/attendance/ManualTimesheetForm'
import { loadClockPack, saveClockPack } from '@/lib/offline/clock-pack'
import { networkLooksDown } from '@/lib/offline/meta'
import { localISODate } from '@/lib/utils'
import { toLocalDateStr } from '@/lib/punch-session'

// ── Interfaces ─────────────────────────────────────────────────────────────
interface LastPunch {
  id: string
  type: 'in' | 'out'
  date_time: string
  job_id: string | null
  notes: string | null
}

interface Job {
  id: string
  title: string
  status: string | null
  site_id: string | null
  site_radius_mode: boolean | null
  site_radius_meters: number | null
  scheduled_start?: string | null
  scheduled_end?: string | null
  job_code?: string | null
  priority?: string | null
}

interface OverviewShift {
  id: string
  title: string
  start_time: string
  end_time: string | null
  location: string | null
  linked_job_id: string | null
  attendance_responses: Record<string, string> | null
}

interface LeaveRequest {
  id: string
  leave_type: string
  start_date: string
  end_date: string
  status: string
}

interface Incident {
  id: string
  title: string | null
  description: string | null
  severity: string | null
  status: string | null
  occurred_at: string | null
  created_at: string
}

interface PATask {
  id: string
  title: string
  priority: string
  status: string
  due_at: string | null
}

interface ColleagueOnLeave {
  employee_id: string
  leave_type: string
  end_date: string
  employees: { name: string; surname: string }
}

interface RecentPunchRow {
  id: string
  type: string
  date_time: string
}

interface DailyAbsenceRow {
  reason?: string
  note?: string | null
  date?: string
}

interface WorkTeam {
  id: string
  name: string
  description: string | null
  member_ids: string[] | null
  is_active?: boolean | null
}

// ── Helpers ────────────────────────────────────────────────────────────────
function fmtElapsed(ms: number): string {
  const hrs  = Math.floor(ms / 3600000)
  const mins = Math.floor((ms % 3600000) / 60000)
  const secs = Math.floor((ms % 60000) / 1000)
  return `${String(hrs).padStart(2,'0')}:${String(mins).padStart(2,'0')}:${String(secs).padStart(2,'0')}`
}

function fmtDate(iso: string): string {
  return new Date(iso).toLocaleDateString('en-ZA', { day: '2-digit', month: 'short', year: 'numeric' })
}

function fmtTime(iso: string): string {
  return new Date(iso).toLocaleTimeString('en-ZA', { hour: '2-digit', minute: '2-digit' })
}

function fmtLeaveType(raw: string): string {
  return raw.replace(/_/g, ' ').replace(/\b\w/g, c => c.toUpperCase())
}

function fmtAbsenceReason(raw: string): string {
  const map: Record<string, string> = {
    sick: 'Sick',
    personal: 'Personal',
    emergency: 'Emergency',
    other: 'Other',
  }
  return map[raw] ?? fmtLeaveType(raw)
}

function isoDateOffset(days: number): string {
  const d = new Date()
  d.setDate(d.getDate() + days)
  return localISODate(d)
}

const PRIORITY_CLASSES: Record<string, string> = {
  low:    'bg-surface-elevated text-text-secondary border border-divider',
  medium: 'bg-primary/10 text-primary',
  high:   'bg-warning/10 text-warning',
  urgent: 'bg-error/10 text-error',
}

const STATUS_STYLES: Record<string, string> = {
  scheduled:    'bg-primary/10 text-primary',
  open:         'bg-primary/10 text-primary',
  in_progress:  'bg-warning/10 text-warning',
  completed:    'bg-success/10 text-success',
  cancelled:    'bg-surface-elevated text-text-secondary',
}

function jobDateKey(iso: string | null | undefined): string | null {
  if (!iso) return null
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return iso.slice(0, 10)
  return toLocalDateStr(d)
}

/** Assigned/active work that belongs on today's dashboard. */
function jobIsForToday(job: Job, today: string): boolean {
  const status = (job.status ?? '').toLowerCase()
  if (status === 'completed' || status === 'cancelled') return false
  const start = jobDateKey(job.scheduled_start)
  const end = jobDateKey(job.scheduled_end) ?? start
  if (start && end) return start <= today && end >= today
  if (start) return start === today
  return status === 'in_progress'
}

function addDaysIso(baseIso: string, days: number): string {
  const d = new Date(baseIso + 'T12:00:00')
  d.setDate(d.getDate() + days)
  return toLocalDateStr(d)
}

function fmtShiftTime(iso: string): string {
  return new Date(iso).toLocaleTimeString('en-ZA', { hour: '2-digit', minute: '2-digit', hour12: false })
}

const ABSENCE_REASONS = ['sick', 'personal', 'emergency', 'other']

/** Normalize PostgREST/json RPC payloads to arrays (RETURNS json may vary). */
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

// ── Component ──────────────────────────────────────────────────────────────
/** How long a phone position stays good enough for a clock-in or clock-out. */
const LOCATION_FRESH_MS = 5 * 60_000
/** On Clock In/Out after location was already not found: wait this long, then clock without it. */
const LOCATION_RETRY_WAIT_MS = 8_000

export default function EmployeeOverviewPage() {
  const router = useRouter()
  const bootstrap = useDashboardBootstrap()

  const [loading, setLoading]           = useState(true)
  const [initError, setInitError]       = useState(false)
  const [workingOffline, setWorkingOffline] = useState(false)
  const [offlineNeedsVisit, setOfflineNeedsVisit] = useState(false)
  const [hasMissedSignOut, setHasMissedSignOut] = useState(false)

  const [companyWs, setCompanyWs]   = useState<CompanyWorkspace | null>(null)
  const [modules, setModules]       = useState<EmployeeModuleFlags>(ALL_MODULES_ENABLED)
  const [isPending, setIsPending]   = useState(false)
  const [greetingName, setGreetingName] = useState('')

  // Clock state
  const [lastPunch,      setLastPunch]      = useState<LastPunch | null>(null)
  const [isClockedIn,    setIsClockedIn]    = useState(false)
  const [elapsedMs,      setElapsedMs]      = useState(0)
  const [showClockModal, setShowClockModal] = useState(false)
  const [showManualTimesheet, setShowManualTimesheet] = useState(false)
  const [clockNote,      setClockNote]      = useState('')
  const [clockJobId,     setClockJobId]     = useState<string | null>(null)
  const [geoLat,         setGeoLat]         = useState<number | null>(null)
  const [geoLng,         setGeoLng]         = useState<number | null>(null)
  const [geoAddress,     setGeoAddress]     = useState<string | null>(null)
  const [geofenceData,   setGeofenceData]   = useState<{
    latitude: number
    longitude: number
    radius_meters: number
  } | null>(null)
  const [clockLoading,   setClockLoading]   = useState(false)
  const clockInFlightRef = useRef(false)
  const [clockError,     setClockError]     = useState<string | null>(null)
  const [locationSearching, setLocationSearching] = useState(false)
  const [locationProblem, setLocationProblem] = useState<string | null>(null)
  /** Before any place is known: has the phone allowed location (read on opening), is it off, or not found? */
  const [locationState, setLocationState] = useState<'unknown' | 'needs_tap' | 'off' | 'not_found'>('unknown')
  /** Latest warmLocation for the "back on the screen" listener. */
  const warmLocationRef = useRef<() => Promise<void>>(async () => {})

  // Branch geofence
  const [branchStatus, setBranchStatus] = useState<BranchGeofenceStatus | null>(null)
  const [liveLat, setLiveLat] = useState<number | null>(null)
  const [liveLng, setLiveLng] = useState<number | null>(null)

  // Absence
  const [isOnLeave, setIsOnLeave] = useState(false)
  const [isAbsentToday, setIsAbsentToday] = useState(false)
  const [absenceReasonLabel, setAbsenceReasonLabel] = useState('')
  const [showAbsenceModal,  setShowAbsenceModal]  = useState(false)
  const [absenceDate,       setAbsenceDate]       = useState('')
  const [absenceReason,     setAbsenceReason]     = useState('sick')
  const [absenceNote,       setAbsenceNote]       = useState('')
  const [absenceSubmitting, setAbsenceSubmitting] = useState(false)
  const [absenceError,      setAbsenceError]      = useState<string | null>(null)
  const [absenceSuccess,    setAbsenceSuccess]    = useState(false)

  // Data
  const [jobs,          setJobs]          = useState<Job[]>([])
  const [leaveRequests, setLeaveRequests] = useState<LeaveRequest[]>([])
  const [incidents,     setIncidents]     = useState<Incident[]>([])
  const [paTasks,       setPATasks]       = useState<PATask[]>([])
  const [colleagues,    setColleagues]    = useState<ColleagueOnLeave[]>([])
  const [punchesToday,  setPunchesToday]  = useState(0)
  const [recentPunches, setRecentPunches] = useState<RecentPunchRow[]>([])
  const [pendingPunches, setPendingPunches] = useState<QueuedPunch[]>([])
  const [notificationCount, setNotificationCount] = useState(0)
  const [myTeams, setMyTeams] = useState<WorkTeam[]>([])
  const [todayShifts, setTodayShifts] = useState<OverviewShift[]>([])

  const baseElapsedRef  = useRef<number>(0)
  const clockInTimeRef  = useRef<string | null>(null)
  const empIdRef        = useRef<string | null>(null)
  const companyIdRef    = useRef<string | null>(null)
  const tokRef          = useRef<string | null>(null)
  // Clock reminders: who this is (refs are filled in while the page loads), and what a reminder tap asked for.
  const workerIds = useCallback(() => ({ companyId: companyIdRef.current, employeeId: empIdRef.current, token: tokRef.current }), [])
  const [reminderAction, setReminderAction] = useState<string | null>(null)
  const tickerRef       = useRef<ReturnType<typeof setInterval> | null>(null)
  const employeeBranchRef = useRef<string | null>(null)
  const employeeBranchIdRef = useRef<string | null>(null)
  const employeeBranchIdsRef = useRef<string[]>([])
  const dispatchSettingsRef = useRef<CompanyWorkspace['dispatch_settings']>({})
  const branchesRef = useRef<BranchRow[]>([])
  const enforceGeofenceRef = useRef(true)
  const coordsRef = useRef<{ latitude: number; longitude: number; at: number } | null>(null)
  const locationReadRef = useRef<Promise<DeviceLocationResult> | null>(null)
  const realtimeCleanupRef = useRef<(() => void) | null>(null)
  const isPendingRef = useRef(false)
  const attendanceRef = useRef(true)

  useEffect(() => {
    void init()
    return () => {
      realtimeCleanupRef.current?.()
      realtimeCleanupRef.current = null
    }
  }, [])

  useEffect(() => {
    setPendingPunches(getQueue())
    const handleOnline = () => { syncQueue(); void syncClockTrail() }
    // Back on the screen after a while: refresh the position (only when the phone already allows it).
    const handleVisible = () => { if (document.visibilityState === 'visible') void warmLocationRef.current() }
    window.addEventListener('online', handleOnline)
    document.addEventListener('visibilitychange', handleVisible)
    return () => {
      window.removeEventListener('online', handleOnline)
      document.removeEventListener('visibilitychange', handleVisible)
    }
  }, [])

  useEffect(() => {
    if (isClockedIn && clockInTimeRef.current) {
      tickerRef.current = setInterval(() => {
        setElapsedMs(baseElapsedRef.current + (Date.now() - new Date(clockInTimeRef.current!).getTime()))
      }, 1000)
    } else {
      if (tickerRef.current) clearInterval(tickerRef.current)
    }
    return () => { if (tickerRef.current) clearInterval(tickerRef.current) }
  }, [isClockedIn])

  // ── Apply last punch to clock state ────────────────────────────────────
  function applyLastPunch(lp: LastPunch | null, todayStr: string) {
    setLastPunch(lp)
    if (lp?.type === 'in' && typeof lp.date_time === 'string' && lp.date_time.length > 0) {
      setIsClockedIn(true)
      clockInTimeRef.current = lp.date_time
      baseElapsedRef.current = 0
      setElapsedMs(Date.now() - new Date(lp.date_time).getTime())
      const punchDate = lp.date_time.split('T')[0]
      setHasMissedSignOut(punchDate < todayStr)
    } else {
      setIsClockedIn(false)
      clockInTimeRef.current = null
      baseElapsedRef.current = 0
      setElapsedMs(0)
      setHasMissedSignOut(false)
    }
    if (!isPendingRef.current) writeClockPack(lp)
  }

  async function reloadLastPunch() {
    const empId = empIdRef.current
    if (!empId) return
    const supabase = createClient()
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const { data } = await (supabase.rpc as any)('employee_get_last_punch', {
      p_employee_id: empId,
      p_session_token: tokRef.current,
    })
    applyLastPunch((data as LastPunch | null) ?? null, localISODate())
  }

  /** After clock in/out: reconcile punch UI only — do not re-fetch the whole dashboard. */
  async function refreshPunchStateAfterClock() {
    const empId = empIdRef.current
    const compId = companyIdRef.current
    if (!empId || !compId) return
    const supabase = createClient()
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const rpc = (fn: string, args: Record<string, unknown>) => (supabase.rpc as any)(fn, args)
    const todayStr = localISODate()
    const weekFrom = isoDateOffset(-7)
    const tok = tokRef.current

    try {
      const [lastPunchRes, punchesTodayRes, punchesWeekRes] = await Promise.all([
        rpc('employee_get_last_punch', { p_employee_id: empId, p_session_token: tok }),
        rpc('employee_get_my_punches', {
          p_company_id: compId,
          p_employee_id: empId,
          p_from: todayStr,
          p_to: todayStr,
          p_session_token: tok,
        }),
        rpc('employee_get_my_punches', {
          p_company_id: compId,
          p_employee_id: empId,
          p_from: weekFrom,
          p_to: todayStr,
          p_session_token: tok,
        }),
      ])
      applyLastPunch((lastPunchRes.data as LastPunch | null) ?? null, todayStr)
      setPunchesToday(asRpcArray(punchesTodayRes.data).length)
      const weekPunches = asRpcArray<RecentPunchRow>(punchesWeekRes.data)
        .filter(p => typeof p.date_time === 'string' && p.date_time.length > 0)
        .slice()
        .sort((a, b) => b.date_time.localeCompare(a.date_time))
      setRecentPunches(weekPunches)
    } catch (e) {
      console.error('[Dashboard] punch refresh failed:', e)
    }
  }

  async function refreshMembership() {
    const empId = empIdRef.current
    if (!empId) return
    const supabase = createClient()
    const emp = await loadEmployeeWorkspace(supabase, empId)
    if (!emp) return
    employeeBranchRef.current = emp.branch
    enforceGeofenceRef.current = emp.enforce_branch_geofence !== false
    rememberBranches(emp.branch_id, employeeBranchIdsRef.current)
    const pending = isPendingMembership(emp)
    const wasPending = isPendingRef.current
    isPendingRef.current = pending
    setIsPending(pending)
    if (wasPending && !pending) {
      void init({ soft: true })
    }
  }

  function subscribeRealtime(companyId: string, employeeId: string) {
    realtimeCleanupRef.current?.()
    const supabase = createClient()
    const punchChannel = supabase
      .channel(`emp-overview-punches-${companyId}`)
      .on(
        'postgres_changes',
        {
          event: '*',
          schema: 'public',
          table: 'time_punches',
          filter: `company_id=eq.${companyId}`,
        },
        () => { void reloadLastPunch() },
      )
      .subscribe()

    const empChannel = supabase
      .channel(`emp-overview-member-${employeeId}`)
      .on(
        'postgres_changes',
        {
          event: '*',
          schema: 'public',
          table: 'employees',
          filter: `id=eq.${employeeId}`,
        },
        () => { void refreshMembership() },
      )
      .subscribe()

    realtimeCleanupRef.current = () => {
      supabase.removeChannel(punchChannel)
      supabase.removeChannel(empChannel)
    }
  }

  function rememberBranches(homeId: string | null | undefined, assignedIds: string[]) {
    employeeBranchIdRef.current = homeId ?? null
    const ids = [...new Set([...(homeId ? [homeId] : []), ...assignedIds])]
    employeeBranchIdsRef.current = ids
  }

  function writeClockPack(last: LastPunch | null) {
    const empId = empIdRef.current
    const compId = companyIdRef.current
    if (!empId || !compId) return
    saveClockPack({
      employeeId: empId,
      companyId: compId,
      attendance: attendanceRef.current,
      enforceGeofence: enforceGeofenceRef.current,
      branchName: employeeBranchRef.current,
      branchId: employeeBranchIdRef.current,
      branchIds: employeeBranchIdsRef.current,
      branches: branchesRef.current,
      dispatchSettings: dispatchSettingsRef.current ?? {},
      lastPunch: last,
    })
  }

  function punchFromQueue(employeeId: string, cached: LastPunch | null): LastPunch | null {
    const queued = getQueue()
      .filter(p => p.employee_id === employeeId)
      .sort((a, b) => b.date_time.localeCompare(a.date_time))[0]
    if (!queued) return cached
    if (cached?.date_time && cached.date_time >= queued.date_time) return cached
    return {
      id: `queued-${queued.idempotency_key}`,
      type: queued.type,
      date_time: queued.date_time,
      job_id: queued.job_id,
      notes: queued.notes,
    }
  }

  function restoreOfflineClock(employeeId: string, companyId: string): boolean {
    const pack = loadClockPack(employeeId, companyId)
    if (!pack?.attendance) return false
    enforceGeofenceRef.current = pack.enforceGeofence
    employeeBranchRef.current = pack.branchName
    employeeBranchIdRef.current = pack.branchId
    employeeBranchIdsRef.current = pack.branchIds
    branchesRef.current = pack.branches
    dispatchSettingsRef.current = pack.dispatchSettings ?? {}
    attendanceRef.current = true
    setModules({
      attendance: true,
      leave: false,
      jobs: false,
      scheduling: false,
      incidents: false,
      myPa: false,
      paperless: false,
      payroll: false,
      contractors: false,
      messaging: false,
    })
    isPendingRef.current = false
    setIsPending(false)
    applyLastPunch(punchFromQueue(employeeId, pack.lastPunch), localISODate())
    setWorkingOffline(true)
    setOfflineNeedsVisit(false)
    setInitError(false)
    return true
  }

  function refreshBranchStatus(lat: number | null, lng: number | null) {
    const status = getBranchGeofenceStatus({
      enforce: employeeMustUseBranchGeofence(dispatchSettingsRef.current, enforceGeofenceRef.current),
      employeeBranch: employeeBranchRef.current,
      employeeBranchId: employeeBranchIdRef.current,
      branchIds: employeeBranchIdsRef.current,
      settings: dispatchSettingsRef.current,
      branches: branchesRef.current,
      radiusMeters: branchSignInRadiusMeters(dispatchSettingsRef.current),
      latitude: lat,
      longitude: lng,
    })
    setBranchStatus(status)
  }

  function applyDeviceCoordinates(latitude: number, longitude: number) {
    coordsRef.current = { latitude, longitude, at: Date.now() }
    setLiveLat(latitude)
    setLiveLng(longitude)
    setGeoLat(latitude)
    setGeoLng(longitude)
    setLocationProblem(null)
    refreshBranchStatus(latitude, longitude)
    void reverseGeocodeRequired(latitude, longitude, { maxAttempts: 1 }).then(name => {
      if (name) setGeoAddress(name)
    })
  }

  function noteLocationFailure(result: DeviceLocationResult) {
    if (result.ok) return
    if (coordsRef.current) {
      refreshBranchStatus(coordsRef.current.latitude, coordsRef.current.longitude)
    }
  }

  /**
   * A position read in the last 5 minutes. Older ones are not reused for a clock: someone who clocked in at the yard
   * and kept the app open must not have their clock-out stamped with the yard's position.
   */
  function freshCoords() {
    const c = coordsRef.current
    return c && Date.now() - c.at < LOCATION_FRESH_MS ? c : null
  }

  /** Start from a tap. A second call shares the in-flight read so one failure cannot wipe a fix. */
  function beginLocationRead() {
    const cached = coordsRef.current
    if (cached && Date.now() - cached.at < 20_000) {
      return Promise.resolve({
        ok: true as const,
        latitude: cached.latitude,
        longitude: cached.longitude,
      })
    }
    if (locationReadRef.current) return locationReadRef.current
    let pending!: Promise<DeviceLocationResult>
    pending = requestDeviceCoordinatesFromGesture().then(result => {
      if (result.ok) applyDeviceCoordinates(result.latitude, result.longitude)
      else noteLocationFailure(result)
      return result
    }).finally(() => {
      if (locationReadRef.current === pending) locationReadRef.current = null
    })
    locationReadRef.current = pending
    return pending
  }

  function allowLocation() {
    const read = beginLocationRead()
    setLocationSearching(true)
    setLocationProblem(null)
    setClockError(null)
    void read.then(async result => {
      setLocationSearching(false)
      if (result.ok) {
        setLocationProblem(null)
        return
      }
      setLocationState(result.reason === 'denied' || result.reason === 'unsupported' ? 'off' : 'not_found')
      setLocationProblem(locationProblemText(result.reason, isClockedIn ? 'out' : 'in'))
    })
  }

  /**
   * On opening: if the phone already allows location for KaiSync, read it now (no prompt), so the card shows
   * the place before Clock In. Otherwise say plainly that it is shared on Clock In, or that it is off.
   */
  async function warmLocation() {
    if (freshCoords()) return
    const permission = await locationPermission()
    if (permission === 'denied') { setLocationState('off'); return }
    if (permission !== 'granted') { setLocationState('needs_tap'); return }
    setLocationSearching(true)
    const result = await beginLocationRead()
    setLocationSearching(false)
    if (!result.ok) setLocationState(result.reason === 'denied' || result.reason === 'unsupported' ? 'off' : 'not_found')
  }
  warmLocationRef.current = warmLocation


  /** Card / sheet words when no place name is known yet. Never "No signal" for location. */
  function locationLine(lat: number | null, lng: number | null): string {
    if (lat != null && lng != null) return `${lat.toFixed(5)}, ${lng.toFixed(5)}`
    if (locationState === 'off') return 'Location is off for KaiSync'
    if (locationState === 'not_found') return 'Location not found yet'
    return 'Location is shared when you clock in'
  }

  // ── Init ─────────────────────────────────────────────────────────────────
  async function init(options?: { soft?: boolean }) {
    if (!options?.soft) setLoading(true)
    setInitError(false)
    const supabase = createClient()

    const member = bootstrap.member ?? await resolveCurrentMember(supabase)
    if (!member) { setLoading(false); return }

    empIdRef.current     = member.employeeId
    companyIdRef.current = member.companyId

    const tok = member.sessionToken
      ?? (await supabase.auth.getSession()).data.session?.access_token
      ?? null
    tokRef.current = tok

    try {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const rpc = (fn: string, args: Record<string, unknown>) => (supabase.rpc as any)(fn, args)
      const todayStr = localISODate()

      // Prefer shared bootstrap workspaces; fall back to direct loads.
      let emp: EmployeeWorkspace | null = bootstrap.employeeWs
      let company: CompanyWorkspace | null = bootstrap.companyWs
      if (!emp || !company || emp.id !== member.employeeId || company.id !== member.companyId) {
        ;[emp, company] = await Promise.all([
          loadEmployeeWorkspace(supabase, member.employeeId),
          loadCompanyWorkspace(supabase, member.companyId),
        ])
      }
      setCompanyWs(company)
      const flags = moduleFlagsForCompany(company)
      attendanceRef.current = flags.attendance
      setModules(flags)
      if (emp?.name || emp?.surname) {
        setGreetingName([emp.name, emp.surname].filter(Boolean).join(' ').trim())
      }
      employeeBranchRef.current = emp?.branch ?? null
      enforceGeofenceRef.current = emp?.enforce_branch_geofence !== false
      // Fetched once per init, alongside the bundle rather than before it.
      // No await before it is consumed below, so a rejection is always observed.
      const assignedIdsPromise = listAssignedBranchIds(supabase, member.companyId, member.employeeId, tok)
      dispatchSettingsRef.current = company?.dispatch_settings ?? {}

      const pending = isPendingMembership(emp)
      isPendingRef.current = pending
      setIsPending(pending)

      if (!options?.soft) {
        subscribeRealtime(member.companyId, member.employeeId)
      }

      if (pending) {
        rememberBranches(emp?.branch_id, await assignedIdsPromise)
        branchesRef.current = []
        applyLastPunch(null, todayStr)
        setJobs([])
        setLeaveRequests([])
        setIncidents([])
        setPATasks([])
        setColleagues([])
        setPunchesToday(0)
        setRecentPunches([])
        setIsOnLeave(false)
        setIsAbsentToday(false)
        setAbsenceReasonLabel('')
        setNotificationCount(0)
        setMyTeams([])
        return
      }

      // One round-trip for home widgets (replaces ~11 parallel RPCs).
      const [{ data: bundleRaw, error: bundleErr }, assignedIds] = await Promise.all([
        rpc('employee_get_overview_bundle', {
          p_company_id: member.companyId,
          p_employee_id: member.employeeId,
          p_session_token: tok,
          p_include_jobs: flags.jobs,
          p_include_leave: flags.leave,
          p_include_attendance: flags.attendance,
          p_include_incidents: flags.incidents,
          p_include_my_pa: flags.myPa,
        }),
        assignedIdsPromise,
      ])
      rememberBranches(emp?.branch_id, assignedIds)
      if (bundleErr) throw bundleErr

      const bundle = parseOverviewBundle(bundleRaw)
      if (!bundle) throw new Error('Invalid overview bundle response')

      // Bundle may include fresher company/employee than bootstrap cache.
      if (bundle.company) {
        const fromBundle: CompanyWorkspace = {
          id: bundle.company.id,
          name: bundle.company.name,
          enabled_modules: bundle.company.enabled_modules ?? {},
          dispatch_settings: bundle.company.dispatch_settings ?? {},
        }
        setCompanyWs(fromBundle)
        dispatchSettingsRef.current = fromBundle.dispatch_settings ?? {}
        const bundleFlags = moduleFlagsForCompany(fromBundle)
        attendanceRef.current = bundleFlags.attendance
        setModules(bundleFlags)
      }
      if (bundle.employee) {
        employeeBranchRef.current = bundle.employee.branch ?? null
        enforceGeofenceRef.current = bundle.employee.enforce_branch_geofence !== false
        rememberBranches(bundle.employee.branch_id, assignedIds)
        const fromBundle = [bundle.employee.name, bundle.employee.surname].filter(Boolean).join(' ').trim()
        if (fromBundle) setGreetingName(fromBundle)
      }

      branchesRef.current = (bundle.branches as BranchRow[]) ?? []
      if (coordsRef.current) {
        refreshBranchStatus(coordsRef.current.latitude, coordsRef.current.longitude)
      }

      const shownLast = punchFromQueue(
        member.employeeId,
        (bundle.last_punch as LastPunch | null) ?? null,
      )
      applyLastPunch(shownLast, todayStr)
      setWorkingOffline(false)
      setOfflineNeedsVisit(false)
      setJobs(asRpcArray<Job>(bundle.jobs))
      setLeaveRequests(asRpcArray<LeaveRequest>(bundle.leave_requests))
      setIsOnLeave(bundle.is_on_leave === true)
      setIncidents(asRpcArray<Incident>(bundle.incidents))
      setPunchesToday(asRpcArray(bundle.punches_today).length)
      setNotificationCount(
        countUnreadAppNotifications(parseNotificationsRpcJson(bundle.notifications).map(mapAppNotification)),
      )
      setColleagues(asRpcArray<ColleagueOnLeave>(bundle.colleagues_on_leave))

      const weekPunches = asRpcArray<RecentPunchRow>(bundle.punches_week)
        .filter(p => typeof p.date_time === 'string' && p.date_time.length > 0)
        .slice()
        .sort((a, b) => b.date_time.localeCompare(a.date_time))
      setRecentPunches(weekPunches)

      const absences = asRpcArray<DailyAbsenceRow>(bundle.absences_today)
      const todayAbsence = absences.find(a => {
        const d = typeof a.date === 'string' ? a.date.slice(0, 10) : ''
        return !d || d === todayStr
      })
      if (todayAbsence) {
        setIsAbsentToday(true)
        setAbsenceReasonLabel(fmtAbsenceReason(todayAbsence.reason ?? 'other'))
      } else {
        setIsAbsentToday(false)
        setAbsenceReasonLabel('')
      }

      const allTasks = asRpcArray<PATask>(bundle.pa_tasks)
      const todayTasks = allTasks.filter(t =>
        t.status !== 'done' && t.status !== 'snoozed'
        && (!t.due_at || t.due_at.split('T')[0] === todayStr)
      )
      setPATasks(todayTasks)

      const teams = asRpcArray<WorkTeam>(bundle.work_teams).filter(t => {
        if (t.is_active === false) return false
        const ids = (t.member_ids ?? []).map(String)
        return ids.includes(member.employeeId)
      })
      setMyTeams(teams)

      const flagsForShifts = bundle.company
        ? moduleFlagsForCompany({
            id: bundle.company.id,
            name: bundle.company.name,
            enabled_modules: bundle.company.enabled_modules ?? {},
            dispatch_settings: bundle.company.dispatch_settings ?? {},
          })
        : flags
      if (flagsForShifts.scheduling) {
        const shiftTo = addDaysIso(todayStr, 7)
        const { data: shiftData } = await rpc('employee_get_calendar_events_for_worker', {
          p_company_id: member.companyId,
          p_employee_id: member.employeeId,
          p_from: todayStr,
          p_to: shiftTo,
          p_session_token: tokRef.current,
        })
        const shifts = asRpcArray<OverviewShift>(shiftData)
          .filter(s => typeof s.start_time === 'string' && s.start_time.length > 0)
          .sort((a, b) => a.start_time.localeCompare(b.start_time))
          .slice(0, 8)
        setTodayShifts(shifts)
      } else {
        setTodayShifts([])
      }
    } catch (e) {
      console.error('[Dashboard] init failed:', e)
      const message = e instanceof Error
        ? e.message
        : (e && typeof e === 'object' && 'message' in e ? String((e as { message: unknown }).message) : '')
      const empId = empIdRef.current
      const compId = companyIdRef.current
      if (networkLooksDown(message) && empId && compId && restoreOfflineClock(empId, compId)) {
        return
      }
      setOfflineNeedsVisit(networkLooksDown(message))
      setInitError(true)
    } finally {
      setLoading(false)
      syncQueue()
      void syncClockTrail()
      void warmLocation()
    }
  }

  const showClockCard = !isPending && modules.attendance
  const showWorkspace = !isPending

  // A tap on a clock reminder opens this page with ?clock=in|out|still|ask.
  useEffect(() => {
    const p = new URLSearchParams(window.location.search)
    const v = p.get('clock')
    if (!v) return
    setReminderAction(v)
    p.delete('clock')
    const q = p.toString()
    window.history.replaceState(null, '', window.location.pathname + (q ? `?${q}` : ''))
  }, [])
  // "Clock in" / "Clock out" from a reminder: open the clock once the page knows where things stand.
  useEffect(() => {
    if (!showClockCard) return
    if ((reminderAction === 'out' && isClockedIn) || (reminderAction === 'in' && !isClockedIn)) {
      setShowClockModal(true)
      setReminderAction(null)
    }
  }, [reminderAction, showClockCard, isClockedIn])

  // "Opened the app": which clock button was on the screen (HR sees it in Attendance → Needs attention).
  // Once when the page has loaded, and again when the app comes back to the front (at most every 10 minutes).
  const openedAtRef = useRef(0)
  useEffect(() => {
    if (loading) return
    const log = () => {
      const companyId = companyIdRef.current
      const employeeId = empIdRef.current
      if (!companyId || !employeeId || Date.now() - openedAtRef.current < 10 * 60_000) return
      openedAtRef.current = Date.now()
      void logClockStep(createClient(), { companyId, employeeId, sessionToken: tokRef.current }, 'opened', {
        employee_id: employeeId,
        button: showClockCard ? clockButtonLabel() : 'hidden',
        shown: showClockCard,
        clocked_in: isClockedIn,
        pending: isPending,
      })
    }
    log()
    const onVisible = () => { if (document.visibilityState === 'visible') log() }
    document.addEventListener('visibilitychange', onVisible)
    return () => document.removeEventListener('visibilitychange', onVisible)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loading, showClockCard, isClockedIn])

  function clockButtonLabel(): string {
    if (isClockedIn) return 'Clock Out'
    if (isOnLeave) return 'On Leave'
    if (isAbsentToday) return 'Absent Today'
    return 'Clock In'
  }

  // ── Clock modal ────────────────────────────────────────────────────────
  function openClockModal() {
    if (isPending) {
      window.alert('Clock in and other company features unlock once HR approves your account.')
      return
    }
    if (!modules.attendance) return

    // Block clock-IN when on leave / absent 
    if (!isClockedIn && isOnLeave) {
      window.alert('You are on approved leave today and cannot clock in.')
      return
    }
    if (!isClockedIn && isAbsentToday) {
      window.alert('You are marked absent today and cannot clock in.')
      return
    }

    // Clock reminders are required: the Clock button turns them on in the same tap (23 Dec 2026).
    void ensureClockReminders(workerIds)

    setClockError(null)
    setLocationProblem(null)
    setClockNote('')
    setClockJobId(null)
    if (!freshCoords()) {
      setGeoLat(null)
      setGeoLng(null)
      setGeoAddress(null)
    }
    setGeofenceData(null)
    setShowClockModal(true)

    if (!freshCoords()) {
      setLocationSearching(true)
      setBranchStatus(null)
      const read = beginLocationRead()
      void read.then(async result => {
        setLocationSearching(false)
        if (!result.ok) {
          setLocationState(result.reason === 'denied' || result.reason === 'unsupported' ? 'off' : 'not_found')
          setLocationProblem(locationProblemText(result.reason, isClockedIn ? 'out' : 'in'))
          return
        }
        setLocationProblem(null)
      })
    }
  }

  async function onJobSelect(jobId: string | null) {
    setClockJobId(jobId)
    setGeofenceData(null)
    if (!jobId) return
    const job = jobs.find(j => j.id === jobId)
    if (!job?.site_radius_mode || !job?.site_id) return
    const supabase = createClient()
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const { data } = await (supabase.rpc as any)('employee_get_job_geofence', {
      p_company_id:    companyIdRef.current,
      p_employee_id:   empIdRef.current,
      p_job_id:        jobId,
      p_session_token: tokRef.current,
    })
    if (data) {
      setGeofenceData(data as { latitude: number; longitude: number; radius_meters: number })
    }
  }

  function applyOptimisticPunch(type: 'in' | 'out', punchDateTime: string) {
    const optimistic: LastPunch = {
      id: `queued-${punchDateTime}`,
      type,
      date_time: punchDateTime,
      job_id: clockJobId || null,
      notes: clockNote || null,
    }
    applyLastPunch(optimistic, localISODate())
  }

  async function syncQueue() {
    const empId = empIdRef.current
    if (!empId || getQueue().length === 0) return
    // Only this worker's saved clock-ins, sent with this worker's sign-in.
    await flushQueuedPunchesFor(createClient(), empId, tokRef.current)
    setPendingPunches(getQueue())
  }

  /** Clock-in trail steps kept on this phone (no signal at the time) go up with the next sync. */
  async function syncClockTrail() {
    const empId = empIdRef.current
    if (!empId) return
    await flushClockTrail(createClient(), empId, tokRef.current)
  }

  async function submitClock() {
    // The clock time is when the worker tapped, not when the phone finished looking for a location.
    const tappedAt = new Date().toISOString()
    // Already looked and found nothing this visit: do not make them wait the full search again.
    const alreadyNotFound = locationState === 'not_found'
    const startFix = freshCoords()
    const locationRead = !startFix ? beginLocationRead() : null
    const empId  = empIdRef.current
    const compId = companyIdRef.current
    if (!empId || !compId) return
    if (clockInFlightRef.current || clockLoading) return
    clockInFlightRef.current = true
    setClockLoading(true)
    setClockError(null)

    // Clock-in trail (never blocks): record the tap first, so even an attempt that never finishes is visible.
    const trailSupabase = createClient()
    const trailWho = { companyId: compId, employeeId: empId, sessionToken: tokRef.current }
    const attemptId = crypto.randomUUID()
    const attemptType: 'in' | 'out' = isClockedIn ? 'out' : 'in'
    const trail = (step: ClockStep, meta: Record<string, unknown> = {}, err: string | null = null) =>
      void logClockStep(trailSupabase, trailWho, step, { attempt: attemptId, type: attemptType, ...meta }, err)
    trail('tap', { has_location: startFix != null, location_age_s: coordsRef.current ? Math.round((Date.now() - coordsRef.current.at) / 1000) : null })

    // Leave / absence hard-block on clock-IN submit (defence in depth)
    if (!isClockedIn && isOnLeave) {
      setClockError('You are on approved leave today and cannot clock in.')
      trail('blocked_leave')
      setClockLoading(false)
      clockInFlightRef.current = false
      return
    }
    if (!isClockedIn && isAbsentToday) {
      setClockError('You are marked absent today and cannot clock in.')
      trail('blocked_absent')
      setClockLoading(false)
      clockInFlightRef.current = false
      return
    }

    // Branch geofence hard-block on clock-IN
    // Only a fresh position (or one read now) goes on the clock; never one from hours ago.
    let punchLat: number | null = startFix?.latitude ?? null
    let punchLng: number | null = startFix?.longitude ?? null
    if ((punchLat == null || punchLng == null) && locationRead) {
      const located: DeviceLocationResult = alreadyNotFound
        ? await Promise.race([
            locationRead,
            new Promise<DeviceLocationResult>(resolve =>
              setTimeout(() => resolve({ ok: false, reason: 'timeout' }), LOCATION_RETRY_WAIT_MS)),
          ])
        : await locationRead
      if (located.ok) {
        punchLat = located.latitude
        punchLng = located.longitude
      } else {
        setLocationSearching(false)
        punchLat = null
        punchLng = null
        trail('location_failed', { reason: located.reason })
      }
    }
    if (!isClockedIn && punchLat != null && punchLng != null) {
      const enforced = employeeMustUseBranchGeofence(dispatchSettingsRef.current, enforceGeofenceRef.current)
      const branchResult = validateBranchClockIn({
        enforce: enforced,
        employeeBranch: employeeBranchRef.current,
        employeeBranchId: employeeBranchIdRef.current,
        branchIds: employeeBranchIdsRef.current,
        settings: dispatchSettingsRef.current,
        branches: branchesRef.current,
        radiusMeters: branchSignInRadiusMeters(dispatchSettingsRef.current),
        latitude: punchLat,
        longitude: punchLng,
      })
      if (!branchResult.allowed) {
        setClockError(branchResult.message || 'Cannot Clock In')
        trail('blocked_location', {}, branchResult.message || null)
        setClockLoading(false)
        clockInFlightRef.current = false
        refreshBranchStatus(punchLat, punchLng)
        return
      }
    }

    // Use a place name if already resolved for display; never block clock on geocode.
    // Never store raw coordinates as address — GPS is kept; name is backfilled after save.
    let resolvedAddress =
      geoAddress && !looksLikeCoordinates(geoAddress) ? geoAddress : null

    const supabase = createClient()
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const rpc = (fn: string, args: Record<string, unknown>, opts?: Record<string, unknown>) => (supabase.rpc as any)(fn, args, opts)

    const idempotencyKey = crypto.randomUUID()
    const punchDateTime  = tappedAt
    const punchType: 'in' | 'out' = isClockedIn ? 'out' : 'in'

    const queueAndOptimistic = (reason: string) => {
      trail('saved_on_phone', { reason, punch_key: idempotencyKey, punch_time: punchDateTime })
      enqueue({
        idempotency_key: idempotencyKey,
        company_id:      compId,
        employee_id:     empId,
        type:            punchType,
        date_time:       punchDateTime,
        latitude:        punchLat,
        longitude:       punchLng,
        address:         resolvedAddress,
        job_id:          clockJobId || null,
        notes:           clockNote || null,
        queued_at:       new Date().toISOString(),
      })
      setPendingPunches(getQueue())
      applyOptimisticPunch(punchType, punchDateTime)
      setShowClockModal(false)
      setHasMissedSignOut(false)
      setClockLoading(false)
      clockInFlightRef.current = false
    }

    if (!navigator.onLine) {
      queueAndOptimistic('offline')
      return
    }

    const { data: punchRow, error } = await rpc('employee_insert_punch', {
      p_company_id:            compId,
      p_employee_id:           empId,
      p_type:                  punchType,
      p_date_time:             punchDateTime,
      p_latitude:              punchLat,
      p_longitude:             punchLng,
      p_address:               resolvedAddress,
      p_job_id:                clockJobId || null,
      p_notes:                 clockNote || null,
      p_punched_by_manager_id: null,
      p_idempotency_key:       idempotencyKey,
      p_session_token:         tokRef.current,
    })

    if (error) {
      if (shouldQueuePunchFailure(error.message)) {
        queueAndOptimistic(`network: ${error.message}`.slice(0, 200))
        return
      }
      trail('failed', {}, error.message)
      setClockError(isSessionAuthError(error.message) ? SESSION_ENDED_MESSAGE : error.message)
      setClockLoading(false)
      clockInFlightRef.current = false
      return
    }

    // The server keeps an earlier open clock-in instead of adding a second one: say which happened.
    {
      const row = (punchRow && typeof punchRow === 'object' ? punchRow : {}) as { id?: string; idempotency_key?: string | null }
      const reused = !!row.id && row.idempotency_key !== idempotencyKey
      trail(reused ? 'already_clocked_in' : 'sent', { punch_id: row.id ?? null })
    }

    // Apply UI state immediately so a second tap cannot create another 'in'
    // while punch reconciliation is still loading.
    applyOptimisticPunch(punchType, punchDateTime)
    setShowClockModal(false)
    setHasMissedSignOut(false)
    setClockLoading(false)
    clockInFlightRef.current = false

    // Resolve place name after save so clock-in feels instant.
    const punchId =
      punchRow && typeof punchRow === 'object' && 'id' in punchRow
        ? String((punchRow as { id: string }).id)
        : null
    if (
      punchId
      && punchLat != null
      && punchLng != null
      && !resolvedAddress
    ) {
      void (async () => {
        try {
          const named = await reverseGeocodeRequired(punchLat, punchLng, { maxAttempts: 3 })
          if (!named) return
          setGeoAddress(named)
          await rpc('backfill_punch_address', {
            p_company_id:    compId,
            p_punch_id:      punchId,
            p_address:       named,
            p_session_token: tokRef.current,
          })
        } catch (e) {
          console.error('[Dashboard] punch address backfill failed:', e)
        }
      })()
    }

    await refreshPunchStateAfterClock()
  }

  async function resumeShift() {
    const empId = empIdRef.current
    const compId = companyIdRef.current
    if (!empId || !compId || clockInFlightRef.current) return
    clockInFlightRef.current = true
    setClockLoading(true)
    setClockError(null)
    const supabase = createClient()
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const rpc = (fn: string, args: Record<string, unknown>) => (supabase.rpc as any)(fn, args)
    const { data, error } = await rpc('resume_same_day_shift', {
      p_company_id: compId,
      p_employee_id: empId,
      p_session_token: tokRef.current,
    })
    if (error) {
      setClockError(isSessionAuthError(error.message) ? SESSION_ENDED_MESSAGE : error.message)
      setClockLoading(false)
      clockInFlightRef.current = false
      return
    }
    const row = data as LastPunch | null
    if (row?.date_time) applyLastPunch(row, localISODate())
    setShowClockModal(false)
    setClockLoading(false)
    clockInFlightRef.current = false
    await refreshPunchStateAfterClock()
  }

  // ── Absence modal ──────────────────────────────────────────────────────
  function openAbsenceModal() {
    if (isPending) {
      window.alert('Clock in and other company features unlock once HR approves your account.')
      return
    }
    setAbsenceDate(localISODate())
    setAbsenceReason('sick')
    setAbsenceNote('')
    setAbsenceError(null)
    setAbsenceSuccess(false)
    setShowAbsenceModal(true)
  }

  async function submitAbsence() {
    const empId  = empIdRef.current
    const compId = companyIdRef.current
    if (!empId || !compId || !absenceDate) return
    setAbsenceSubmitting(true)
    setAbsenceError(null)

    const supabase = createClient()
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const rpc = (fn: string, args: Record<string, unknown>, opts?: Record<string, unknown>) => (supabase.rpc as any)(fn, args, opts)

    try {
      const { error: rpcErr } = await rpc('employee_report_absence', {
        p_company_id:    compId,
        p_employee_id:   empId,
        p_date:          absenceDate,
        p_reason:        absenceReason,
        p_note:          absenceNote.trim() || null,
        p_session_token: tokRef.current,
      })
      if (rpcErr) throw rpcErr
      setAbsenceSuccess(true)
      const reportedForToday = absenceDate === localISODate()
      setIsAbsentToday(reportedForToday)
      setAbsenceReasonLabel(reportedForToday ? fmtAbsenceReason(absenceReason) : '')
      setTimeout(() => setShowAbsenceModal(false), 1500)
    } catch (e: unknown) {
      setAbsenceError(e instanceof Error ? e.message : 'Failed to report absence.')
    }
    setAbsenceSubmitting(false)
  }

  // ── Derived ────────────────────────────────────────────────────────────
  const activeJobs = jobs.filter(j => j.status !== 'completed' && j.status !== 'cancelled')
  const todayKey = localISODate()
  const todayJobs = jobs
    .filter(j => jobIsForToday(j, todayKey))
    .slice()
    .sort((a, b) => (a.scheduled_start ?? '').localeCompare(b.scheduled_start ?? ''))
  const showBranchBanner = showClockCard && !isClockedIn && !!branchStatus?.enforcementActive && !!branchStatus.displayMessage
  const companyName = companyWs?.name ?? 'your company'
  const firstClockInToday = recentPunches
    .filter(p => p.type === 'in' && toLocalDateStr(new Date(p.date_time)) === todayKey)
    .sort((a, b) => a.date_time.localeCompare(b.date_time))[0]
  const canResumeShift = !isClockedIn && lastPunch?.type === 'out' && Boolean(firstClockInToday)
  const resumedStartLabel = firstClockInToday
    ? new Date(firstClockInToday.date_time).toLocaleTimeString('en-ZA', { hour: '2-digit', minute: '2-digit', hour12: false })
    : ''
  const pendingBannerText = companyWs
    ? `Awaiting HR approval at ${companyName}. You can upload documents below — only this company can see them.`
    : 'Awaiting HR approval. You can upload documents for this company while you wait.'

  // Bundle still loads these for clock/init; dashboard no longer surfaces them.
  void leaveRequests
  void incidents
  void colleagues
  void myTeams

  if (loading) return (
    <div className="flex items-center justify-center h-64 text-text-secondary text-[14px]">Loading…</div>
  )

  if (initError) return (
    <div className="flex flex-col items-center justify-center h-64 gap-3 px-6 text-center">
      <span className="material-icons text-[48px] text-text-disabled">error_outline</span>
      <p className="text-[14px] text-text-secondary">
        {offlineNeedsVisit
          ? 'Open KaiSync once while this phone has signal. After that, clock-in and clock-out work on site with no internet, and the office sees them when the phone gets signal again.'
          : 'Failed to load dashboard. Please refresh.'}
      </p>
      <button
        onClick={() => init()}
        className="text-[13px] font-semibold text-primary hover:underline"
      >
        Try again
      </button>
    </div>
  )

  return (
    <div className="h-full flex flex-col overflow-hidden">
      <div className="px-4 py-3 border-b border-divider shrink-0 bg-surface flex items-center justify-between gap-3">
        <h1 className="text-[18px] font-semibold text-text-primary truncate">
          {greetingName || 'Dashboard'}
        </h1>
        <div className="flex items-center gap-1">
          <Link
            href="/auth/company-selector"
            className="text-[12px] font-semibold text-primary px-2.5 py-1.5 rounded-lg hover:bg-primary/10 transition-colors"
            title="Switch company"
          >
            My Companies
          </Link>
          <Link
            href="/dashboard/employee/notifications"
            className="relative flex items-center justify-center w-10 h-10 rounded-lg text-text-secondary hover:bg-surface-elevated hover:text-text-primary transition-colors"
            title="Notifications"
          >
            <span className="material-icons text-[22px]">notifications</span>
            {notificationCount > 0 && (
              <span className="absolute top-1.5 right-1.5 min-w-[16px] h-4 px-1 rounded-full bg-error text-white text-[10px] font-bold flex items-center justify-center">
                {notificationCount > 99 ? '99+' : notificationCount}
              </span>
            )}
          </Link>
        </div>
      </div>

      {/* Offline punch queue is shown on the employee layout OfflineSyncBanner */}

      <div className="flex-1 overflow-y-auto p-4 space-y-4">

        {/* Pending membership banner */}
        {isPending && (
          <div className="space-y-3">
            <div className="flex items-start gap-3 bg-warning/10 border border-warning/30 rounded-xl px-4 py-3">
              <span className="material-icons text-warning text-[20px] mt-0.5">pending</span>
              <p className="text-[13px] text-warning font-medium">{pendingBannerText}</p>
            </div>
            <Link
              href="/dashboard/employee/documents"
              className="flex items-center gap-3 bg-surface border border-divider rounded-xl px-4 py-3 hover:border-primary transition-colors"
            >
              <span className="material-icons text-primary text-[28px]">folder</span>
              <div className="flex-1 min-w-0">
                <p className="text-[14px] font-semibold text-text-primary">Upload Documents</p>
                <p className="text-[12px] text-text-secondary">
                  Share ID, contracts, and other files with this company&apos;s HR team.
                </p>
              </div>
              <span className="material-icons text-text-disabled">chevron_right</span>
            </Link>
          </div>
        )}

        {/* On leave banner */}
        {showWorkspace && isOnLeave && !isClockedIn && (
          <div className="flex items-center gap-3 bg-primary/10 border border-primary/30 rounded-xl px-4 py-3">
            <span className="material-icons text-primary text-[20px]">beach_access</span>
            <p className="text-[13px] text-primary font-medium">You are currently on approved leave.</p>
          </div>
        )}

        {/* Absence reported pill */}
        {showWorkspace && modules.attendance && isAbsentToday && (
          <div className="flex items-center gap-3 bg-warning/10 border border-warning/30 rounded-xl px-4 py-3">
            <span className="material-icons text-warning text-[20px]">sick</span>
            <div>
              <p className="text-[13px] text-warning font-semibold">Absence Reported</p>
              {absenceReasonLabel && (
                <p className="text-[12px] text-text-secondary mt-0.5">{absenceReasonLabel}</p>
              )}
            </div>
          </div>
        )}

        {/* Clock reminders: set-up bar, finish time for a shift closed at midnight, "Working late?" */}
        {showClockCard && <ReminderSetupBar ids={workerIds} ready={showClockCard} />}
        {showClockCard && <FinishTimeCard ids={workerIds} ready={showClockCard} />}
        {showClockCard && <LateArrivalCard ids={workerIds} ready={showClockCard && !loading} version={`${isClockedIn}|${lastPunch?.date_time ?? ''}`} />}
        {showWorkspace && modules.paperless && <DailyCheckPrompt ids={workerIds} ready={!loading} version={`${isClockedIn}|${lastPunch?.date_time ?? ''}`} />}
        {showClockCard && (
          <StillWorkingCard
            ids={workerIds}
            ready={showClockCard && !loading}
            clockedIn={isClockedIn}
            action={reminderAction === 'ask' || reminderAction === 'still' || reminderAction === 'forgot' ? reminderAction : null}
            onSaved={() => { setReminderAction(null); void refreshPunchStateAfterClock() }}
            onClose={() => setReminderAction(null)}
          />
        )}

        {/* Missed sign-out banner */}
        {showClockCard && hasMissedSignOut && lastPunch && (
          <div className="flex items-center gap-3 bg-warning/10 border border-warning/30 rounded-xl px-4 py-3">
            <span className="material-icons text-warning text-[20px]">alarm</span>
            <p className="text-[13px] text-warning font-medium">
              You forgot to clock out yesterday. Your last punch was {fmtDate(lastPunch.date_time)}. Please clock out now.
            </p>
          </div>
        )}

        {/* Branch geofence banner */}
        {showBranchBanner && (
          <div className="flex items-center gap-3 bg-warning/10 border border-warning/30 rounded-xl px-4 py-3">
            <span className="material-icons text-warning text-[20px]">my_location</span>
            <p className="text-[13px] text-warning font-medium">{branchStatus?.displayMessage}</p>
          </div>
        )}

        {workingOffline && showClockCard && (
          <div className="flex items-center gap-3 bg-warning/10 border border-warning/30 rounded-xl px-4 py-3">
            <span className="material-icons text-warning text-[20px]">cloud_off</span>
            <p className="text-[13px] text-warning font-medium">
              No signal. This clock stays on the phone, with the place, until the phone gets internet. The office then sees who clocked in.
            </p>
          </div>
        )}

        {/* Clock card */}
        {showClockCard && (
          <div className="bg-surface border border-divider rounded-xl p-5">
            <div className="flex items-center justify-between mb-4">
              <div>
                <p className="text-[11px] font-semibold text-text-disabled uppercase tracking-wide">
                  {isClockedIn ? 'Clocked In' : 'Not Clocked In'}
                </p>
                {isClockedIn && (
                  <p className="text-[32px] font-bold text-text-primary font-mono tracking-tight mt-0.5">
                    {fmtElapsed(elapsedMs)}
                  </p>
                )}
                {!isClockedIn && lastPunch?.date_time && (
                  <p className="text-[12px] text-text-secondary mt-1">
                    Last: {fmtTime(lastPunch.date_time)}
                  </p>
                )}
                <p className="text-[12px] text-text-secondary mt-1 flex items-center gap-1">
                  <span className="material-icons text-[14px]">{liveLat != null ? 'location_on' : 'location_searching'}</span>
                  <span className="line-clamp-2">
                    {locationSearching
                      ? 'Finding location…'
                      : (geoAddress && !looksLikeCoordinates(geoAddress)
                        ? geoAddress
                        : locationLine(liveLat, liveLng))}
                  </span>
                </p>
              </div>
              <button
                onClick={openClockModal}
                className={`flex flex-col items-center justify-center w-20 h-20 rounded-full font-bold text-[14px] shadow-lg transition-all active:scale-95 ${
                  isClockedIn
                    ? 'bg-error text-white hover:bg-error/90'
                    : (isOnLeave || isAbsentToday)
                      ? 'bg-warning text-white hover:bg-warning/90'
                      : 'bg-primary text-white hover:bg-primary-dark'
                }`}
              >
                <span className="material-icons text-[28px]">
                  {isClockedIn ? 'stop' : (isOnLeave || isAbsentToday) ? 'block' : 'play_arrow'}
                </span>
                <span className="text-[9px] font-bold mt-0.5 leading-tight text-center px-1">
                  {clockButtonLabel()}
                </span>
              </button>
            </div>
            <div className="h-px bg-divider mb-3" />
            <p className="text-[11px] text-text-disabled">
              Today: <span className="text-text-secondary font-medium">{punchesToday} punch{punchesToday !== 1 ? 'es' : ''}</span>
            </p>
            {!isClockedIn && !isAbsentToday && (
              <button onClick={openAbsenceModal}
                className="flex items-center gap-1.5 mt-3 text-[12px] font-semibold text-text-secondary border border-divider px-3 py-1.5 rounded-lg hover:border-warning hover:text-warning transition-colors">
                <span className="material-icons text-[16px]">sick</span>Report Absence
              </button>
            )}
          </div>
        )}

        <PwaInstallButton variant="banner" />

        {/* Quick actions */}
        {showWorkspace && (modules.jobs || modules.leave || modules.attendance) && (
          <div className="flex flex-wrap gap-2">
            {modules.jobs && (
              <Link
                href="/dashboard/employee/jobs/new"
                className="inline-flex items-center gap-1.5 h-9 px-3 rounded-lg border border-divider bg-surface text-[13px] font-semibold text-text-primary hover:border-primary hover:text-primary transition-colors"
              >
                <span className="material-icons text-[16px]">add</span>
                Add Job
              </Link>
            )}
            {modules.leave && (
              <Link
                href="/dashboard/employee/leave?apply=1"
                className="inline-flex items-center gap-1.5 h-9 px-3 rounded-lg border border-divider bg-surface text-[13px] font-semibold text-text-primary hover:border-primary hover:text-primary transition-colors"
              >
                <span className="material-icons text-[16px]">beach_access</span>
                Apply for Leave
              </Link>
            )}
            {modules.attendance && (
              <button
                type="button"
                onClick={() => setShowManualTimesheet(true)}
                className="inline-flex items-center gap-1.5 h-9 px-3 rounded-lg border border-divider bg-surface text-[13px] font-semibold text-text-primary hover:border-primary hover:text-primary transition-colors"
              >
                <span className="material-icons text-[16px]">edit_calendar</span>
                Manual Timesheet
              </button>
            )}
          </div>
        )}

        {/* Today's Jobs */}
        {showWorkspace && modules.jobs && (
          <div className="bg-surface border border-divider rounded-xl overflow-hidden">
            <div className="px-4 py-3 border-b border-divider flex items-center justify-between gap-2">
              <p className="section-label">Today&apos;s Jobs</p>
              <Link href="/dashboard/employee/jobs" className="text-[12px] font-semibold text-primary hover:underline">
                View all
              </Link>
            </div>
            {todayJobs.length === 0 ? (
              <p className="px-4 py-3 text-[13px] text-text-secondary">No jobs scheduled for you today.</p>
            ) : (
              <div className="divide-y divide-divider">
                {todayJobs.map(j => (
                  <Link
                    key={j.id}
                    href={`/dashboard/employee/jobs/${j.id}`}
                    className="px-4 py-3 flex items-center justify-between gap-3 hover:bg-surface-elevated transition-colors"
                  >
                    <div className="min-w-0">
                      <p className="text-[14px] font-semibold text-text-primary truncate">{j.title}</p>
                      <p className="text-[12px] text-text-secondary mt-0.5">
                        {j.scheduled_start
                          ? `${fmtTime(j.scheduled_start)}${j.scheduled_end ? ` – ${fmtTime(j.scheduled_end)}` : ''}`
                          : 'In progress'}
                        {j.job_code ? ` · ${j.job_code}` : ''}
                      </p>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      {j.status && (
                        <span className={`text-[10px] font-bold px-1.5 py-[2px] rounded-full capitalize ${STATUS_STYLES[j.status] ?? 'bg-surface-elevated text-text-secondary'}`}>
                          {j.status.replace(/_/g, ' ')}
                        </span>
                      )}
                      <span className="material-icons text-text-disabled text-[18px]">chevron_right</span>
                    </div>
                  </Link>
                ))}
              </div>
            )}
          </div>
        )}

        {/* Today's / upcoming shifts */}
        {showWorkspace && modules.scheduling && (
          <div className="bg-surface border border-divider rounded-xl overflow-hidden">
            <div className="px-4 py-3 border-b border-divider flex items-center justify-between gap-2">
              <p className="section-label">My Shifts</p>
              <Link href="/dashboard/employee/shifts" className="text-[12px] font-semibold text-primary hover:underline">
                View schedule
              </Link>
            </div>
            {todayShifts.length === 0 ? (
              <p className="px-4 py-3 text-[13px] text-text-secondary">No shifts assigned in the next 7 days.</p>
            ) : (
              <div className="divide-y divide-divider">
                {todayShifts.map(s => {
                  const dayKey = jobDateKey(s.start_time)
                  const isToday = dayKey === todayKey
                  const response = empIdRef.current && s.attendance_responses
                    ? s.attendance_responses[empIdRef.current]
                    : null
                  return (
                    <Link
                      key={s.id}
                      href="/dashboard/employee/shifts"
                      className="px-4 py-3 flex items-center justify-between gap-3 hover:bg-surface-elevated transition-colors"
                    >
                      <div className="min-w-0">
                        <p className="text-[14px] font-semibold text-text-primary truncate">{s.title}</p>
                        <p className="text-[12px] text-text-secondary mt-0.5">
                          {isToday ? 'Today' : fmtDate(s.start_time)}
                          {' · '}
                          {fmtShiftTime(s.start_time)}
                          {s.end_time ? ` – ${fmtShiftTime(s.end_time)}` : ''}
                          {s.location ? ` · ${s.location}` : ''}
                        </p>
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        {response && (
                          <span className={`text-[10px] font-bold px-1.5 py-[2px] rounded-full capitalize ${
                            response === 'accepted' ? 'bg-success/10 text-success'
                              : response === 'declined' ? 'bg-error/10 text-error'
                                : 'bg-surface-elevated text-text-secondary'
                          }`}>
                            {response}
                          </span>
                        )}
                        <span className="material-icons text-text-disabled text-[18px]">chevron_right</span>
                      </div>
                    </Link>
                  )
                })}
              </div>
            )}
          </div>
        )}

        {/* Today's PA Tasks */}
        {showWorkspace && modules.myPa && (
          <div className="bg-surface border border-divider rounded-xl overflow-hidden">
            <div className="px-4 py-3 border-b border-divider flex items-center justify-between gap-2">
              <p className="section-label">Today&apos;s Tasks</p>
              <Link href="/dashboard/employee/pa" className="text-[12px] font-semibold text-primary hover:underline">
                Open PA
              </Link>
            </div>
            {paTasks.length === 0 ? (
              <p className="px-4 py-3 text-[13px] text-text-secondary">No PA tasks due today.</p>
            ) : (
              <div className="divide-y divide-divider">
                {paTasks.map(t => (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => router.push('/dashboard/employee/pa')}
                    className="w-full text-left px-4 py-3 flex items-center justify-between gap-3 hover:bg-surface-elevated transition-colors"
                  >
                    <p className="text-[14px] font-semibold text-text-primary truncate">{t.title}</p>
                    <span className={`text-[10px] font-bold px-1.5 py-[2px] rounded-full capitalize shrink-0 ${PRIORITY_CLASSES[t.priority] ?? 'bg-surface-elevated text-text-secondary'}`}>
                      {t.priority}
                    </span>
                  </button>
                ))}
              </div>
            )}
          </div>
        )}

        <div className="h-4" />
      </div>

      {/* Clock modal */}
      {showClockModal && (
        <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center p-4 bg-black/50">
          <div className="bg-surface rounded-2xl w-full max-w-sm p-6 space-y-4 shadow-2xl">
            <div className="flex items-center justify-between">
              <h2 className="text-[17px] font-bold text-text-primary">
                {isClockedIn ? 'Clock Out' : 'Clock In'}
              </h2>
              <button onClick={() => setShowClockModal(false)} className="text-text-secondary hover:text-text-primary">
                <span className="material-icons">close</span>
              </button>
            </div>

            {clockError && (
              <div className="rounded-xl px-4 py-3 bg-error-dark border border-error/30">
                <p className="text-[13px] text-error font-semibold">{clockError}</p>
              </div>
            )}

            {!isClockedIn && modules.jobs && activeJobs.length > 0 && (
              <div className="flex flex-col gap-1.5">
                <label className="text-[11px] font-semibold text-text-secondary uppercase tracking-wide">Job (optional)</label>
                <select className="input" value={clockJobId ?? ''} onChange={e => onJobSelect(e.target.value || null)}>
                  <option value="">No job selected</option>
                  {activeJobs.map(j => (
                    <option key={j.id} value={j.id}>{j.title}</option>
                  ))}
                </select>
              </div>
            )}

            <div className="flex flex-col gap-1.5">
              <label className="text-[11px] font-semibold text-text-secondary uppercase tracking-wide">Notes (optional)</label>
              <input className="input" type="text" placeholder="Any notes…"
                value={clockNote} onChange={e => setClockNote(e.target.value)} />
            </div>

            {/* Location feedback */}
            <div className="mb-3 space-y-2">
              {locationSearching ? (
                <p className="text-[12px] text-text-secondary flex items-center gap-1">
                  <span className="material-icons text-[14px]">location_searching</span>
                  Finding location…
                </p>
              ) : (
                <p className="text-[12px] text-text-secondary flex items-center gap-1">
                  <span className={`material-icons text-[14px] ${geoLat != null && geoAddress && !looksLikeCoordinates(geoAddress) ? 'text-success' : 'text-text-secondary'}`}>location_on</span>
                  {geoAddress && !looksLikeCoordinates(geoAddress)
                    ? geoAddress
                    : (locationProblem && geoLat == null ? locationProblem : locationLine(geoLat, geoLng))}
                </p>
              )}
              {locationProblem && !locationSearching && (
                <button
                  type="button"
                  onClick={allowLocation}
                  className="w-full h-11 rounded-xl bg-primary text-white text-[14px] font-bold"
                >
                  Try again
                </button>
              )}
            </div>

            {/* Duplicate shift warning */}
            {canResumeShift ? (
              <div className="rounded-lg px-3 py-2.5 bg-warning/10 border border-warning/30 mb-3 space-y-2">
                <p className="text-[12px] font-semibold text-warning">You already clocked out today</p>
                <p className="text-[12px] text-text-secondary">
                  Continue the shift you started at {resumedStartLabel}? That removes the clock-out and keeps one shift.
                </p>
                <button
                  type="button"
                  onClick={() => void resumeShift()}
                  disabled={clockLoading}
                  className="w-full h-11 rounded-xl bg-primary text-white text-[14px] font-bold disabled:opacity-60"
                >
                  {clockLoading ? '…' : 'Continue this shift'}
                </button>
              </div>
            ) : !isClockedIn && punchesToday >= 2 ? (
              <div className="rounded-lg px-3 py-2.5 bg-warning/10 border border-warning/30 mb-3">
                <p className="text-[12px] font-semibold text-warning">Shift already recorded today</p>
                <p className="text-[12px] text-text-secondary mt-0.5">
                  You have {punchesToday} punches today. Clock in again only if starting a second shift.
                </p>
              </div>
            ) : null}

            {/* Branch geofence status in modal */}
            {!isClockedIn && !locationSearching && !locationProblem && geoLat != null && branchStatus?.enforcementActive && (
              <div className={`rounded-lg px-3 py-2.5 mb-3 ${
                branchStatus.isWithinRadius
                  ? 'bg-success/10 border border-success/30'
                  : 'bg-error/10 border border-error/30'
              }`}>
                <p className={`text-[12px] font-semibold ${branchStatus.isWithinRadius ? 'text-success' : 'text-error'}`}>
                  {branchStatus.isWithinRadius ? 'Within branch sign-in area' : 'Cannot Clock In'}
                </p>
                <p className="text-[12px] text-text-secondary mt-0.5">{branchStatus.displayMessage}</p>
              </div>
            )}

            {/* Job-site geofence — soft warning only (not a hard block) */}
            {geofenceData && geoLat !== null && geoLng !== null && (() => {
              const distM = haversineMeters(geoLat, geoLng!, geofenceData.latitude, geofenceData.longitude)
              const inside = distM <= geofenceData.radius_meters
              return (
                <div className={`rounded-lg px-3 py-2.5 mb-3 ${
                  inside
                    ? 'bg-success/10 border border-success/30'
                    : 'bg-warning/10 border border-warning/30'
                }`}>
                  <p className={`text-[12px] font-semibold ${inside ? 'text-success' : 'text-warning'}`}>
                    {inside ? 'Within work zone' : 'Outside job site zone'}
                  </p>
                  <p className="text-[12px] text-text-secondary mt-0.5">
                    {Math.round(distM)}m from site center · limit {Math.round(geofenceData.radius_meters)}m
                    {!inside && ' — you can still clock in; use On Site on the job card for site presence.'}
                  </p>
                </div>
              )
            })()}

            <div className="flex gap-3 pt-1">
              <button onClick={() => setShowClockModal(false)} disabled={clockLoading}
                className="flex-1 h-11 rounded-xl border border-divider text-[14px] font-semibold text-text-secondary hover:bg-surface-elevated transition-colors">
                Cancel
              </button>
              <button onClick={submitClock} disabled={clockLoading}
                className={`flex-1 h-11 rounded-xl text-white text-[14px] font-bold transition-colors disabled:opacity-60 ${
                  isClockedIn ? 'bg-error hover:bg-error/90' : 'bg-primary hover:bg-primary-dark'
                }`}>
                {clockLoading ? '…' : isClockedIn ? 'Clock Out' : canResumeShift ? 'Start a new shift' : 'Clock In'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Absence modal */}
      {showAbsenceModal && (
        <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center p-4 bg-black/50">
          <div className="bg-surface rounded-2xl w-full max-w-sm p-6 space-y-4 shadow-2xl">
            <div className="flex items-center justify-between">
              <h2 className="text-[17px] font-bold text-text-primary">Report Absence</h2>
              <button onClick={() => setShowAbsenceModal(false)} className="text-text-secondary hover:text-text-primary">
                <span className="material-icons">close</span>
              </button>
            </div>

            {absenceError && (
              <div className="rounded-xl px-4 py-3 bg-error-dark border border-error/30">
                <p className="text-[13px] text-error font-semibold">{absenceError}</p>
              </div>
            )}

            {absenceSuccess && (
              <div className="rounded-xl px-4 py-3 bg-success/10 border border-success/30">
                <p className="text-[13px] text-success font-semibold">Absence reported.</p>
              </div>
            )}

            <div className="flex flex-col gap-1.5">
              <label className="text-[11px] font-semibold text-text-secondary uppercase tracking-wide">Date</label>
              <input className="input" type="date" value={absenceDate} onChange={e => setAbsenceDate(e.target.value)} />
            </div>

            <div className="flex flex-col gap-1.5">
              <label className="text-[11px] font-semibold text-text-secondary uppercase tracking-wide">Reason</label>
              <select className="input" value={absenceReason} onChange={e => setAbsenceReason(e.target.value)}>
                {ABSENCE_REASONS.map(r => (
                  <option key={r} value={r}>{fmtAbsenceReason(r)}</option>
                ))}
              </select>
            </div>

            <div className="flex flex-col gap-1.5">
              <label className="text-[11px] font-semibold text-text-secondary uppercase tracking-wide">Notes (optional)</label>
              <input className="input" type="text" placeholder="Any additional notes…"
                value={absenceNote} onChange={e => setAbsenceNote(e.target.value)} />
            </div>

            <div className="flex gap-3">
              <button onClick={() => setShowAbsenceModal(false)} disabled={absenceSubmitting}
                className="flex-1 h-11 rounded-xl border border-divider text-[14px] font-semibold text-text-secondary hover:bg-surface-elevated transition-colors">
                Cancel
              </button>
              <button onClick={submitAbsence} disabled={absenceSubmitting || !absenceDate}
                className="flex-1 h-11 rounded-xl bg-primary text-white text-[14px] font-bold hover:bg-primary-dark transition-colors disabled:opacity-60">
                {absenceSubmitting ? '…' : 'Submit'}
              </button>
            </div>
          </div>
        </div>
      )}

      {showManualTimesheet && companyIdRef.current && empIdRef.current && (
        <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center p-4 bg-black/50">
          <div className="bg-surface rounded-2xl w-full max-w-lg p-4 space-y-3 shadow-2xl safe-pb">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-[17px] font-bold text-text-primary">Manual Timesheet</h2>
              <button
                type="button"
                onClick={() => setShowManualTimesheet(false)}
                className="text-text-secondary hover:text-text-primary"
                aria-label="Close"
              >
                <span className="material-icons">close</span>
              </button>
            </div>
            <p className="text-[12px] text-text-secondary">
              Use this if you forgot to clock in. HR approves the day before it counts.
            </p>
            <ManualTimesheetForm
              companyId={companyIdRef.current}
              employeeId={empIdRef.current}
              sessionToken={tokRef.current}
              onSaved={(_date, waiting) => {
                // Sent to HR: keep the window open so the worker sees it was sent.
                if (waiting) return
                setShowManualTimesheet(false)
                void init({ soft: true })
              }}
            />
          </div>
        </div>
      )}
    </div>
  )
}
