'use client'

import { CompanyMark, useCompanyBrand } from '@/components/CompanyMark'
import { useEffect, useState } from 'react'
import { usePathname, useRouter } from 'next/navigation'
import { createClient } from '@/lib/supabase/client'
import Sidebar from '@/components/Sidebar'
import EmployeeSidebar from '@/components/EmployeeSidebar'
import { DashboardCompanyProvider } from '@/components/DashboardCompanyContext'
import { BillingLockBanner } from '@/components/BillingLockBanner'
import { MODULES_UPDATED_EVENT, type ModulesUpdatedDetail } from '@/lib/module-events'
import { DashboardBootstrapProvider } from '@/components/DashboardBootstrapContext'
import { getCodeSession, getEmpContext, saveEmpContext, clearCodeSession } from '@/lib/auth/code-session'
import { AUTH_ROUTES, usesEmployeeShell } from '@/lib/auth/employee-routing'
import { getMyMemberships, refreshCodeSession } from '@/lib/auth/session'
import { isPlatformAdmin } from '@/lib/platform-admin'
import { EMPLOYEE_SAFE_SELECT } from '@/lib/employee-columns'
import { primeCurrentMember } from '@/lib/supabase/resolve-company'
import { primeCompanyWorkspace, primeEmployeeWorkspace } from '@/lib/employee-workspace'
import type { Company, Employee } from '@/types/database'

