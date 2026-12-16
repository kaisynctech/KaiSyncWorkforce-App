'use client'

import { CompanyProfileSettings } from '@/components/settings/CompanyProfileSettings'
import { EmailDomainSettings } from '@/components/settings/EmailDomainSettings'
import { useEffect, useState } from 'react'
import Link from 'next/link'
import { createClient } from '@/lib/supabase/client'
import { resolveCurrentMember } from '@/lib/supabase/resolve-company'
import { formatDateTime } from '@/lib/utils'
import {
  MAIN_MODULE_SPECS,
  buildEnabledModulesMap,
  isMainModuleEnabled,
  mainModuleUpdates,
  type EnabledModules,
} from '@/lib/company-modules'
import { notifyModulesUpdated } from '@/lib/module-events'
import { EMPLOYEE_SAFE_SELECT } from '@/lib/employee-columns'
import { EmployeeNumberSettingsCard } from '@/components/settings/EmployeeNumberSettingsCard'
import type { Company, Employee, SecuritySettings, AuditEvent } from '@/types/database'
import { formatZar, loadCompanyBillingSummary, type BillingSummary } from '@/lib/billing'
import { BillingPayments } from '@/components/settings/BillingPayments'
import { PlanPicker } from '@/components/settings/PlanPicker'
import { checkQuoteEmailConfigured } from '@/lib/send-quote-email'
import type { CommercialAutomationRule, AutomationRuleExecution } from '@/types/commercial'
import { forwardGeocode, reverseGeocode } from '@/lib/geo-location'
import {
  branchSignInRadiusMeters,
  enforceBranchSignInRadius,
  type DispatchSettings,
} from '@/lib/branch-geofence'
import { isHrOrAbove as accessIsHrOrAbove, isOwnerOrAdmin } from '@/lib/employee-taxonomy'
import { getAnnualDays } from '@/lib/leave-policy'
import { XeroSyncPanel } from '@/components/settings/XeroSyncPanel'
import { MoneySettings } from '@/components/settings/MoneySettings'
import {
  getCompanyAnnualDays,
  leaveEntitlementFields,
  leavePolicyNameError,
  loadLeaveSettings,
  normalizeLeavePolicyName,
  parseCustomLeaveTypes,
  parseLeaveDayInput,
  readCustomLeaveTypes,
  saveLeaveDaySettings,
  CUSTOM_LEAVE_TYPE_LIMIT,
} from '@/lib/leave-settings'

// ─── Local types ──────────────────────────────────────────────────────────────

const BRANCH_SELECT =
  'id, company_id, name, address, latitude, longitude, radius_meters, is_active'

type BranchRow = {
  id: string
  company_id: string
  name: string
  address: string | null
  latitude: number | null
  longitude: number | null
  radius_meters: number
  is_active: boolean
}

function branchHasLocation(b: BranchRow): boolean {
  return b.latitude != null && b.longitude != null && Number.isFinite(b.latitude) && Number.isFinite(b.longitude)
}

type HrEmployee = Pick<Employee, 'id' | 'name' | 'surname' | 'email' | 'access_level'>

type SettingsTab =
  | 'general'
  | 'money'
  | 'billing'
  | 'modules'
  | 'security'
  | 'organisation'
  | 'integrations'
  | 'automations'
  | 'advanced'

const SETTINGS_TABS: { key: SettingsTab; label: string; hrOnly?: boolean }[] = [
  { key: 'general', label: 'General' },
  { key: 'money', label: 'Money' },
  { key: 'billing', label: 'Billing', hrOnly: true },
  { key: 'modules', label: 'Modules' },
  { key: 'security', label: 'Security' },
  { key: 'organisation', label: 'Organisation', hrOnly: true },
  { key: 'integrations', label: 'Integrations' },
  { key: 'automations', label: 'Automations' },
  { key: 'advanced', label: 'Advanced' },
]

function parseSettingsTab(raw: string | null): SettingsTab | null {
  if (!raw) return null
  const key = raw.toLowerCase() as SettingsTab
  return SETTINGS_TABS.some(t => t.key === key) ? key : null
}

function automationRuleHint(rule: CommercialAutomationRule): string {
  const key = `${rule.trigger_type}:${rule.action_type}`
  const hints: Record<string, string> = {
    'quote_accepted:create_project': 'When a Money quote is accepted, create a linked project (client deal).',
    'quote_accepted:create_rfq': 'When a Money quote is accepted, draft a Supply RFQ from quote lines.',
    'invoice_overdue:notify': 'When an invoice is overdue, send a notification.',
    'milestone_due:notify': 'When a milestone is due soon, send a notification.',
    'quote_expiring:remind': 'When a quote is about to expire, send a reminder.',
  }
  return hints[key] ?? `${rule.trigger_type.replace(/_/g, ' ')} → ${rule.action_type.replace(/_/g, ' ')}`
}

// ─── Page ─────────────────────────────────────────────────────────────────────