export default function DashboardLayout({ children }: { children: React.ReactNode }) {
  const router = useRouter()
  const pathname = usePathname()
  const [employee, setEmployee] = useState<Employee | null>(null)
  const [company, setCompany] = useState<Company | null>(null)
  const [platformOnly, setPlatformOnly] = useState(false)
  // Signed in with company code + login code (no email login): always the employee screens (29 Dec 2026).
  const [viaCode, setViaCode] = useState(false)
  const [loading, setLoading] = useState(true)
  const [sidebarOpen, setSidebarOpen] = useState(false)
  const [isDesktop, setIsDesktop] = useState(false)

  useEffect(() => {
    const mq = window.matchMedia('(min-width: 1024px)')
    const apply = () => {
      const desktop = mq.matches
      setIsDesktop(desktop)
      // Employee + HR: drawer closed on phones; desktop starts expanded.
      setSidebarOpen(desktop)
    }
    apply()
    mq.addEventListener('change', apply)
    return () => mq.removeEventListener('change', apply)
  }, [])

  useEffect(() => {
    const supabase = createClient()
    let cancelled = false

    async function init() {
      // ── Path 1: Supabase JWT session (HR users + email-auth employees) ──
      // The session held in this browser (refreshed if expired) — no network check here:
      // proxy.ts verifies the user on the page request and RLS checks every query.
      const { data: { session } } = await supabase.auth.getSession()
      const user = session?.user ?? null
      if (cancelled) return

      if (user) {
        const ctx = getEmpContext()

        const baseQuery = () =>
          supabase
            .from('employees')
            .select(`${EMPLOYEE_SAFE_SELECT}, companies(*)`)
            .eq('user_id', user.id)
            .eq('is_active', true)

        let query = baseQuery()
        if (ctx?.employee_id && ctx.company_id) {
          query = query.eq('id', ctx.employee_id).eq('company_id', ctx.company_id)
        }

        let { data: emp, error: empError } = await query.limit(1).maybeSingle()
        if (empError) {
          console.error('dashboard employee lookup failed', empError)
          // Embed failures (companies(*)) must not look like "no employee".
          let plainQ = supabase
            .from('employees')
            .select(EMPLOYEE_SAFE_SELECT)
            .eq('user_id', user.id)
            .eq('is_active', true)
          if (ctx?.employee_id && ctx.company_id) {
            plainQ = plainQ.eq('id', ctx.employee_id).eq('company_id', ctx.company_id)
          }
          const plain = await plainQ.limit(1).maybeSingle()
          if (plain.error) {
            console.error('dashboard employee plain lookup failed', plain.error)
          } else {
            emp = plain.data as typeof emp
          }
        }

        // Stale kf_emp_ctx (wrong company / old employee id) must not treat a
        // linked account as unlinked — retry without the context filter.
        if (!emp && ctx?.employee_id && ctx.company_id) {
          const fallback = await baseQuery().limit(1).maybeSingle()
          if (fallback.error) {
            console.error('dashboard employee fallback failed', fallback.error)
            const plainFallback = await supabase
              .from('employees')
              .select(EMPLOYEE_SAFE_SELECT)
              .eq('user_id', user.id)
              .eq('is_active', true)
              .limit(1)
              .maybeSingle()
            if (!plainFallback.error) emp = plainFallback.data as typeof emp
          } else {
            emp = fallback.data
          }
          if (emp) {
            const co = (emp as unknown as { companies?: Company | Company[] | null }).companies
            const company = Array.isArray(co) ? co[0] : co
            saveEmpContext({
              employee_id: (emp as unknown as Employee).id,
              company_id: (emp as unknown as Employee).company_id,
              access_level: (emp as unknown as Employee).access_level ?? 'employee',
              name: (emp as unknown as Employee).name ?? undefined,
              surname: (emp as unknown as Employee).surname ?? undefined,
              company_name: company?.name ?? undefined,
              company_code: company?.code ?? undefined,
            })
          }
        }
        if (cancelled) return

        if (emp) {
          const access = (emp as unknown as Employee).access_level
          const liveCtx = getEmpContext()
          // Pure employees must pick a company when no ctx
          if (!liveCtx && access === 'employee') {
            router.replace(AUTH_ROUTES.companyPicker)
            setLoading(false)
            return
          }
          // Share what was just read so the bootstrap, sidebar and pages don't read it again.
          const row = emp as unknown as Employee & { companies?: Company | Company[] | null }
          let companyRow = Array.isArray(row.companies) ? row.companies[0] : row.companies
          if (!companyRow?.id && row.company_id) {
            const { data: co } = await supabase
              .from('companies')
              .select('*')
              .eq('id', row.company_id)
              .maybeSingle()
            companyRow = (co as Company | null) ?? null
          }
          primeCurrentMember(user.id, { employeeId: row.id, companyId: row.company_id, sessionToken: null })
          primeEmployeeWorkspace(row as unknown as Record<string, unknown> & { id: string; company_id: string })
          if (companyRow?.id) {
            primeCompanyWorkspace(companyRow as unknown as { id: string; name?: string | null; enabled_modules?: unknown; custom_settings?: unknown })
          }
          setEmployee(emp as unknown as Employee)
          setCompany(companyRow ?? null)
          setPlatformOnly(false)
          setViaCode(false)
          setLoading(false)
          return
        }

        // JWT but no employee row — platform owners may continue
        const admin = await isPlatformAdmin(supabase)
        if (cancelled) return
        if (admin) {
          setEmployee(null)
          setCompany(null)
          setPlatformOnly(true)
          setLoading(false)
          return
        }

        // A company-code sign-in is stored separately. Use it before
        // sending an unlinked email session off to link a company.
        const codeSession = getCodeSession()
        if (!(codeSession?.employee?.id && codeSession.company?.id)) {
          // Already linked somewhere → company picker, not "Link to Company".
          try {
            const memberships = await getMyMemberships(supabase)
            if (cancelled) return
            if (memberships.length > 0) {
              router.replace(AUTH_ROUTES.companyPicker)
              setLoading(false)
              return
            }
          } catch (err) {
            console.error('dashboard membership lookup failed', err)
          }
          router.replace(
            `${AUTH_ROUTES.linkCompany}?email=${encodeURIComponent(user.email ?? '')}&firstName=&lastName=`,
          )
          setLoading(false)
          return
        }
      }

      // ── Path 2: Code session (code-authenticated employees) ──
      // Paint from cached session first; refresh once in the background (not on every nav).
      const existing = getCodeSession()
      if (existing?.employee?.id && existing.company?.id) {
        if (existing.employee_id && existing.company_id) {
          primeCurrentMember(user?.id ?? null, {
            employeeId: existing.employee_id,
            companyId: existing.company_id,
            sessionToken: existing.session_token ?? null,
          })
        }
        setEmployee({
          ...existing.employee,
          company_id: existing.company_id,
        } as unknown as Employee)
        setCompany({
          id: existing.company.id,
          name: existing.company.name,
          code: existing.company.code,
          owner_user_id: '',
          industry: null,
          size_range: null,
          address: null,
          created_at: '',
        })
        setPlatformOnly(false)
        setViaCode(true)
        setLoading(false)

        void refreshCodeSession(supabase).then(refreshed => {
          if (cancelled) return
          if (refreshed?.employee?.id && refreshed.company?.id) {
            primeCurrentMember(user?.id ?? null, {
              employeeId: refreshed.employee_id,
              companyId: refreshed.company_id,
              sessionToken: refreshed.session_token ?? null,
            })
            setEmployee({
              ...refreshed.employee,
              company_id: refreshed.company_id,
            } as unknown as Employee)
            setCompany({
              id: refreshed.company.id,
              name: refreshed.company.name,
              code: refreshed.company.code,
              owner_user_id: '',
              industry: null,
              size_range: null,
              address: null,
              created_at: '',
            })
            return
          }
          if (!refreshed) {
            clearCodeSession()
            router.replace(AUTH_ROUTES.idEntry)
          }
        })
        return
      }

      if (existing) clearCodeSession()
      router.replace(AUTH_ROUTES.idEntry)
      setLoading(false)
    }

    void init()
    return () => { cancelled = true }
    // Intentionally once on mount — re-running on every pathname made every nav feel slow.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [router])

  useEffect(() => {
    function onModulesUpdated(ev: Event) {
      const detail = (ev as CustomEvent<ModulesUpdatedDetail>).detail
      if (!detail) return
      setCompany(prev => {
        if (!prev || prev.id !== detail.companyId) return prev
        return { ...prev, enabled_modules: detail.enabledModules }
      })
    }
    window.addEventListener(MODULES_UPDATED_EVENT, onModulesUpdated)
    return () => window.removeEventListener(MODULES_UPDATED_EVENT, onModulesUpdated)
  }, [])

  // Platform-only users: keep them on /dashboard/platform without re-auth.
  useEffect(() => {
    if (loading || !platformOnly) return
    if (!pathname.startsWith('/dashboard/platform')) {
      router.replace('/dashboard/platform')
    }
  }, [loading, platformOnly, pathname, router])

  // Field employees, and anyone signed in with a login code, use the employee shell; managers+ with an
  // email login use the company dashboard.
  const showEmployeeShell = employee != null && usesEmployeeShell(employee.access_level, viaCode)

  // A login-code sign-in that lands on the company home (old link, saved tab) goes to the employee home.
  useEffect(() => {
    if (loading || !viaCode) return
    if (pathname === '/dashboard' || pathname === '/dashboard/overview') router.replace(AUTH_ROUTES.employeeDashboard)
  }, [loading, viaCode, pathname, router])

  if (loading) {
    return (
      <div className="flex h-app items-center justify-center bg-background safe-pad">
        <div className="flex items-center gap-2 text-text-secondary text-[14px]">
          <span className="material-icons animate-spin text-primary text-[20px]">refresh</span>
          Loading…
        </div>
      </div>
    )
  }

  // ── Employee shell (field workers) — drawer on phone, rail on desktop ──
  if (showEmployeeShell) {
    return (
      <DashboardCompanyProvider company={company} employee={employee}>
        <DashboardBootstrapProvider>
          <div className={`flex h-app overflow-hidden safe-px${isDesktop ? ' safe-pt' : ''}`}>
            <EmployeeSidebar
              open={sidebarOpen}
              onToggle={() => setSidebarOpen(v => !v)}
              onClose={() => setSidebarOpen(false)}
              company={company}
              employee={employee}
            />
            <div className="flex flex-col flex-1 min-w-0 overflow-hidden bg-background">
              {!isDesktop && (
                <div className="app-chrome-top flex items-center gap-2 px-3 border-b border-divider bg-surface shrink-0">
                  <button
                    type="button"
                    onClick={() => setSidebarOpen(true)}
                    className="w-10 h-10 rounded-lg flex items-center justify-center text-text-secondary hover:bg-surface-elevated hover:text-text-primary"
                    aria-label="Open menu"
                  >
                    <span className="material-icons text-[22px]">menu</span>
                  </button>
                  {company && <CompanyMarkFor company={company} />}
                  <p className="text-[14px] font-semibold text-text-primary truncate">
                    {company?.name ?? 'KaiSync'}
                  </p>
                </div>
              )}
              <main className="flex-1 overflow-y-auto min-h-0 safe-pb">
                {children}
              </main>
            </div>
          </div>
        </DashboardBootstrapProvider>
      </DashboardCompanyProvider>
    )
  }

  // ── Manager / admin shell — top nav + collapsible left panel ──
  return (
    <DashboardCompanyProvider company={company} employee={employee}>
      <DashboardBootstrapProvider>
        <div className="flex flex-col h-app overflow-hidden safe-px">
          <Sidebar
            open={sidebarOpen}
            onToggle={() => setSidebarOpen(v => !v)}
            onClose={() => setSidebarOpen(false)}
            company={company}
            employee={employee}
            platformOnly={platformOnly}
          />
          <div className="flex flex-1 min-w-0 overflow-hidden">
            {/* paddingLeft tracks --sidebar-panel-w set by Sidebar (0 on phones — drawer overlays) */}
            <main
              className="flex-1 min-w-0 overflow-y-auto overflow-x-hidden bg-background transition-[padding] duration-200 safe-pb"
              style={{ paddingLeft: 'var(--sidebar-panel-w, 0px)' }}
            >
              <BillingLockBanner companyId={company?.id} />
              {children}
            </main>
          </div>
        </div>
      </DashboardBootstrapProvider>
    </DashboardCompanyProvider>
  )
}

function CompanyMarkFor({ company }: { company: Company }) {
  const brand = useCompanyBrand(company)
  return <CompanyMark name={brand.name ?? company.name} logoUrl={brand.logoUrl} size={28} />
}