export default function SettingsPage() {
  const [company,     setCompany]     = useState<Company | null>(null)
  const [employee,    setEmployee]    = useState<Employee | null>(null)
  const [security,    setSecurity]    = useState<SecuritySettings | null>(null)
  const [auditEvents, setAuditEvents] = useState<AuditEvent[]>([])
  const [loading,     setLoading]     = useState(true)
  const [error,       setError]       = useState<string | null>(null)
  const [saving,      setSaving]      = useState<string | null>(null)
  const [companyId,   setCompanyId]   = useState<string | null>(null)
  const [myEmpId,     setMyEmpId]     = useState<string | null>(null)
  const [companyName, setCompanyName] = useState('')
  const [logoPreview, setLogoPreview] = useState<string | null>(null)
  const [logoMsg, setLogoMsg] = useState<string | null>(null)

  // ── Branch state ─────────────────────────────────────────────────────────
  const [branches,         setBranches]         = useState<BranchRow[]>([])
  const [newBranchName,    setNewBranchName]    = useState('')
  const [editingBranchId,  setEditingBranchId]  = useState<string | null>(null)
  const [editBranchName,   setEditBranchName]   = useState('')
  const [editBranchAddress, setEditBranchAddress] = useState('')
  const [editBranchLat,    setEditBranchLat]    = useState('')
  const [editBranchLng,    setEditBranchLng]    = useState('')
  const [editBranchRadius, setEditBranchRadius] = useState('100')
  const [branchBusy,       setBranchBusy]       = useState(false)
  const [branchMsg,        setBranchMsg]        = useState<string | null>(null)
  const [geocodeBusy,      setGeocodeBusy]      = useState(false)

  // ── Branch sign-in (company geofence) ────────────────────────────────────
  const [enforceBranchSignIn, setEnforceBranchSignIn] = useState(false)
  const [defaultSignInRadius, setDefaultSignInRadius] = useState('100')
  const [geofenceBusy,        setGeofenceBusy]        = useState(false)
  const [geofenceMsg,         setGeofenceMsg]         = useState<string | null>(null)
  const [leaveDays,           setLeaveDays]           = useState<Record<string, string>>({})
  const [customLeave,         setCustomLeave]         = useState<{ name: string; days: string }[]>([])
  const [newLeaveName,        setNewLeaveName]        = useState('')
  const [newLeaveDays,        setNewLeaveDays]        = useState('')
  const [leaveBusy,           setLeaveBusy]           = useState(false)
  const [leaveMsg,            setLeaveMsg]            = useState<string | null>(null)
  const [leaveErr,            setLeaveErr]            = useState<string | null>(null)

  // ── HR user state ─────────────────────────────────────────────────────────
  const [hrAdmins,         setHrAdmins]         = useState<HrEmployee[]>([])
  const [allEmployees,     setAllEmployees]      = useState<HrEmployee[]>([])
  const [promoteEmployeeId, setPromoteEmployeeId] = useState('')
  const [hrBusy,           setHrBusy]           = useState(false)
  const [enabledModules,   setEnabledModules]   = useState<EnabledModules>({})
  const [modulesBusy,      setModulesBusy]      = useState(false)
  const [modulesMsg,       setModulesMsg]       = useState<string | null>(null)

  // ── Xero state ─────────────────────────────────────────────────────────
  const [xeroConn,           setXeroConn]           = useState<{ tenant_name: string | null } | null>(null)
  const [xeroConnected,      setXeroConnected]      = useState(false)
  const [xeroConnecting,     setXeroConnecting]     = useState(false)
  const [xeroSyncing,        setXeroSyncing]        = useState(false)
  const [xeroPushing,        setXeroPushing]        = useState(false)
  const [xeroMsg,            setXeroMsg]            = useState<string | null>(null)
  const [payrollPeriodStart, setPayrollPeriodStart] = useState('')
  const [payrollPeriodEnd,   setPayrollPeriodEnd]   = useState('')
  const [resendConfigured,   setResendConfigured]   = useState<boolean | null>(null)
  const [resendFrom,         setResendFrom]         = useState<string | null>(null)
  const [resendCheckBusy,    setResendCheckBusy]    = useState(false)

  // ── Billing ─────────────────────────────────────────────────────────────
  const [billing, setBilling] = useState<BillingSummary | null>(null)
  const [billingError, setBillingError] = useState<string | null>(null)
  const [billingLoading, setBillingLoading] = useState(false)
  const [billingCancelled, setBillingCancelled] = useState(false)

  // ── Automations ──────────────────────────────────────────────────────────
  const [automations,      setAutomations]      = useState<CommercialAutomationRule[]>([])
  const [executions,       setExecutions]       = useState<AutomationRuleExecution[]>([])
  const [autoLoading,      setAutoLoading]      = useState(false)
  const [autoToggleBusy,   setAutoToggleBusy]   = useState<string | null>(null)
  // ── AI usage ─────────────────────────────────────────────────────────────
  const [aiUsage,          setAiUsage]          = useState<{
    feature: string; model: string; input_tokens: number; output_tokens: number
    estimated_cost_usd_cents: number; created_at: string; success: boolean
  }[]>([])

  const [tab, setTab] = useState<SettingsTab>('general')

  useEffect(() => { load() }, [])
  // Load automation data when switching to the tab (works whether companyId arrives first or after)
  useEffect(() => {
    if (tab === 'automations' && companyId && automations.length === 0 && !autoLoading) {
      void loadAutomations()
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab, companyId])
  useEffect(() => {
    if (typeof window === 'undefined') return
    const p = new URLSearchParams(window.location.search)
    const fromQuery = parseSettingsTab(p.get('tab'))
    if (fromQuery) setTab(fromQuery)
    const s = p.get('xero')
    if (s === 'connected') {
      setXeroMsg('Xero connected successfully.')
      setTab('integrations')
    }
    if (s === 'error') {
      setXeroMsg('Xero connection failed. Please try again.')
      setTab('integrations')
    }
  }, [])

  function selectTab(next: SettingsTab) {
    setTab(next)
    if (typeof window === 'undefined') return
    const url = new URL(window.location.href)
    url.searchParams.set('tab', next)
    window.history.replaceState({}, '', url.toString())
    if (next === 'automations' && automations.length === 0) {
      void loadAutomations()
    }
  }

  async function loadAutomations() {
    if (!companyId) return
    setAutoLoading(true)
    const supabase = createClient()
    const thirtyDaysAgo = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString()
    const [rulesRes, execRes, aiRes] = await Promise.all([
      supabase
        .from('commercial_automation_rules')
        .select('*')
        .eq('company_id', companyId)
        .order('trigger_type')
        .order('action_type'),
      supabase
        .from('automation_rule_executions')
        .select('*')
        .eq('company_id', companyId)
        .order('executed_at', { ascending: false })
        .limit(30),
      supabase
        .from('ai_usage_log')
        .select('feature, model, input_tokens, output_tokens, estimated_cost_usd_cents, created_at, success')
        .eq('company_id', companyId)
        .gte('created_at', thirtyDaysAgo)
        .order('created_at', { ascending: false })
        .limit(10),
    ])
    setAutomations((rulesRes.data ?? []) as CommercialAutomationRule[])
    setExecutions((execRes.data ?? []) as AutomationRuleExecution[])
    setAiUsage((aiRes.data ?? []) as typeof aiUsage)
    setAutoLoading(false)
  }

  async function toggleAutomation(rule: CommercialAutomationRule) {
    if (autoToggleBusy) return
    setAutoToggleBusy(rule.id)
    const supabase = createClient()
    await supabase
      .from('commercial_automation_rules')
      .update({ is_active: !rule.is_active, updated_at: new Date().toISOString() })
      .eq('id', rule.id)
    setAutomations(prev => prev.map(r => r.id === rule.id ? { ...r, is_active: !r.is_active } : r))
    setAutoToggleBusy(null)
  }

  // ── Load ──────────────────────────────────────────────────────────────────

  async function load() {
    const supabase = createClient()
    const member   = await resolveCurrentMember(supabase)
    if (!member) { setError('not_linked'); setLoading(false); return }

    setCompanyId(member.companyId)
    setMyEmpId(member.employeeId)

    const { data: empData } = await supabase
      .from('employees')
      .select(`${EMPLOYEE_SAFE_SELECT}, companies(*)`)
      .eq('id', member.employeeId)
      .maybeSingle()

    if (!empData) { setLoading(false); return }
    setEmployee(empData as unknown as Employee)
    const co = (empData as unknown as { companies: Company & { custom_settings?: Record<string, unknown> | null } }).companies
    setCompany(co)
    setCompanyName(co.name)
    if (co.logo_url) {
      const { data: signed } = await supabase.storage.from('workforce-media').createSignedUrl(co.logo_url, 3600)
      setLogoPreview(signed?.signedUrl ?? null)
    } else {
      setLogoPreview(null)
    }
    setEnabledModules((co as Company).enabled_modules ?? {})

    const custom = (co.custom_settings ?? {}) as Record<string, unknown>
    const nested = custom.dispatch_settings
    const dispatch: DispatchSettings =
      nested && typeof nested === 'object' && !Array.isArray(nested)
        ? (nested as Record<string, unknown>)
        : custom
    setEnforceBranchSignIn(enforceBranchSignInRadius(dispatch))
    setDefaultSignInRadius(String(branchSignInRadiusMeters(dispatch)))

    const [auditRes, branchRes, allEmpRes] = await Promise.all([
      supabase.from('audit_events').select('*').eq('company_id', member.companyId)
        .order('created_at', { ascending: false }).limit(20),
      supabase.from('branches').select(BRANCH_SELECT)
        .eq('company_id', member.companyId).order('name'),
      supabase.from('employees').select('id, name, surname, email, access_level')
        .eq('company_id', member.companyId).eq('is_active', true).order('name'),
    ])

    // Prefer explicit enabled_modules column if nested select omitted it
    if (!(co as Company).enabled_modules) {
      const { data: coRow } = await supabase
        .from('companies')
        .select('enabled_modules')
        .eq('id', member.companyId)
        .maybeSingle()
      if (coRow?.enabled_modules) setEnabledModules(coRow.enabled_modules as EnabledModules)
    }

    setAuditEvents((auditRes.data ?? []) as AuditEvent[])
    setBranches((branchRes.data ?? []) as BranchRow[])

    const emps = (allEmpRes.data ?? []) as HrEmployee[]
    setAllEmployees(emps)
    setHrAdmins(emps.filter(e => ['owner', 'admin', 'hr', 'manager'].includes(e.access_level)))

    await loadXero(member.companyId)
    await loadBilling(member.companyId)

    const leaveRes = await loadLeaveSettings(supabase, member.companyId)
    if (!leaveRes.ok) {
      setLeaveErr(leaveRes.message)
      setLeaveDays(Object.fromEntries(
        leaveEntitlementFields().map(field => [field.leaveType, String(field.defaultDays)]),
      ))
      setCustomLeave([])
    } else {
      setLeaveErr(null)
      setLeaveDays(Object.fromEntries(
        leaveEntitlementFields().map(field => [
          field.leaveType,
          String(getCompanyAnnualDays(field.leaveType, leaveRes.data)),
        ]),
      ))
      setCustomLeave(readCustomLeaveTypes(leaveRes.data).map(t => ({
        name: t.name,
        days: String(t.days),
      })))
    }
    setLoading(false)
  }

  async function loadBilling(cId: string) {
    setBillingLoading(true)
    setBillingError(null)
    const supabase = createClient()
    const res = await loadCompanyBillingSummary(supabase, cId)
    if (!res.ok) {
      setBilling(null)
      setBillingError(res.message)
    } else {
      setBilling(res.summary)
    }
    setBillingLoading(false)
  }

  async function loadXero(cId: string) {
    const supabase = createClient()
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const { data } = await (supabase.rpc as any)('get_xero_connection_status', { p_company_id: cId })
    if (data) {
      setXeroConnected(data.connected ?? false)
      setXeroConn(data.connected ? { tenant_name: data.tenant_name ?? null } : null)
    }
  }

  // ── Company settings ──────────────────────────────────────────────────────

  async function saveLeaveDays() {
    if (!company || employee?.access_level !== 'owner') return
    setLeaveBusy(true)
    setLeaveMsg(null)
    setLeaveErr(null)
    const daysByType: Record<string, number> = {}
    for (const field of leaveEntitlementFields()) {
      const parsed = parseLeaveDayInput(leaveDays[field.leaveType] ?? '')
      if (parsed == null) {
        setLeaveErr(`${field.label} must be a whole number from 0 to 366.`)
        setLeaveBusy(false)
        return
      }
      daysByType[field.leaveType] = parsed
    }
    const customParsed = parseCustomLeaveTypes(customLeave)
    if (!customParsed.ok) {
      setLeaveErr(customParsed.message)
      setLeaveBusy(false)
      return
    }
    const supabase = createClient()
    const result = await saveLeaveDaySettings(supabase, company.id, daysByType, customParsed.types)
    if (!result.ok) setLeaveErr(result.message)
    else setLeaveMsg('Leave entitlements saved. Leave balances use these days.')
    setLeaveBusy(false)
  }

  function addCustomLeave() {
    if (customLeave.length >= CUSTOM_LEAVE_TYPE_LIMIT) {
      setLeaveErr(`A company can have at most ${CUSTOM_LEAVE_TYPE_LIMIT} additional leave policies.`)
      return
    }
    const nameError = leavePolicyNameError(newLeaveName, customLeave.map(t => t.name))
    if (nameError) {
      setLeaveErr(nameError)
      return
    }
    const days = parseLeaveDayInput(newLeaveDays)
    const name = normalizeLeavePolicyName(newLeaveName)
    if (!name || days == null) {
      setLeaveErr('Enter a policy name and whole days from 0 to 366.')
      return
    }
    setCustomLeave(prev => [...prev, { name, days: String(days) }])
    setNewLeaveName('')
    setNewLeaveDays('')
    setLeaveErr(null)
    setLeaveMsg('Policy added. Save leave days to apply it.')
  }

  function restoreLeaveDefaults() {
    setLeaveMsg(null)
    setLeaveErr(null)
    setLeaveDays(Object.fromEntries(
      leaveEntitlementFields().map(field => [field.leaveType, String(getAnnualDays(field.leaveType))]),
    ))
  }

  async function uploadCompanyLogo(file: File) {
    if (!company || !isHrOrAbove) return
    if (!['image/png', 'image/jpeg'].includes(file.type)) {
      setLogoMsg('Use a PNG or JPEG logo.')
      return
    }
    if (file.size > 2_000_000) {
      setLogoMsg('Use a logo smaller than 2 MB.')
      return
    }
    setSaving('logo')
    setLogoMsg(null)
    const supabase = createClient()
    const ext = file.type === 'image/png' ? 'png' : 'jpg'
    const path = `company_logos/${company.id}/logo.${ext}`
    const { error: uploadError } = await supabase.storage.from('workforce-media').upload(path, file, {
      upsert: true,
      contentType: file.type,
    })
    if (uploadError) {
      setLogoMsg(uploadError.message)
      setSaving(null)
      return
    }
    const { error: saveError } = await supabase.from('companies').update({ logo_url: path }).eq('id', company.id)
    if (saveError) {
      setLogoMsg(saveError.message)
      setSaving(null)
      return
    }
    const { data: signed } = await supabase.storage.from('workforce-media').createSignedUrl(path, 3600)
    setLogoPreview(signed?.signedUrl ?? null)
    setCompany({ ...company, logo_url: path })
    setLogoMsg('Logo saved. It will show on payslip PDFs.')
    setSaving(null)
  }

  async function saveCompanyName() {
    if (!company || !companyName.trim()) return
    setSaving('company')
    const supabase = createClient()
    await supabase.from('companies').update({ name: companyName.trim() })
      .eq('id', company.id)
    await load()
    setSaving(null)
  }

  function toggleMainModule(id: string, value: boolean) {
    const spec = MAIN_MODULE_SPECS.find(s => s.id === id)
    if (!spec) return
    setEnabledModules(prev => buildEnabledModulesMap(prev, mainModuleUpdates(spec, value)))
    setModulesMsg(null)
  }

  async function saveModules() {
    if (!company || !isHrOrAbove) return
    setModulesBusy(true)
    setModulesMsg(null)
    const supabase = createClient()
    const payload = buildEnabledModulesMap(enabledModules, {})
    const { data, error: e } = await supabase.rpc('set_company_enabled_modules', {
      p_company_id: company.id,
      p_modules: payload,
    })
    if (e) {
      setModulesMsg(e.message || 'Failed to save modules')
      setModulesBusy(false)
      return
    }
    const saved = (data as EnabledModules) ?? payload
    setEnabledModules(saved)
    notifyModulesUpdated(company.id, saved)
    setModulesMsg('Modules saved.')
    setModulesBusy(false)
  }

  async function toggleSecurity(field: keyof SecuritySettings, value: boolean) {
    if (!security || !company) return
    setSaving(field as string)
    const supabase = createClient()
    await supabase.from('security_settings').update({ [field]: value }).eq('company_id', company.id)
    setSecurity(prev => prev ? { ...prev, [field]: value } : null)
    setSaving(null)
  }

  // ── Branch management ─────────────────────────────────────────────────────

  async function refreshBranches(cId: string) {
    const supabase = createClient()
    const { data } = await supabase.from('branches').select(BRANCH_SELECT)
      .eq('company_id', cId).order('name')
    setBranches((data ?? []) as BranchRow[])
  }

  function startEditBranch(branch: BranchRow) {
    setEditingBranchId(branch.id)
    setEditBranchName(branch.name)
    setEditBranchAddress(branch.address ?? '')
    setEditBranchLat(branch.latitude != null ? String(branch.latitude) : '')
    setEditBranchLng(branch.longitude != null ? String(branch.longitude) : '')
    setEditBranchRadius(String(branch.radius_meters || 100))
    setBranchMsg(null)
  }

  function cancelEditBranch() {
    setEditingBranchId(null)
    setBranchMsg(null)
  }

  async function createBranch() {
    if (!newBranchName.trim() || !companyId) return
    setBranchBusy(true)
    setBranchMsg(null)
    const supabase = createClient()
    const { error: e } = await supabase.from('branches').insert({
      company_id:    companyId,
      name:          newBranchName.trim(),
      is_active:     true,
      radius_meters: 100,
    })
    if (e) {
      setBranchMsg(e.message)
    } else {
      setNewBranchName('')
      await refreshBranches(companyId)
    }
    setBranchBusy(false)
  }

  async function saveBranch(branchId: string) {
    if (!editBranchName.trim() || !companyId) return
    const latRaw = editBranchLat.trim()
    const lngRaw = editBranchLng.trim()
    const radiusRaw = Number(editBranchRadius)
    const lat = latRaw === '' ? null : Number(latRaw)
    const lng = lngRaw === '' ? null : Number(lngRaw)

    if (latRaw !== '' && (!Number.isFinite(lat) || Math.abs(lat!) > 90)) {
      setBranchMsg('Latitude must be a number between -90 and 90.')
      return
    }
    if (lngRaw !== '' && (!Number.isFinite(lng) || Math.abs(lng!) > 180)) {
      setBranchMsg('Longitude must be a number between -180 and 180.')
      return
    }
    if ((lat == null) !== (lng == null)) {
      setBranchMsg('Set both latitude and longitude, or clear both.')
      return
    }
    if (!Number.isFinite(radiusRaw) || radiusRaw < 25 || radiusRaw > 5000) {
      setBranchMsg('Sign-in radius must be between 25 and 5000 metres.')
      return
    }

    setBranchBusy(true)
    setBranchMsg(null)
    const supabase = createClient()
    const { error: e } = await supabase.from('branches').update({
      name: editBranchName.trim(),
      address: editBranchAddress.trim() || null,
      latitude: lat,
      longitude: lng,
      radius_meters: Math.round(radiusRaw),
    }).eq('id', branchId)

    if (e) {
      setBranchMsg(e.message)
      setBranchBusy(false)
      return
    }
    setEditingBranchId(null)
    await refreshBranches(companyId)
    setBranchBusy(false)
  }

  async function geocodeBranchAddress() {
    if (!editBranchAddress.trim()) {
      setBranchMsg('Enter an address first, then click Find on map.')
      return
    }
    setGeocodeBusy(true)
    setBranchMsg(null)
    const hit = await forwardGeocode(editBranchAddress)
    if (!hit) {
      setBranchMsg('Could not find that address. Try a fuller street address, or enter GPS manually.')
      setGeocodeBusy(false)
      return
    }
    setEditBranchLat(String(hit.latitude))
    setEditBranchLng(String(hit.longitude))
    // Keep the address the user typed; only fill display name when blank.
    if (!editBranchAddress.trim()) setEditBranchAddress(hit.displayName)
    setBranchMsg(`Location found: ${hit.latitude.toFixed(5)}, ${hit.longitude.toFixed(5)}`)
    setGeocodeBusy(false)
  }

  async function useDeviceLocationForBranch() {
    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      setBranchMsg('Location services are not available in this browser.')
      return
    }
    setGeocodeBusy(true)
    setBranchMsg(null)
    navigator.geolocation.getCurrentPosition(
      async pos => {
        const latitude = pos.coords.latitude
        const longitude = pos.coords.longitude
        setEditBranchLat(String(latitude))
        setEditBranchLng(String(longitude))
        const place = await reverseGeocode(latitude, longitude)
        if (place) setEditBranchAddress(place)
        setBranchMsg(`Using device location: ${latitude.toFixed(5)}, ${longitude.toFixed(5)}`)
        setGeocodeBusy(false)
      },
      () => {
        setBranchMsg('Could not read device location. Allow location access, or enter GPS manually.')
        setGeocodeBusy(false)
      },
      { enableHighAccuracy: true, timeout: 20000, maximumAge: 0 },
    )
  }

  async function deleteBranch(branchId: string) {
    if (!window.confirm('Delete this branch? Employees in this branch will be unassigned.')) return
    if (!companyId) return
    setBranchBusy(true)
    setBranchMsg(null)
    const supabase = createClient()
    const { error: e } = await supabase.from('branches').delete().eq('id', branchId)
    if (e) setBranchMsg(e.message)
    else await refreshBranches(companyId)
    setBranchBusy(false)
  }

  async function saveBranchSignInSettings() {
    if (!companyId) return
    const radius = Number(defaultSignInRadius)
    if (!Number.isFinite(radius) || radius < 25 || radius > 5000) {
      setGeofenceMsg('Default radius must be between 25 and 5000 metres.')
      return
    }
    setGeofenceBusy(true)
    setGeofenceMsg(null)
    const supabase = createClient()
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const { data, error: e } = await (supabase.rpc as any)('set_branch_sign_in_settings', {
      p_company_id: companyId,
      p_enforce: enforceBranchSignIn,
      p_radius_meters: Math.round(radius),
    })
    if (e) {
      setGeofenceMsg(e.message)
    } else {
      const dispatch = (data ?? {}) as DispatchSettings
      setEnforceBranchSignIn(enforceBranchSignInRadius(dispatch))
      setDefaultSignInRadius(String(branchSignInRadiusMeters(dispatch)))
      setGeofenceMsg('Branch sign-in settings saved.')
    }
    setGeofenceBusy(false)
  }

  // ── HR user management ────────────────────────────────────────────────────

  function refreshElevatedStaff(emps: HrEmployee[]) {
    setAllEmployees(emps)
    setHrAdmins(emps.filter(e => ['owner', 'admin', 'hr', 'manager'].includes(e.access_level)))
  }

  /** Owner-only: grant company Admin (owner-equivalent ops). */
  async function promoteToCompanyAdmin() {
    if (!promoteEmployeeId || !companyId || !isOwner) return
    setHrBusy(true)
    setError(null)
    const supabase = createClient()
    const { error: e } = await supabase.rpc('set_employee_role', {
      p_company_id:  companyId,
      p_employee_id: promoteEmployeeId,
      p_new_role:    'admin',
    })
    if (e) setError(e.message)
    setPromoteEmployeeId('')
    const { data } = await supabase.from('employees').select('id, name, surname, email, access_level')
      .eq('company_id', companyId).eq('is_active', true).order('name')
    refreshElevatedStaff((data ?? []) as HrEmployee[])
    setHrBusy(false)
  }

  /** Owner or Admin: grant HR. */
  async function promoteToHr() {
    if (!promoteEmployeeId || !companyId || !isOwnerOrAdminAccess) return
    setHrBusy(true)
    setError(null)
    const supabase = createClient()
    const { error: e } = await supabase.rpc('set_employee_role', {
      p_company_id:  companyId,
      p_employee_id: promoteEmployeeId,
      p_new_role:    'hr',
    })
    if (e) setError(e.message)
    setPromoteEmployeeId('')
    const { data } = await supabase.from('employees').select('id, name, surname, email, access_level')
      .eq('company_id', companyId).eq('is_active', true).order('name')
    refreshElevatedStaff((data ?? []) as HrEmployee[])
    setHrBusy(false)
  }

  async function demoteFromAdmin(empId: string) {
    if (empId === myEmpId) return // self-demotion guard
    if (!window.confirm('Remove elevated access for this employee? They will become a normal employee.')) return
    if (!companyId) return
    setHrBusy(true)
    setError(null)
    const supabase = createClient()
    const { error: e } = await supabase.rpc('set_employee_role', {
      p_company_id:  companyId,
      p_employee_id: empId,
      p_new_role:    'employee',
    })
    if (e) setError(e.message)
    const { data } = await supabase.from('employees').select('id, name, surname, email, access_level')
      .eq('company_id', companyId).eq('is_active', true).order('name')
    refreshElevatedStaff((data ?? []) as HrEmployee[])
    setHrBusy(false)
  }

  // ── Xero ─────────────────────────────────────────────────────────────────

  async function connectXero() {
    if (!companyId) return
    setXeroConnecting(true)
    setXeroMsg(null)
    const supabase = createClient()
    const tok = (await supabase.auth.getSession()).data.session?.access_token ?? ''
    const res = await fetch(
      `${process.env.NEXT_PUBLIC_SUPABASE_URL}/functions/v1/xero-oauth-start`,
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${tok}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ company_id: companyId, full: true }),
      },
    )
    const data = await res.json()
    if (data.auth_url) {
      window.location.href = data.auth_url
    } else {
      setXeroMsg(data.error ?? 'Failed to start Xero connection.')
      setXeroConnecting(false)
    }
  }

  async function syncXeroContacts() {
    if (!companyId) return
    setXeroSyncing(true)
    setXeroMsg(null)
    const supabase = createClient()
    const tok = (await supabase.auth.getSession()).data.session?.access_token ?? ''
    const res = await fetch(
      `${process.env.NEXT_PUBLIC_SUPABASE_URL}/functions/v1/xero-sync-contacts`,
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${tok}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ company_id: companyId }),
      },
    )
    const data = await res.json().catch(() => ({}))
    setXeroMsg(res.ok
      ? `Sent ${data.synced ?? 0} clients and suppliers to Xero${data.linked_existing ? ` (${data.linked_existing} matched to contacts already in Xero, no duplicates)` : ''}.${data.failed_count ? ` ${data.failed_count} could not be sent: ${(data.failed ?? []).slice(0, 3).map((f: { name: string | null; error: string }) => `${f.name}: ${f.error}`).join('; ')}` : ''}`
      : (data.error ?? 'Sync failed.'))
    setXeroSyncing(false)
  }

  async function pushPayroll() {
    if (!companyId || !payrollPeriodStart || !payrollPeriodEnd) {
      setXeroMsg('Select a pay period first.')
      return
    }
    setXeroPushing(true)
    setXeroMsg(null)
    const supabase = createClient()
    const tok = (await supabase.auth.getSession()).data.session?.access_token ?? ''
    const res = await fetch(
      `${process.env.NEXT_PUBLIC_SUPABASE_URL}/functions/v1/xero-push-payroll`,
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${tok}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          company_id:   companyId,
          period_start: payrollPeriodStart,
          period_end:   payrollPeriodEnd,
        }),
      },
    )
    const data = await res.json()
    setXeroMsg(res.ok
      ? (data.message ?? `Pushed ${data.pushed} payslip${data.pushed === 1 ? '' : 's'} to Xero as Draft Manual Journals.`)
      : (data.error ?? 'Push failed.'))
    setXeroPushing(false)
  }

  // ── Derived ───────────────────────────────────────────────────────────────

  const isOwner              = employee?.access_level === 'owner'
  const isOwnerOrAdminAccess = isOwnerOrAdmin(employee?.access_level)
  const isHrOrAbove          = accessIsHrOrAbove(employee?.access_level)
    || employee?.access_level === 'manager'
  const promotable           = allEmployees.filter(e => !hrAdmins.find(a => a.id === e.id))

  // ── Guards ────────────────────────────────────────────────────────────────

  if (loading) {
    return (
      <div className="flex items-center justify-center h-64">
        <span className="text-[14px] text-text-secondary">Loading…</span>
      </div>
    )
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

  // ── Render ────────────────────────────────────────────────────────────────

  const inputCls = 'w-full h-10 px-3 bg-background border border-border rounded-lg text-[13px] text-text-primary focus:outline-none focus:ring-2 focus:ring-primary/30'
  const visibleTabs = SETTINGS_TABS.filter(t => !t.hrOnly || isHrOrAbove)
  const activeTab = visibleTabs.some(t => t.key === tab) ? tab : 'general'

  return (
    <div className="h-full flex flex-col min-h-0">
      <div className="px-4 sm:px-6 pt-5 pb-0 shrink-0">
        <h1 className="text-[22px] font-semibold text-text-primary mb-4">Settings</h1>
        <div className="flex gap-1 border-b border-divider overflow-x-auto">
          {visibleTabs.map(t => (
            <button
              key={t.key}
              type="button"
              onClick={() => selectTab(t.key)}
              className={`h-10 px-3 sm:px-4 text-[13px] font-medium border-b-2 -mb-px whitespace-nowrap transition-colors ${
                activeTab === t.key
                  ? 'border-primary text-primary'
                  : 'border-transparent text-text-secondary hover:text-text-primary'
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>
      </div>

      <div className="flex-1 overflow-y-auto px-4 sm:px-6 py-5 pb-16">
        <div className="max-w-3xl">

      {activeTab === 'general' && company && (
        <CompanyProfileSettings
          company={company}
          isOwner={isOwner}
          isHrOrAbove={isHrOrAbove}
          onSaved={next => { setCompany(prev => (prev ? { ...prev, ...next } : prev)); setCompanyName(next.name) }}
        />
      )}
      {activeTab === 'general' && companyId && <EmailDomainSettings companyId={companyId} canEdit={isHrOrAbove} />}

      {activeTab === 'money' && company && (
        <MoneySettings company={company} xeroConnected={xeroConnected} onOpenTab={t => selectTab(t)} canEdit={isHrOrAbove}
          setup={typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('setup') === '1'} />
      )}

      {activeTab === 'billing' && isHrOrAbove && (
        <Section title="Subscription" icon="payments">
          <div className="flex flex-col gap-4">
            <p className="text-[13px] text-text-secondary">
              {billing?.billable === false
                ? 'This is KaiSync’s own company. It is not billed.'
                : 'Your plan and the live amount. Each box shows what is included, and the price per month after that.'}
            </p>
            {billingLoading && (
              <p className="text-[13px] text-text-secondary">Calculating…</p>
            )}
            {billingError && (
              <p className="text-[13px] text-danger">{billingError}</p>
            )}
            {companyId && billing?.billable !== false && <BillingPayments companyId={companyId} companyName={company?.name ?? companyName ?? undefined} onCancelledChange={setBillingCancelled} />}
            {billing && !billingLoading && companyId && billing.billable !== false && !billingCancelled && (
              <PlanPicker companyId={companyId} summary={billing} canManage={isHrOrAbove} onChanged={() => void loadBilling(companyId)} />
            )}
            {billing && !billingLoading && (
              <>
                <div className="rounded-lg border border-border bg-surface-elevated p-4">
                  <p className="text-[12px] text-text-secondary uppercase tracking-wide">
                    {billing.billing_cycle === 'annual' ? 'Amount due yearly' : 'Amount due monthly'}
                  </p>
                  <p className="text-[28px] font-semibold text-text-primary mt-1">
                    {formatZar(Number(billing.cycle_total ?? billing.monthly_charge))}
                  </p>
                  <p className="text-[13px] text-text-secondary mt-1">
                    {billing.plan_name} · {billing.billing_cycle === 'annual' ? 'annual' : 'monthly'} · {billing.status === 'trialing' ? 'free trial' : `status ${billing.status}`}
                    {billing.status === 'trialing' && billing.trial_ends_at ? ` · trial ends ${billing.trial_ends_at.slice(0, 10)}` : ''}
                    {billing.status !== 'trialing' && billing.next_billing_date ? ` · next bill ${billing.next_billing_date}` : ''}
                    {billing.billing_cycle === 'annual' && billing.annual_period_end ? ` · paid up to ${billing.annual_period_end}` : ''}
                  </p>
                </div>
                <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                  <MeterCard
                    label="Employees"
                    count={billing.employees.count}
                    included={billing.employees.included}
                    overage={billing.employees.overage}
                    unitPrice={billing.employees.unit_price}
                    limit={billing.max_employees ?? null}
                    billable={billing.billable !== false}
                  />
                  <MeterCard
                    label="Portal contractors"
                    count={billing.contractors.count}
                    included={billing.contractors.included}
                    overage={billing.contractors.overage}
                    unitPrice={billing.contractors.unit_price}
                    billable={billing.billable !== false}
                  />
                  <MeterCard
                    label="Client portals"
                    count={billing.client_portals.count}
                    included={billing.client_portals.included}
                    overage={billing.client_portals.overage}
                    unitPrice={billing.client_portals.unit_price}
                    billable={billing.billable !== false}
                  />
                  <MeterCard
                    label="Properties"
                    count={billing.properties.count}
                    included={billing.properties.included}
                    overage={billing.properties.overage}
                    unitPrice={billing.properties.unit_price}
                    billable={billing.billable !== false}
                  />
                  <MeterCard
                    label="Farms"
                    count={billing.farms.count}
                    included={billing.farms.included}
                    overage={billing.farms.overage}
                    unitPrice={billing.farms.unit_price}
                    billable={billing.billable !== false}
                  />
                  <div className="rounded-lg border border-border p-3">
                    <p className="text-[12px] text-text-secondary">Also included</p>
                    <p className="text-[13px] font-medium text-text-primary mt-1 leading-snug">
                      Workforce, jobs and projects, clients, contractors, supply and assets, incidents, reports, and My PA
                    </p>
                    <p className="text-[11px] text-text-secondary mt-1">
                      {billing.billable === false ? 'Not billed' : 'In the base price, even when switched off'}
                    </p>
                  </div>
                </div>
                <div className="flex flex-col gap-2 border-t border-divider pt-3">
                  {(billing.lines ?? []).filter(line => line.kind !== 'price_list').map((line, i) => (
                    <div key={i} className="flex items-center justify-between gap-3 text-[13px]">
                      <span className="text-text-secondary">{line.description}</span>
                      <span className="font-medium text-text-primary shrink-0">{formatZar(Number(line.amount) * (billing.billing_cycle === 'annual' ? 12 : 1))}</span>
                    </div>
                  ))}
                  {billing.billing_cycle === 'annual' && (
                    <p className="text-[11.5px] text-text-secondary -mt-1">Amounts above are for 12 months.</p>
                  )}
                  {Number(billing.discount ?? 0) > 0 && (
                    <div className="flex items-center justify-between gap-3 text-[13px]">
                      <span className="text-emerald-700">{billing.discount_label ?? 'Annual discount'}</span>
                      <span className="font-medium text-emerald-700 shrink-0">−{formatZar(Number(billing.discount))}</span>
                    </div>
                  )}
                  {Number(billing.vat ?? 0) > 0 && (
                    <div className="flex items-center justify-between gap-3 text-[13px]">
                      <span className="text-text-secondary">VAT</span>
                      <span className="font-medium text-text-primary shrink-0">{formatZar(Number(billing.vat))}</span>
                    </div>
                  )}
                  {billing.cycle_total != null && (
                    <div className="flex items-center justify-between gap-3 text-[13px] border-t border-divider pt-2 font-semibold">
                      <span className="text-text-primary">Total {billing.billing_cycle === 'annual' ? 'per year' : 'per month'}</span>
                      <span className="text-text-primary shrink-0">{formatZar(Number(billing.cycle_total))}</span>
                    </div>
                  )}
                </div>
                <button
                  type="button"
                  onClick={() => companyId && loadBilling(companyId)}
                  disabled={billingLoading}
                  className="self-start h-9 px-4 rounded-md border border-border text-[13px] font-semibold text-text-primary hover:bg-surface-elevated disabled:opacity-50"
                >
                  Refresh
                </button>
              </>
            )}
          </div>
        </Section>
      )}

      {activeTab === 'modules' && (
        <Section title="Modules" icon="extension">
          <div className="flex flex-col gap-1">
            <p className="text-[13px] text-text-secondary mb-2">
              Each switch turns a whole section of the menu on or off, with everything under it. Overview is always on.
              Properties and Farms are charged on top of the subscription.
            </p>
            {MAIN_MODULE_SPECS.map(spec => (
              <Toggle
                key={spec.id}
                label={spec.extraCharge ? `${spec.title} · extra charge` : spec.title}
                description={spec.description}
                checked={isMainModuleEnabled(enabledModules, spec)}
                onChange={v => toggleMainModule(spec.id, v)}
                disabled={!isHrOrAbove || modulesBusy}
              />
            ))}
            {modulesMsg && (
              <p className={`text-[12px] mt-2 ${modulesMsg.includes('Failed') ? 'text-danger' : 'text-text-secondary'}`}>
                {modulesMsg}
              </p>
            )}
            {isHrOrAbove && (
              <button
                onClick={saveModules}
                disabled={modulesBusy}
                className="self-start mt-3 h-9 px-4 rounded-md bg-primary text-white text-[13px] font-semibold hover:bg-primary-dark disabled:opacity-50 transition-colors"
              >
                {modulesBusy ? 'Saving…' : 'Save Modules'}
              </button>
            )}
          </div>
        </Section>
      )}

      {activeTab === 'security' && (
        <>
          <Section title="Security" icon="security">
            <div className="flex flex-col gap-4">
              <Toggle
                label="Require step-up verification for sensitive actions"
                description="Users must re-authenticate before making privileged changes."
                checked={security?.step_up_required ?? false}
                onChange={v => toggleSecurity('step_up_required', v)}
                disabled={!isOwner || saving === 'step_up_required'}
              />
              <Toggle
                label="Require portal code for punch-in"
                description="Employees must enter their portal code to clock in."
                checked={security?.require_portal_code_for_punch ?? false}
                onChange={v => toggleSecurity('require_portal_code_for_punch', v)}
                disabled={!isOwner || saving === 'require_portal_code_for_punch'}
              />
              <RowInfo label="Session timeout" value={`${security?.session_timeout_minutes ?? '—'} minutes`} />
              <RowInfo label="Lockout threshold" value={`${security?.lockout_threshold ?? '—'} failed attempts`} />
            </div>
          </Section>

          <Section title="Portal Codes" icon="vpn_key">
            <div className="flex flex-col gap-3">
              <p className="text-[13px] text-text-secondary">
                Employee, contractor, and client portal access use permanent per-record codes.
                Turn off Portal user on that record to revoke access — codes are not rotated or expired.
              </p>
              <div className="flex items-center justify-between py-3 border-b border-divider">
                <div>
                  <p className="text-[13px] font-medium text-text-primary">Employee Portal Code</p>
                  <p className="text-[12px] text-text-secondary">
                    Company-wide employee portal rotation is not available here yet. Manage employee
                    access from employee records.
                  </p>
                </div>
              </div>
              <div className="flex items-center justify-between py-3 border-b border-divider">
                <div>
                  <p className="text-[13px] font-medium text-text-primary">Contractor Portal Code</p>
                  <p className="text-[12px] text-text-secondary">
                    Each contractor has a permanent code assigned at create (or first portal enable).
                    Codes are not rotated — turn off Portal user on the contractor to revoke access.
                  </p>
                </div>
                {isHrOrAbove && (
                  <Link
                    href="/dashboard/contractors"
                    className="h-8 px-3 rounded-md border border-border text-text-primary text-[12px] font-semibold hover:bg-surface-elevated transition-colors inline-flex items-center"
                  >
                    Open Contractors
                  </Link>
                )}
              </div>
              <div className="flex items-center justify-between py-3">
                <div>
                  <p className="text-[13px] font-medium text-text-primary">Client Portal Code</p>
                  <p className="text-[12px] text-text-secondary">
                    Each client has a permanent C#### code assigned when Portal user is enabled.
                    Codes are not rotated — turn off Portal user on the client to revoke access.
                  </p>
                </div>
                {isHrOrAbove && (
                  <Link
                    href="/dashboard/clients"
                    className="h-8 px-3 rounded-md border border-border text-text-primary text-[12px] font-semibold hover:bg-surface-elevated transition-colors inline-flex items-center"
                  >
                    Open Clients
                  </Link>
                )}
              </div>
            </div>
          </Section>

          <Section title="Active Sessions" icon="devices">
            <p className="text-[13px] text-text-secondary">
              View and revoke active employee portal sessions in{' '}
              <Link href="/dashboard/active-sessions" className="text-primary underline">
                Active Sessions
              </Link>.
            </p>
          </Section>
        </>
      )}

      {activeTab === 'organisation' && isHrOrAbove && (
        <>
          {companyId && <EmployeeNumberSettingsCard companyId={companyId} />}
          <Section title="Branch sign-in" icon="my_location">
            <div className="flex flex-col gap-3">
              <p className="text-[13px] text-text-secondary">
                When enabled, employees must be within their assigned branch radius to clock in.
                Set each branch address below, then assign employees to a branch on their profile.
              </p>
              <label className="flex items-center gap-2 text-[13px] text-text-primary cursor-pointer">
                <input
                  type="checkbox"
                  checked={enforceBranchSignIn}
                  onChange={e => { setEnforceBranchSignIn(e.target.checked); setGeofenceMsg(null) }}
                  className="rounded border-border"
                />
                Require clock-in at assigned branch location
              </label>
              <div className="flex flex-wrap items-end gap-2">
                <div className="min-w-[140px]">
                  <label className="block text-[11px] text-text-secondary mb-1">Default radius (metres)</label>
                  <input
                    type="number"
                    min={25}
                    max={5000}
                    step={1}
                    value={defaultSignInRadius}
                    onChange={e => { setDefaultSignInRadius(e.target.value); setGeofenceMsg(null) }}
                    className={inputCls}
                  />
                </div>
                <button
                  onClick={saveBranchSignInSettings}
                  disabled={geofenceBusy}
                  className="h-10 px-4 rounded-lg bg-primary text-white text-[13px] font-semibold hover:bg-primary-dark disabled:opacity-50 transition-colors"
                >
                  {geofenceBusy ? 'Saving…' : 'Save sign-in rules'}
                </button>
              </div>
              {geofenceMsg && (
                <p className={`text-[12px] ${geofenceMsg.includes('saved') ? 'text-success' : 'text-error'}`}>
                  {geofenceMsg}
                </p>
              )}
            </div>
          </Section>

          <Section title="Branch Management" icon="account_tree">
            <div className="flex flex-col gap-3">
              <p className="text-[13px] text-text-secondary">
                Branches are physical locations. Edit a branch to set its address, GPS pin, and sign-in radius.
              </p>

              <div className="flex gap-2">
                <input
                  type="text"
                  value={newBranchName}
                  onChange={e => setNewBranchName(e.target.value)}
                  onKeyDown={e => e.key === 'Enter' && createBranch()}
                  placeholder="New branch name…"
                  className={inputCls}
                />
                <button
                  onClick={createBranch}
                  disabled={!newBranchName.trim() || branchBusy}
                  className="h-10 px-4 rounded-lg bg-primary text-white text-[13px] font-semibold hover:bg-primary-dark disabled:opacity-50 transition-colors shrink-0"
                >
                  {branchBusy ? '…' : 'Add'}
                </button>
              </div>

              {branchMsg && (
                <p className={`text-[12px] ${branchMsg.startsWith('Location found') || branchMsg.startsWith('Using device') ? 'text-success' : 'text-error'}`}>
                  {branchMsg}
                </p>
              )}

              {branches.length === 0 ? (
                <p className="text-[13px] text-text-disabled py-2">No branches yet.</p>
              ) : (
                <div className="border border-divider rounded-lg overflow-hidden">
                  {branches.map(branch => (
                    <div key={branch.id} className="px-3 py-2.5 border-b border-divider last:border-0">
                      {editingBranchId === branch.id ? (
                        <div className="flex flex-col gap-2.5">
                          <div>
                            <label className="block text-[11px] text-text-secondary mb-1">Name</label>
                            <input
                              value={editBranchName}
                              onChange={e => setEditBranchName(e.target.value)}
                              className={inputCls}
                              autoFocus
                            />
                          </div>
                          <div>
                            <label className="block text-[11px] text-text-secondary mb-1">Address</label>
                            <input
                              value={editBranchAddress}
                              onChange={e => setEditBranchAddress(e.target.value)}
                              placeholder="Street, suburb, city…"
                              className={inputCls}
                            />
                          </div>
                          <div className="flex flex-wrap gap-2">
                            <button
                              type="button"
                              onClick={geocodeBranchAddress}
                              disabled={geocodeBusy || !editBranchAddress.trim()}
                              className="h-8 px-3 rounded text-[12px] font-semibold border border-border text-text-secondary hover:text-primary hover:border-primary disabled:opacity-50 transition-colors"
                            >
                              {geocodeBusy ? 'Looking up…' : 'Find on map'}
                            </button>
                            <button
                              type="button"
                              onClick={useDeviceLocationForBranch}
                              disabled={geocodeBusy}
                              className="h-8 px-3 rounded text-[12px] font-semibold border border-border text-text-secondary hover:text-primary hover:border-primary disabled:opacity-50 transition-colors"
                            >
                              Use my location
                            </button>
                          </div>
                          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                            <div>
                              <label className="block text-[11px] text-text-secondary mb-1">Latitude</label>
                              <input
                                type="number"
                                step="any"
                                value={editBranchLat}
                                onChange={e => setEditBranchLat(e.target.value)}
                                placeholder="-25.74…"
                                className={inputCls}
                              />
                            </div>
                            <div>
                              <label className="block text-[11px] text-text-secondary mb-1">Longitude</label>
                              <input
                                type="number"
                                step="any"
                                value={editBranchLng}
                                onChange={e => setEditBranchLng(e.target.value)}
                                placeholder="28.18…"
                                className={inputCls}
                              />
                            </div>
                            <div>
                              <label className="block text-[11px] text-text-secondary mb-1">Radius (m)</label>
                              <input
                                type="number"
                                min={25}
                                max={5000}
                                step={1}
                                value={editBranchRadius}
                                onChange={e => setEditBranchRadius(e.target.value)}
                                className={inputCls}
                              />
                            </div>
                          </div>
                          <div className="flex flex-wrap gap-2 pt-1">
                            <button
                              onClick={() => saveBranch(branch.id)}
                              disabled={!editBranchName.trim() || branchBusy}
                              className="h-8 px-3 rounded text-[12px] font-semibold bg-primary text-white hover:bg-primary-dark disabled:opacity-50 transition-colors"
                            >
                              {branchBusy ? 'Saving…' : 'Save'}
                            </button>
                            <button
                              onClick={cancelEditBranch}
                              disabled={branchBusy}
                              className="h-8 px-3 rounded text-[12px] text-text-secondary border border-border hover:text-text-primary transition-colors"
                            >
                              Cancel
                            </button>
                          </div>
                        </div>
                      ) : (
                        <div className="flex items-start gap-2">
                          <div className="flex-1 min-w-0">
                            <div className="flex items-center gap-2 flex-wrap">
                              <span className="text-[13px] font-medium text-text-primary">{branch.name}</span>
                              {!branch.is_active && (
                                <span className="text-[11px] text-text-disabled px-1.5 py-0.5 rounded bg-background border border-border">Inactive</span>
                              )}
                              {branchHasLocation(branch) ? (
                                <span className="text-[11px] text-success px-1.5 py-0.5 rounded bg-success/10 border border-success/20">
                                  Location set · {Math.round(branch.radius_meters)}m
                                </span>
                              ) : (
                                <span className="text-[11px] text-warning px-1.5 py-0.5 rounded bg-warning/10 border border-warning/20">
                                  No GPS yet
                                </span>
                              )}
                            </div>
                            <p className="text-[12px] text-text-secondary mt-0.5 truncate">
                              {branch.address?.trim()
                                || (branchHasLocation(branch)
                                  ? `${branch.latitude!.toFixed(5)}, ${branch.longitude!.toFixed(5)}`
                                  : 'Add an address so employees can clock in at this site.')}
                            </p>
                          </div>
                          <button
                            onClick={() => startEditBranch(branch)}
                            className="h-8 px-3 rounded text-[12px] text-text-secondary border border-border hover:text-primary hover:border-primary transition-colors shrink-0"
                          >
                            Edit
                          </button>
                          <button
                            onClick={() => deleteBranch(branch.id)}
                            disabled={branchBusy}
                            className="h-8 px-3 rounded text-[12px] font-medium text-error border border-error/30 hover:bg-error-dark disabled:opacity-50 transition-colors shrink-0"
                          >
                            Delete
                          </button>
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>
          </Section>

          {isOwnerOrAdminAccess && (
            <Section title="Company access" icon="admin_panel_settings">
              <div className="flex flex-col gap-3">
                <p className="text-[13px] text-text-secondary">
                  <strong>Admin</strong> has the same day-to-day access as Owner (all employees, payroll, settings)
                  except company ownership / billing transfer.
                  <strong> HR</strong> manages people and payroll; <strong>Manager</strong> is team-scoped.
                </p>

                {hrAdmins.length === 0 ? (
                  <p className="text-[13px] text-text-disabled py-2">No elevated users found.</p>
                ) : (
                  <div className="border border-divider rounded-lg overflow-hidden">
                    {hrAdmins.map(emp => {
                      const isMe    = emp.id === myEmpId
                      const isOwnerRow = emp.access_level === 'owner'
                      const isAdminRow = emp.access_level === 'admin'
                      const canDemote = !isOwnerRow && !isMe && (
                        isOwner || (isOwnerOrAdminAccess && emp.access_level !== 'admin')
                      )
                      return (
                        <div key={emp.id} className="flex items-center justify-between px-3 py-2.5 border-b border-divider last:border-0 gap-3">
                          <div className="min-w-0">
                            <p className="text-[13px] font-medium text-text-primary truncate">
                              {emp.name} {emp.surname}
                              {isMe && <span className="ml-1.5 text-[11px] text-text-disabled font-normal">(you)</span>}
                            </p>
                            <p className="text-[11px] text-text-secondary">
                              {emp.email ?? '—'} · <span className="capitalize">{emp.access_level}</span>
                            </p>
                          </div>
                          {canDemote && (
                            <button
                              onClick={() => demoteFromAdmin(emp.id)}
                              disabled={hrBusy}
                              className="h-8 px-3 rounded text-[12px] text-error border border-error/30 hover:bg-error-dark disabled:opacity-50 transition-colors shrink-0"
                            >
                              Remove access
                            </button>
                          )}
                          {(isOwnerRow || isAdminRow || isMe) && !canDemote && (
                            <span className="text-[11px] text-text-disabled shrink-0">
                              {isOwnerRow ? 'Owner' : isAdminRow && !isOwner ? 'Admin' : 'Self'}
                            </span>
                          )}
                        </div>
                      )
                    })}
                  </div>
                )}

                {promotable.length > 0 && (
                  <div className="flex flex-wrap gap-2 items-center pt-1">
                    <select
                      value={promoteEmployeeId}
                      onChange={e => setPromoteEmployeeId(e.target.value)}
                      className="flex-1 min-w-[180px] h-10 px-3 bg-background border border-border rounded-lg text-[13px] text-text-primary focus:outline-none focus:ring-2 focus:ring-primary/30"
                    >
                      <option value="">Select employee to promote…</option>
                      {promotable.map(e => (
                        <option key={e.id} value={e.id}>{e.name} {e.surname}</option>
                      ))}
                    </select>
                    {isOwner && (
                      <button
                        onClick={promoteToCompanyAdmin}
                        disabled={!promoteEmployeeId || hrBusy}
                        className="h-10 px-4 rounded-lg bg-primary text-white text-[13px] font-semibold hover:bg-primary-dark disabled:opacity-50 transition-colors shrink-0"
                      >
                        {hrBusy ? '…' : 'Grant Admin'}
                      </button>
                    )}
                    <button
                      onClick={promoteToHr}
                      disabled={!promoteEmployeeId || hrBusy}
                      className="h-10 px-4 rounded-lg border border-border text-[13px] font-semibold text-text-primary hover:border-primary hover:text-primary disabled:opacity-50 transition-colors shrink-0"
                    >
                      {hrBusy ? '…' : 'Grant HR'}
                    </button>
                  </div>
                )}
              </div>
            </Section>
          )}
        </>
      )}

      {activeTab === 'integrations' && (
        <Section title="Integrations" icon="hub">
          <div className="flex flex-col gap-3">
            <div className="flex items-center justify-between py-2 border-b border-divider gap-3">
              <div className="min-w-0">
                <p className="text-[13px] font-medium text-text-primary">Outbound email (Resend)</p>
                <p className="text-[12px] text-text-secondary">
                  Money Quotes try server send first. Without{' '}
                  <span className="font-mono text-[11px]">RESEND_API_KEY</span>
                  {resendFrom ? <> (from {resendFrom})</> : null}
                  , send falls back to mailto + PDF. Optional{' '}
                  <span className="font-mono text-[11px]">NOTIFY_FROM_EMAIL</span>.
                </p>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <p className={`text-[12px] italic ${
                  resendConfigured === true
                    ? 'text-success'
                    : resendConfigured === false
                      ? 'text-text-disabled'
                      : 'text-text-disabled'
                }`}>
                  {resendConfigured === true
                    ? 'Resend ready'
                    : resendConfigured === false
                      ? 'Mailto fallback'
                      : 'Status unknown'}
                </p>
                <button
                  type="button"
                  disabled={resendCheckBusy}
                  onClick={() => {
                    void (async () => {
                      setResendCheckBusy(true)
                      const supabase = createClient()
                      const status = await checkQuoteEmailConfigured(supabase)
                      setResendConfigured(status.configured)
                      setResendFrom(status.from ?? null)
                      setResendCheckBusy(false)
                    })()
                  }}
                  className="h-8 px-3 rounded-md border border-border text-[12px] font-medium text-text-primary hover:bg-surface-elevated disabled:opacity-50"
                >
                  {resendCheckBusy ? '…' : 'Check'}
                </button>
              </div>
            </div>
            <div className="flex items-center justify-between py-2 border-b border-divider">
              <div>
                <p className="text-[13px] font-medium text-text-primary">SAGE Payroll</p>
                <p className="text-[12px] text-text-secondary">Export payroll data to SAGE</p>
              </div>
              <p className="text-[12px] text-text-disabled italic">Coming soon</p>
            </div>
            <div className="flex flex-col gap-3 py-2">
              <div className="flex items-center justify-between">
                <div>
                  <p className="text-[13px] font-medium text-text-primary">Xero</p>
                  <p className="text-[12px] text-text-secondary">
                    {xeroConnected
                      ? `Connected to ${xeroConn?.tenant_name ?? 'Xero'}`
                      : 'Clients, suppliers, invoices, bills, payments and payroll to Xero'}
                  </p>
                </div>
                {isOwner && (
                  xeroConnected ? (
                    <span className="flex items-center gap-1.5 text-[12px] font-semibold text-success">
                      <span className="material-icons text-[14px]">check_circle</span>Connected
                    </span>
                  ) : (
                    <button
                      onClick={connectXero}
                      disabled={xeroConnecting}
                      className="h-8 px-3 rounded-md bg-primary text-white text-[12px] font-semibold hover:bg-primary-dark disabled:opacity-50 transition-colors"
                    >
                      {xeroConnecting ? 'Connecting…' : 'Connect Xero'}
                    </button>
                  )
                )}
              </div>

              {xeroConnected && isOwner && (
                <>
                  <div className="flex items-center justify-between pt-2 border-t border-divider">
                    <div>
                      <p className="text-[13px] font-medium text-text-primary">Sync Contacts</p>
                      <p className="text-[12px] text-text-secondary">Send all clients and suppliers to Xero now (matches existing Xero contacts, no duplicates)</p>
                    </div>
                    <button
                      onClick={syncXeroContacts}
                      disabled={xeroSyncing}
                      className="h-8 px-3 rounded-md bg-surface border border-border text-[12px] font-semibold text-text-secondary hover:border-primary hover:text-primary disabled:opacity-50 transition-colors"
                    >
                      {xeroSyncing ? 'Syncing…' : 'Sync Now'}
                    </button>
                  </div>

                  <div className="flex flex-col gap-2 pt-2 border-t border-divider">
                    <div>
                      <p className="text-[13px] font-medium text-text-primary">Push Payroll</p>
                      <p className="text-[12px] text-text-secondary">
                        Push approved payslips as Draft Manual Journals in Xero (idempotent; accountant posts in Xero)
                      </p>
                    </div>
                    <div className="flex gap-2 items-center flex-wrap">
                      <input
                        type="date"
                        value={payrollPeriodStart}
                        onChange={e => setPayrollPeriodStart(e.target.value)}
                        className={inputCls}
                      />
                      <span className="text-[12px] text-text-disabled shrink-0">to</span>
                      <input
                        type="date"
                        value={payrollPeriodEnd}
                        onChange={e => setPayrollPeriodEnd(e.target.value)}
                        className={inputCls}
                      />
                      <button
                        onClick={pushPayroll}
                        disabled={xeroPushing || !payrollPeriodStart || !payrollPeriodEnd}
                        className="h-10 px-4 rounded-lg bg-primary text-white text-[13px] font-semibold hover:bg-primary-dark disabled:opacity-50 transition-colors shrink-0"
                      >
                        {xeroPushing ? '…' : 'Push'}
                      </button>
                    </div>
                  </div>
                </>
              )}

              {xeroConnected && companyId && (
                <XeroSyncPanel companyId={companyId} canManage={isOwner || isHrOrAbove} onReconnect={connectXero} />
              )}

              {xeroMsg && (
                <p className={`text-[12px] ${
                  xeroMsg.toLowerCase().includes('fail') ||
                  xeroMsg.toLowerCase().includes('error') ||
                  xeroMsg.toLowerCase().includes('failed')
                    ? 'text-error' : 'text-text-secondary'
                }`}>
                  {xeroMsg}
                </p>
              )}
            </div>
          </div>
        </Section>
      )}

      {activeTab === 'automations' && (
        <Section title="Automation Rules" icon="bolt">
          <p className="text-[13px] text-text-secondary mb-4">
            Rules run in the background when their trigger fires. Money Quotes also offer the same follow-ups manually after accept
            (project, invoice, RFQ). Keep rules off unless you want drafts created automatically.
          </p>
          <div className="flex flex-wrap gap-3 mb-4 text-[12px]">
            <Link href="/dashboard/money/quotes" className="text-primary underline underline-offset-2">
              Open Quotes
            </Link>
            <Link href="/dashboard/supply/rfqs" className="text-primary underline underline-offset-2">
              Open RFQs
            </Link>
          </div>
          {autoLoading ? (
            <p className="text-[13px] text-text-secondary py-4">Loading…</p>
          ) : automations.length === 0 ? (
            <p className="text-[13px] text-text-secondary py-4">No automation rules found. Rules are seeded when your company is set up.</p>
          ) : (
            <div className="flex flex-col">
              {automations.map(rule => (
                <div key={rule.id} className="py-3 border-b border-divider last:border-0">
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex-1 min-w-0">
                      <p className="text-[13px] font-medium text-text-primary">{rule.name}</p>
                      <p className="text-[12px] text-text-secondary mt-0.5">
                        {rule.description || automationRuleHint(rule)}
                      </p>
                      <div className="flex items-center gap-3 mt-1">
                        <span className="text-[11px] text-text-disabled">
                          Runs: {rule.run_count}
                          {rule.last_run_at ? ` · Last: ${new Date(rule.last_run_at).toLocaleDateString()}` : ''}
                        </span>
                        <span className="text-[11px] px-1.5 py-0.5 rounded bg-surface-elevated text-text-secondary font-mono">
                          {rule.trigger_type} → {rule.action_type}
                        </span>
                      </div>
                    </div>
                    <Toggle
                      label=""
                      checked={rule.is_active}
                      onChange={() => void toggleAutomation(rule)}
                      disabled={autoToggleBusy === rule.id}
                    />
                  </div>
                </div>
              ))}
            </div>
          )}
        </Section>
      )}

      {activeTab === 'automations' && executions.length > 0 && (
        <Section title="Execution Log" icon="history">
          <div className="flex flex-col">
            {executions.map(ex => (
              <div key={ex.id} className="flex items-start gap-3 py-2.5 border-b border-divider last:border-0">
                <span className={`material-icons text-[16px] mt-0.5 ${
                  ex.status === 'success' ? 'text-success' :
                  ex.status === 'failed'  ? 'text-error'   : 'text-text-disabled'
                }`}>
                  {ex.status === 'success' ? 'check_circle' : ex.status === 'failed' ? 'error' : 'skip_next'}
                </span>
                <div className="flex-1 min-w-0">
                  <p className="text-[12px] font-medium text-text-primary">
                    {ex.trigger_type} → {ex.action_type}
                  </p>
                  <p className="text-[11px] text-text-secondary truncate">
                    {ex.trigger_entity_type}: {ex.trigger_entity_id}
                    {ex.error_message ? ` · ${ex.error_message}` : ''}
                  </p>
                </div>
                <p className="text-[11px] text-text-disabled shrink-0">
                  {new Date(ex.executed_at).toLocaleString()}
                </p>
              </div>
            ))}
          </div>
        </Section>
      )}

      {activeTab === 'automations' && (
        <Section title="AI Usage — Last 30 Days" icon="auto_awesome">
          {aiUsage.length === 0 ? (
            <p className="text-[13px] text-text-secondary">No AI calls recorded yet. Use Import BOQ or AI Assist in a quote to see usage here.</p>
          ) : (() => {
            const boqCalls    = aiUsage.filter(u => u.feature === 'boq_extraction').length
            const assistCalls = aiUsage.filter(u => u.feature === 'quote_assistant').length
            const totalCents  = aiUsage.reduce((s, u) => s + (Number(u.estimated_cost_usd_cents) || 0), 0)
            return (
              <div className="flex flex-col gap-4">
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                  {[
                    { label: 'Total calls',        value: String(aiUsage.length) },
                    { label: 'BOQ extractions',    value: String(boqCalls) },
                    { label: 'Quote assists',      value: String(assistCalls) },
                    { label: 'Est. cost (USD)',    value: `~$${(totalCents / 100).toFixed(4)}` },
                  ].map(kpi => (
                    <div key={kpi.label} className="bg-surface-elevated rounded-lg p-3 text-center">
                      <p className="text-[18px] font-semibold text-text-primary">{kpi.value}</p>
                      <p className="text-[11px] text-text-secondary mt-0.5">{kpi.label}</p>
                    </div>
                  ))}
                </div>
                <div className="flex flex-col">
                  {aiUsage.map((u, i) => (
                    <div key={i} className="flex items-center gap-3 py-2 border-b border-divider last:border-0 text-[12px]">
                      <span className={`material-icons text-[14px] ${u.success ? 'text-success' : 'text-error'}`}>
                        {u.success ? 'check_circle' : 'error'}
                      </span>
                      <span className="text-text-secondary w-24 shrink-0 capitalize">{u.feature.replace('_', ' ')}</span>
                      <span className="text-text-disabled text-[11px] font-mono truncate flex-1">{u.model}</span>
                      <span className="text-text-secondary shrink-0">{u.input_tokens + u.output_tokens} tok</span>
                      <span className="text-text-disabled shrink-0">{new Date(u.created_at).toLocaleDateString()}</span>
                    </div>
                  ))}
                </div>
              </div>
            )
          })()}
        </Section>
      )}

      {activeTab === 'advanced' && (
        <>
          <Section title="Attendance" icon="schedule">
            <div className="flex flex-col gap-3">
              <RowInfo label="Overtime threshold" value="40 hours/week" />
              <RowInfo label="Allow self punch-in" value="Enabled" />
              <p className="text-[12px] text-text-secondary pt-1">
                Additional attendance configuration coming soon.
              </p>
            </div>
          </Section>

          <Section title="Leave Policies" icon="event_available">
            <div className="flex flex-col">
              <p className="text-[12px] text-text-secondary pb-2">
                Leave year, leave types and the Excel import are now under Leave → Settings.{' '}
                Annual entitlements for this company. Leave balances and leave applications use these days. A company stays on the statutory default until the owner saves a change. Restore defaults fills the standard types only. Additional policies stay until you remove them and save.
              </p>
              {leaveEntitlementFields().map(field => (
                <div key={field.leaveType} className="flex items-center justify-between gap-3 py-2 border-b border-divider last:border-0">
                  <div className="min-w-0">
                    <p className="text-[13px] text-text-primary">{field.label}</p>
                    <p className="text-[11px] text-text-disabled">Default {field.defaultDays} days</p>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <input
                      type="number"
                      min={0}
                      max={366}
                      step={1}
                      inputMode="numeric"
                      disabled={!isOwner || leaveBusy}
                      aria-label={`${field.label} days`}
                      value={leaveDays[field.leaveType] ?? String(field.defaultDays)}
                      onChange={e => setLeaveDays(prev => ({ ...prev, [field.leaveType]: e.target.value }))}
                      className="h-9 w-20 px-2 text-right bg-background border border-border rounded-lg text-[13px] text-text-primary disabled:opacity-60"
                    />
                    <span className="text-[12px] text-text-secondary w-8">days</span>
                  </div>
                </div>
              ))}
              <div className="pt-4 mt-2 border-t border-divider">
                <p className="text-[13px] font-semibold text-text-primary">Additional leave policies</p>
                <p className="text-[12px] text-text-secondary pb-2">
                  Add a company leave type and its annual days. Save to make it available on leave applications.
                </p>
                {customLeave.length === 0 ? (
                  <p className="text-[12px] text-text-disabled py-1">No additional policies yet.</p>
                ) : customLeave.map(policy => (
                  <div key={policy.name} className="flex items-center justify-between gap-3 py-2 border-b border-divider">
                    <p className="text-[13px] text-text-primary min-w-0 truncate">{policy.name}</p>
                    <div className="flex items-center gap-2 shrink-0">
                      <input
                        type="number"
                        min={0}
                        max={366}
                        step={1}
                        inputMode="numeric"
                        disabled={!isOwner || leaveBusy}
                        aria-label={`${policy.name} days`}
                        value={policy.days}
                        onChange={e => setCustomLeave(prev => prev.map(row => (
                          row.name === policy.name ? { ...row, days: e.target.value } : row
                        )))}
                        className="h-9 w-20 px-2 text-right bg-background border border-border rounded-lg text-[13px] text-text-primary disabled:opacity-60"
                      />
                      <span className="text-[12px] text-text-secondary w-8">days</span>
                      {isOwner && (
                        <button
                          type="button"
                          disabled={leaveBusy}
                          onClick={() => setCustomLeave(prev => prev.filter(row => row.name !== policy.name))}
                          className="text-[12px] font-semibold text-error hover:underline disabled:opacity-60"
                        >
                          Remove
                        </button>
                      )}
                    </div>
                  </div>
                ))}
                {isOwner && (
                  <div className="flex flex-wrap items-end gap-2 pt-3">
                    <div className="flex flex-col gap-1 min-w-[180px] flex-1">
                      <label className="text-[11px] font-medium text-text-secondary" htmlFor="new-leave-policy">Policy name</label>
                      <input
                        id="new-leave-policy"
                        type="text"
                        maxLength={60}
                        disabled={leaveBusy}
                        value={newLeaveName}
                        onChange={e => setNewLeaveName(e.target.value)}
                        placeholder="Compassionate leave"
                        className="h-9 px-3 bg-background border border-border rounded-lg text-[13px] text-text-primary"
                      />
                    </div>
                    <div className="flex flex-col gap-1">
                      <label className="text-[11px] font-medium text-text-secondary" htmlFor="new-leave-days">Days</label>
                      <input
                        id="new-leave-days"
                        type="number"
                        min={0}
                        max={366}
                        step={1}
                        inputMode="numeric"
                        disabled={leaveBusy}
                        value={newLeaveDays}
                        onChange={e => setNewLeaveDays(e.target.value)}
                        className="h-9 w-20 px-2 text-right bg-background border border-border rounded-lg text-[13px] text-text-primary"
                      />
                    </div>
                    <button
                      type="button"
                      onClick={addCustomLeave}
                      disabled={leaveBusy}
                      className="h-9 px-4 rounded-md bg-surface border border-border text-[13px] text-text-primary font-medium hover:border-primary hover:text-primary disabled:opacity-60"
                    >
                      Add policy
                    </button>
                  </div>
                )}
              </div>
              {leaveErr && (
                <p className="text-[12px] text-error pt-2">{leaveErr}</p>
              )}
              {leaveMsg && (
                <p className="text-[12px] text-success pt-2">{leaveMsg}</p>
              )}
              {isOwner ? (
                <div className="flex flex-wrap gap-2 pt-3">
                  <button
                    type="button"
                    onClick={() => void saveLeaveDays()}
                    disabled={leaveBusy}
                    className="h-9 px-4 rounded-md bg-primary text-white text-[13px] font-semibold disabled:opacity-60"
                  >
                    {leaveBusy ? 'Saving…' : 'Save leave days'}
                  </button>
                  <button
                    type="button"
                    onClick={restoreLeaveDefaults}
                    disabled={leaveBusy}
                    className="h-9 px-4 rounded-md bg-surface border border-border text-[13px] text-text-secondary font-medium hover:border-primary hover:text-primary disabled:opacity-60"
                  >
                    Restore defaults
                  </button>
                </div>
              ) : (
                <p className="text-[12px] text-text-secondary pt-2">
                  Only the company owner can change these entitlements.
                </p>
              )}
            </div>
          </Section>

          <Section title="Payroll" icon="payments">
            <div className="flex flex-col gap-3">
              <RowInfo label="Pay period" value="Monthly" />
              <RowInfo label="Overtime multiplier" value="1.5×" />
              <p className="text-[12px] text-text-secondary pt-1">
                Full payroll configuration is under Payroll → Settings.
              </p>
            </div>
          </Section>

          <Section title="Notifications" icon="notifications">
            <p className="text-[13px] text-text-secondary">
              Email notification preferences are managed per-user. In-app notifications are available from the bell icon in the sidebar.
            </p>
          </Section>

          <Section title="Backup & Export" icon="backup">
            <div className="flex flex-col gap-3">
              <p className="text-[13px] text-text-secondary">
                Your data is backed up daily. Full data export is coming soon.
              </p>
              <button className="self-start flex items-center gap-2 h-9 px-4 rounded-md bg-surface border border-border text-[13px] text-text-secondary font-medium hover:border-primary hover:text-primary transition-colors">
                <span className="material-icons text-[16px]">download</span>
                Request Data Export
              </button>
            </div>
          </Section>

          <Section title="Audit Log" icon="history">
            {auditEvents.length === 0 ? (
              <p className="text-[13px] text-text-secondary">No audit events found.</p>
            ) : (
              <div className="flex flex-col">
                {auditEvents.map(ev => (
                  <div key={ev.id} className="flex items-start gap-3 py-2.5 border-b border-divider last:border-0">
                    <span className="material-icons text-text-disabled text-[16px] mt-0.5">info</span>
                    <div className="flex-1">
                      <p className="text-[12px] font-medium text-text-primary">{ev.event_type}</p>
                      {ev.target_table && (
                        <p className="text-[11px] text-text-secondary">{ev.target_table}</p>
                      )}
                    </div>
                    <p className="text-[11px] text-text-disabled shrink-0">{formatDateTime(ev.created_at)}</p>
                  </div>
                ))}
              </div>
            )}
          </Section>

          {isOwner && (
            <Section title="Ownership Transfer" icon="swap_horiz">
              <div className="flex flex-col gap-3">
                <p className="text-[13px] text-text-secondary">
                  Transfer company ownership to another HR member or manager. This action requires step-up
                  verification and generates a one-time confirmation code.
                </p>
                <button className="self-start h-9 px-4 rounded-md bg-warning-dark text-warning text-[13px] font-semibold hover:bg-amber-100 transition-colors">
                  Initiate Ownership Transfer
                </button>
              </div>
            </Section>
          )}

          {isOwner && (
            <Section title="Danger Zone" icon="warning" danger>
              <div className="flex flex-col gap-4">
                <div className="flex items-center justify-between gap-4 flex-wrap">
                  <div>
                    <p className="text-[13px] font-medium text-text-primary">Delete Company</p>
                    <p className="text-[12px] text-text-secondary">
                      Permanently delete this company and all associated data. This cannot be undone.
                    </p>
                  </div>
                  <button
                    disabled
                    className="h-9 px-4 rounded-md bg-error-dark text-error text-[13px] font-semibold opacity-50 cursor-not-allowed"
                  >
                    Delete Company
                  </button>
                </div>
              </div>
            </Section>
          )}
        </>
      )}

        </div>
      </div>
    </div>
  )
}

// ─── Shared sub-components ───────────────────────────────────────────────────

function Section({
  title,
  icon,
  children,
  danger,
}: {
  title: string
  icon: string
  children: React.ReactNode
  danger?: boolean
}) {
  return (
    <div className={`mb-4 bg-surface rounded-lg border overflow-hidden ${danger ? 'border-error/30' : 'border-divider'}`}>
      <div className={`flex items-center gap-2.5 px-5 py-4 border-b ${danger ? 'border-error/20 bg-error-dark/30' : 'border-divider'}`}>
        <span className={`material-icons text-[18px] ${danger ? 'text-error' : 'text-text-secondary'}`}>
          {icon}
        </span>
        <h2 className={`text-[14px] font-semibold ${danger ? 'text-error' : 'text-text-primary'}`}>{title}</h2>
      </div>
      <div className="px-5 py-4">{children}</div>
    </div>
  )
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <label className="block text-[12px] font-medium text-text-secondary mb-1.5">{label}</label>
      {children}
    </div>
  )
}

function Toggle({
  label,
  description,
  checked,
  onChange,
  disabled,
}: {
  label: string
  description?: string
  checked: boolean
  onChange: (v: boolean) => void
  disabled?: boolean
}) {
  return (
    <div className="flex items-center gap-4 py-2.5 border-b border-divider last:border-0">
      <div className="flex-1 min-w-0">
        <p className="text-[13px] font-medium text-text-primary">{label}</p>
        {description ? (
          <p className="text-[12px] text-text-secondary mt-0.5">{description}</p>
        ) : null}
      </div>
      <button
        onClick={() => !disabled && onChange(!checked)}
        disabled={disabled}
        aria-checked={checked}
        role="switch"
        className={`relative rounded-pill transition-colors shrink-0 disabled:opacity-50 ${checked ? 'bg-primary' : 'bg-border'}`}
        style={{ height: '22px', width: '40px' }}
      >
        <span
          className={`absolute top-0.5 left-0.5 rounded-full bg-white shadow transition-transform ${checked ? 'translate-x-[18px]' : 'translate-x-0'}`}
          style={{ width: '18px', height: '18px' }}
        />
      </button>
    </div>
  )
}

function RowInfo({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-center justify-between py-2 border-b border-divider last:border-0">
      <p className="text-[13px] text-text-secondary">{label}</p>
      <p className="text-[13px] font-medium text-text-primary">{value}</p>
    </div>
  )
}

function MeterCard({
  label,
  count,
  included,
  overage,
  unitPrice,
  limit = null,
  billable = true,
}: {
  label: string
  count: number
  included: number
  overage: number
  unitPrice: number
  /** A hard limit (Starter: 15 employees). */
  limit?: number | null
  billable?: boolean
}) {
  const rate = formatZar(unitPrice)
  if (limit != null) {
    return (
      <div className="rounded-lg border border-border p-3">
        <p className="text-[12px] text-text-secondary">{label}</p>
        <p className="text-[18px] font-semibold text-text-primary mt-0.5">
          {count}<span className="text-[12px] font-normal text-text-secondary"> / up to {limit}</span>
        </p>
        <p className={`text-[11px] mt-1 ${count >= limit ? 'text-amber-700' : 'text-text-secondary'}`}>
          {count >= limit ? 'Starter limit reached · move to Business for more' : `Starter limit · ${limit - count} left`}
        </p>
      </div>
    )
  }
  return (
    <div className="rounded-lg border border-border p-3">
      <p className="text-[12px] text-text-secondary">{label}</p>
      <p className="text-[18px] font-semibold text-text-primary mt-0.5">
        {count}
        {included > 0 && (
          <span className="text-[12px] font-normal text-text-secondary"> / {included} included</span>
        )}
      </p>
      <p className="text-[11px] text-text-secondary mt-1">
        {!billable
          ? 'Not billed'
          : included === 0
            ? `${rate} each per month`
            : overage > 0
              ? `${overage} over · ${rate} each`
              : `Within included · then ${rate}`}
      </p>
    </div>
  )
}
