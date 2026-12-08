'use client'

import { useEffect, useMemo, useState } from 'react'
import { useIsCommissionRep } from '@/lib/use-commission-rep'
import Link from 'next/link'
import { usePathname, useRouter } from 'next/navigation'
import { cn, getInitials } from '@/lib/utils'
import { createClient } from '@/lib/supabase/client'
import {
  resolveHrNavFlags,
  type HrNavFlags,
} from '@/lib/company-modules'
import { resolveFinanceNavFlag } from '@/lib/finance-gate'
import { loadCompanyWorkspace, clearCompanyWorkspaceCache } from '@/lib/employee-workspace'
import { CompanyMark, useCompanyBrand } from '@/components/CompanyMark'
import { isHrOrAbove } from '@/lib/employee-taxonomy'
import { isPlatformAdmin } from '@/lib/platform-admin'
import { MODULES_UPDATED_EVENT, type ModulesUpdatedDetail } from '@/lib/module-events'
import { PwaInstallButton } from '@/components/PwaInstallButton'
import type { Company, Employee } from '@/types/database'

// ─── Types ───────────────────────────────────────────────────────────────────

interface NavItem {
  label: string
  href: string
  icon: string
  /** undefined = always visible when section is shown */
  flag?: keyof HrNavFlags
  /** Owner-only */
  ownerOnly?: boolean
  /** Optional sub-section label within a module panel */
  group?: string
  /** Every one of these flags must also be on */
  alsoFlags?: (keyof HrNavFlags)[]
  /** Hidden when this flag is on (the item lives in another menu then) */
  hideIfFlag?: keyof HrNavFlags
  /** Other pages that belong to this item (its tabs), so it stays highlighted there */
  also?: string[]
}

interface NavSection {
  id: string
  label: string
  /** Material Icon name for the top nav tab */
  icon: string
  items: NavItem[]
}

// ─── Nav data ─────────────────────────────────────────────────────────────────

const NAV_SECTIONS: NavSection[] = [
  {
    id: 'workforce',
    label: 'Workforce',
    icon: 'people',
    items: [
      { label: 'Action Centre',  href: '/dashboard/workforce/action-centre', icon: 'bolt' },
      { label: 'Employees',      href: '/dashboard/employees',      icon: 'people',          flag: 'employees' },
      { label: 'Work Teams',     href: '/dashboard/work-teams',     icon: 'groups',          flag: 'workTeams' },
      { label: 'Leave',          href: '/dashboard/leave',          icon: 'event_available', flag: 'leave' },
      { label: 'Attendance',     href: '/dashboard/attendance',     icon: 'schedule',        flag: 'attendance' },
      { label: 'Forms',          href: '/dashboard/forms',          icon: 'assignment',      flag: 'paperless' },
      { label: 'Team Punch',     href: '/dashboard/team-punch',     icon: 'punch_clock',     flag: 'teamPunch' },
      { label: 'Time Templates', href: '/dashboard/time-templates', icon: 'access_time',     flag: 'timeTemplates' },
      { label: 'Scheduling',     href: '/dashboard/scheduling',     icon: 'calendar_month',  flag: 'scheduling' },
      { label: 'Payroll',        href: '/dashboard/payroll',        icon: 'payments',        flag: 'payroll' },
      { label: 'Claims',         href: '/dashboard/workforce/claims',     icon: 'receipt_long', flag: 'payroll' },
      { label: 'Commission',     href: '/dashboard/workforce/commission', icon: 'trending_up',  flag: 'payroll' },
    ],
  },
  {
    id: 'operations',
    label: 'Operations',
    icon: 'work',
    items: [
      { label: 'Action Centre',    href: '/dashboard/operations/action-centre', icon: 'bolt' },
      { label: 'Clients',          href: '/dashboard/clients',           icon: 'business',    flag: 'clients' },
      { label: 'Compliance',       href: '/dashboard/compliance',        icon: 'fact_check',  flag: 'clients' },
      { label: 'Projects',         href: '/dashboard/projects',          icon: 'folder',      flag: 'projects' },
      { label: 'Jobs',             href: '/dashboard/jobs',              icon: 'work',        flag: 'jobs' },
      { label: 'Contractors',      href: '/dashboard/contractors',       icon: 'engineering', flag: 'contractors' },
      { label: 'Linked companies', href: '/dashboard/linked-companies',  icon: 'link',        flag: 'clients' },
      { label: 'Incidents',        href: '/dashboard/incidents',         icon: 'warning',     flag: 'incidents' },
      { label: 'Compliance Packs', href: '/dashboard/compliance-packs', icon: 'verified',    flag: 'compliancePacks' },
      // Lives under Money when the company has Money; here otherwise.
      { label: 'Products & stock', href: '/dashboard/inventory',       icon: 'inventory_2', flag: 'inventory', hideIfFlag: 'commercial' },
      { label: 'Assets',           href: '/dashboard/assets',            icon: 'category',    flag: 'assets' },
    ],
  },
  {
    id: 'money',
    label: 'Money',
    icon: 'account_balance_wallet',
    items: [
      { label: 'Home',              href: '/dashboard/money',                     icon: 'account_balance', flag: 'commercial' },
      { label: 'Quotations',        href: '/dashboard/money/quotes',              icon: 'request_quote',   flag: 'commercial', group: 'Money in' },
      { label: 'Orders',            href: '/dashboard/money/orders',              icon: 'assignment_turned_in', flag: 'commercial', group: 'Money in' },
      { label: 'Invoices',          href: '/dashboard/money/invoices',            icon: 'receipt_long',    flag: 'commercial', group: 'Money in',
        also: ['/dashboard/money/recurring', '/dashboard/money/credit-notes'] },
      { label: 'Payments received', href: '/dashboard/money/payments',            icon: 'savings',        flag: 'commercial', group: 'Money in' },
      { label: 'Clients who owe',   href: '/dashboard/money?tab=clients',         icon: 'request_page',    flag: 'finance',    group: 'Money in' },
      { label: 'Ask suppliers',     href: '/dashboard/supply/rfqs',               icon: 'compare_arrows',  flag: 'commercial', group: 'Money out',
        also: ['/dashboard/money/incoming-quotes'] },
      { label: 'Purchase orders',   href: '/dashboard/supply/purchase-orders',    icon: 'shopping_cart',   flag: 'commercial', group: 'Money out',
        also: ['/dashboard/supply/goods-received'] },
      { label: 'Bills & expenses',  href: '/dashboard/finance/supplier-invoices', icon: 'receipt',         flag: 'finance',    group: 'Money out',
        also: ['/dashboard/money/payments-made', '/dashboard/money/subscriptions'] },
      { label: 'Pay out',           href: '/dashboard/finance/contractor-payouts', icon: 'payments',       flag: 'finance',    group: 'Money out',
        also: ['/dashboard/finance/approvals'] },
      { label: 'Products & stock',  href: '/dashboard/inventory',                 icon: 'inventory_2',     flag: 'inventory', alsoFlags: ['commercial'], group: 'What you sell' },
      { label: 'Suppliers',         href: '/dashboard/suppliers',                 icon: 'storefront',      flag: 'suppliers', alsoFlags: ['commercial'], group: 'What you sell' },
    ],
  },
  {
    id: 'properties',
    label: 'Properties',
    icon: 'home_work',
    items: [
      { label: 'Properties', href: '/dashboard/properties', icon: 'home_work', flag: 'properties' },
      { label: 'Residents',  href: '/dashboard/residents',  icon: 'apartment', flag: 'residents' },
      { label: 'Student accommodations', href: '/dashboard/student-accommodations', icon: 'school', flag: 'properties' },
      { label: 'B&B / Guest house', href: '/dashboard/guest-houses', icon: 'hotel', flag: 'properties' },
      { label: 'Rent arrears', href: '/dashboard/properties/arrears', icon: 'money_off', flag: 'properties' },
    ],
  },
  {
    id: 'farms',
    label: 'Farms',
    icon: 'agriculture',
    items: [
      { label: 'Farms',     href: '/dashboard/farms',           icon: 'agriculture', flag: 'farms' },
      { label: 'Livestock', href: '/dashboard/farms/livestock', icon: 'pets',        flag: 'farms' },
    ],
  },
  {
    id: 'insights',
    label: 'Insights',
    icon: 'bar_chart',
    items: [
      { label: 'Overview',              href: '/dashboard/reports',                       icon: 'space_dashboard',        flag: 'reports' },
      { label: 'People & attendance',   href: '/dashboard/reports/people',                icon: 'groups',                 flag: 'reports' },
      { label: 'Jobs & operations',     href: '/dashboard/reports/jobs',                  icon: 'construction',           flag: 'reports' },
      { label: 'Sales & money',         href: '/dashboard/reports/money',                 icon: 'payments',               flag: 'reports' },
      { label: 'Payroll',               href: '/dashboard/reports/payroll',               icon: 'account_balance_wallet', flag: 'reports' },
      { label: 'Report library',        href: '/dashboard/reports/library',               icon: 'library_books',          flag: 'reports' },
      { label: 'Project Profitability', href: '/dashboard/reports/project-profitability', icon: 'trending_up',            flag: 'reports' },
    ],
  },
]

/** Initial flags from company modules — never flash opt-in modules (farms) as on. */
function flagsFromCompany(company: Company | null | undefined, finance = false): HrNavFlags {
  return resolveHrNavFlags(company?.enabled_modules ?? {}, finance)
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

function itemVisible(item: NavItem, flags: HrNavFlags, isOwner: boolean): boolean {
  if (item.ownerOnly) return isOwner
  if (item.hideIfFlag && flags[item.hideIfFlag]) return false
  if (item.alsoFlags && !item.alsoFlags.every(f => flags[f])) return false
  if (!item.flag) return true
  return Boolean(flags[item.flag])
}

function navItemActive(pathname: string, item: NavItem): boolean {
  return isItemActive(pathname, item.href) || (item.also ?? []).some(href => isItemActive(pathname, href))
}

function isItemActive(pathname: string, href: string): boolean {
  // Insights overview sits above its own dashboards: only light it up on the overview itself.
  if (href === '/dashboard/reports') return pathname === href
  // Money overview sits above quotes, invoices and the rest of Money.
  if (href === '/dashboard/money') return pathname === href
  return pathname === href || pathname.startsWith(`${href}/`)
}

// ─── Sub-components ───────────────────────────────────────────────────────────

// Shell links do not prefetch. A warm Overview load was requesting every
// visible dashboard route, often several times, before any click.
function NavTopBtn({ href, icon, label, active }: { href: string; icon: string; label: string; active: boolean }) {
  return (
    <Link
      href={href}
      prefetch={false}
      className={cn(
        'flex items-center gap-1.5 px-3 text-[12px] border-b-2 transition-colors self-stretch whitespace-nowrap',
        active
          ? 'border-[#3B5CF6] text-white font-medium bg-[#3B5CF6]/15'
          : 'border-transparent text-white/45 hover:text-white/85 hover:bg-white/7',
      )}
    >
      <span className="material-icons text-[15px]">{icon}</span>
      {label}
    </Link>
  )
}

function NavIconBtn({
  href,
  icon,
  label,
  active,
}: {
  href: string
  icon: string
  label: string
  active: boolean
}) {
  return (
    <Link
      href={href}
      prefetch={false}
      title={label}
      aria-label={label}
      className={cn(
        'flex items-center justify-center w-11 h-12 lg:w-8 lg:h-8 my-auto rounded-md transition-colors',
        active
          ? 'bg-[#3B5CF6]/18 text-[#3B5CF6]'
          : 'text-white/50 hover:text-white/90 hover:bg-white/8',
      )}
    >
      <span className="material-icons text-[20px] lg:text-[18px]">{icon}</span>
    </Link>
  )
}

/** Soft accent chips for module headers in the phone drawer. */
const SECTION_ACCENT: Record<string, { chip: string; icon: string; nest: string }> = {
  workforce:  { chip: 'bg-blue-500/15',    icon: 'text-blue-600',    nest: 'bg-blue-500/[0.06] border-blue-500/20' },
  operations: { chip: 'bg-sky-500/15',     icon: 'text-sky-600',     nest: 'bg-sky-500/[0.06] border-sky-500/20' },
  money:      { chip: 'bg-emerald-500/15', icon: 'text-emerald-600', nest: 'bg-emerald-500/[0.06] border-emerald-500/20' },
  properties: { chip: 'bg-violet-500/15',  icon: 'text-violet-600',  nest: 'bg-violet-500/[0.06] border-violet-500/20' },
  farms:      { chip: 'bg-lime-500/15',    icon: 'text-lime-700',    nest: 'bg-lime-500/[0.06] border-lime-500/20' },
  insights:   { chip: 'bg-indigo-500/15',  icon: 'text-indigo-600',  nest: 'bg-indigo-500/[0.06] border-indigo-500/20' },
}

function PanelItems({
  items,
  flags,
  isOwner,
  pathname,
  collapsed,
  onNavigate,
  compact = false,
  accent,
}: {
  items: NavItem[]
  flags: HrNavFlags
  isOwner: boolean
  pathname: string
  collapsed: boolean
  onNavigate?: () => void
  /** Tighter type/spacing for nested phone-drawer children */
  compact?: boolean
  /** Module accent for desktop icon chips */
  accent?: { chip: string; icon: string; nest: string }
}) {
  const visible = items.filter(item => itemVisible(item, flags, isOwner))
  if (visible.length === 0) return null

  // Group items by their `group` property
  const groups: { label: string | null; items: NavItem[] }[] = []
  for (const item of visible) {
    const g = item.group ?? null
    const last = groups[groups.length - 1]
    if (last && last.label === g) {
      last.items.push(item)
    } else {
      groups.push({ label: g, items: [item] })
    }
  }

  const chip = accent?.chip ?? 'bg-primary/10'
  const chipIcon = accent?.icon ?? 'text-primary'

  return (
    <>
      {groups.map((group, gi) => (
        <div key={gi}>
          {group.label && !collapsed && (
            <p
              className={cn(
                'font-semibold uppercase tracking-widest text-text-secondary/70',
                compact ? 'text-[8px] px-2 pt-2 pb-0.5' : 'text-[9px] px-2.5 pt-2.5 pb-1',
              )}
            >
              {group.label}
            </p>
          )}
          {group.items.map(item => {
            const active = navItemActive(pathname, item)
            return (
              <Link
                key={item.href}
                href={item.href}
                prefetch={false}
                title={collapsed ? item.label : undefined}
                aria-label={collapsed ? item.label : undefined}
                onClick={onNavigate}
                className={cn(
                  'flex items-center transition-colors',
                  compact
                    ? 'gap-1.5 mx-0.5 mb-px rounded-md px-2 py-1.5'
                    : 'gap-2 mx-1 mb-0.5 rounded-md',
                  !compact && (collapsed ? 'justify-center px-0 py-1.5' : 'px-1.5 py-1'),
                  active
                    ? compact
                      ? 'bg-primary/15 text-primary font-semibold shadow-[inset_2px_0_0_0_var(--color-primary)]'
                      : 'bg-primary text-white font-medium shadow-sm shadow-primary/20'
                    : compact
                      ? 'text-text-secondary/90 hover:text-text-primary hover:bg-white/80'
                      : 'text-text-primary/75 hover:text-text-primary hover:bg-white/90',
                )}
              >
                <span
                  className={cn(
                    'material-icons shrink-0 flex items-center justify-center',
                    compact
                      ? 'text-[15px]'
                      : collapsed
                        ? cn('text-[15px] w-7 h-7 rounded-md', active ? 'bg-white/20 text-white' : cn(chip, chipIcon))
                        : cn(
                            'text-[14px] w-6 h-6 rounded-md',
                            active ? 'bg-white/20 text-white' : cn(chip, chipIcon),
                          ),
                    active && compact && 'text-primary',
                  )}
                >
                  {item.icon}
                </span>
                {!collapsed && (
                  <span className={cn('truncate', compact ? 'text-[11px] leading-tight' : 'text-[11px] leading-tight')}>
                    {item.label}
                  </span>
                )}
              </Link>
            )
          })}
        </div>
      ))}
    </>
  )
}

// ─── Main component ───────────────────────────────────────────────────────────

interface SidebarProps {
  open: boolean
  onToggle: () => void
  onClose?: () => void
  company: Company | null
  employee: Employee | null
  /** JWT platform admin with no employee row */
  platformOnly?: boolean
}

export default function Sidebar({
  open,
  onToggle,
  onClose,
  company,
  employee,
  platformOnly = false,
}: SidebarProps) {
  const pathname = usePathname()
  const router = useRouter()
  const [flags, setFlags] = useState<HrNavFlags>(() => flagsFromCompany(company))
  const [showPlatform, setShowPlatform] = useState(platformOnly)
  const [panelCollapsed, setPanelCollapsed] = useState(false)
  const [accountOpen, setAccountOpen] = useState(false)
  const [isDesktop, setIsDesktop] = useState(true)
  /** Phone drawer: which module accordion is open (null = all collapsed). */
  const [expandedSectionId, setExpandedSectionId] = useState<string | null>(null)

  useEffect(() => {
    const mq = window.matchMedia('(min-width: 1024px)')
    const apply = () => setIsDesktop(mq.matches)
    apply()
    mq.addEventListener('change', apply)
    return () => mq.removeEventListener('change', apply)
  }, [])

  useEffect(() => {
    setAccountOpen(false)
    if (!isDesktop) onClose?.()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pathname])

  useEffect(() => {
    if (!accountOpen) return
    function onDoc(e: MouseEvent) {
      const t = e.target as HTMLElement | null
      if (t?.closest('[data-account-menu]')) return
      setAccountOpen(false)
    }
    document.addEventListener('mousedown', onDoc)
    return () => document.removeEventListener('mousedown', onDoc)
  }, [accountOpen])

  useEffect(() => {
    let cancelled = false
    async function load() {
      const supabase = createClient()
      if (platformOnly) {
        if (!cancelled) setShowPlatform(true)
        return
      }
      if (!company?.id) {
        const adminOnly = await isPlatformAdmin(supabase)
        if (!cancelled) {
          setShowPlatform(adminOnly)
          setFlags(flagsFromCompany(null))
        }
        return
      }

      // Paint nav from layout company immediately; load admin + workspace in parallel.
      if (company.enabled_modules != null) {
        setFlags(flagsFromCompany(company))
      }

      const [admin, workspace] = await Promise.all([
        isPlatformAdmin(supabase),
        loadCompanyWorkspace(supabase, company.id),
      ])
      if (cancelled) return
      setShowPlatform(admin)
      const modules = workspace?.enabled_modules ?? company.enabled_modules ?? {}
      const { finance } = await resolveFinanceNavFlag(supabase, company.id, modules)
      if (!cancelled) setFlags(resolveHrNavFlags(modules, finance))
    }
    void load()
    return () => { cancelled = true }
  }, [company?.id, company?.enabled_modules, platformOnly])

  useEffect(() => {
    function onModulesUpdated(ev: Event) {
      const detail = (ev as CustomEvent<ModulesUpdatedDetail>).detail
      if (!detail || detail.companyId !== company?.id) return
      clearCompanyWorkspaceCache(detail.companyId)
      void (async () => {
        const supabase = createClient()
        const { finance } = await resolveFinanceNavFlag(supabase, detail.companyId, detail.enabledModules)
        setFlags(resolveHrNavFlags(detail.enabledModules, finance))
      })()
    }
    window.addEventListener(MODULES_UPDATED_EVENT, onModulesUpdated)
    return () => window.removeEventListener(MODULES_UPDATED_EVENT, onModulesUpdated)
  }, [company?.id])

  const isOwner = (employee?.access_level ?? '').toLowerCase() === 'owner'
  const brand = useCompanyBrand(platformOnly ? null : company, { canCopyOldLogo: isHrOrAbove(employee?.access_level) })

  const sections = useMemo(() => {
    if (platformOnly) return [] as NavSection[]
    return NAV_SECTIONS
      .map(section => ({
        ...section,
        items: section.items.filter(item => itemVisible(item, flags, isOwner)),
      }))
      .filter(section => section.items.length > 0)
  }, [flags, isOwner, platformOnly])

  // Which section is currently active (drives which top tab is highlighted and panel content)
  const activeSection = useMemo(() => {
    return sections.find(section =>
      section.items.some(item => navItemActive(pathname, item))
    ) ?? null
  }, [pathname, sections])

  // Sync CSS variable so main content can adjust left padding (0 on phones — panel is a drawer).
  useEffect(() => {
    const apply = () => {
      const desktop = window.matchMedia('(min-width: 1024px)').matches
      const w = !desktop
        ? 0
        : activeSection
          ? (panelCollapsed ? 40 : 156)
          : 0
      document.documentElement.style.setProperty('--sidebar-panel-w', `${w}px`)
    }
    apply()
    const mq = window.matchMedia('(min-width: 1024px)')
    mq.addEventListener('change', apply)
    return () => mq.removeEventListener('change', apply)
  }, [activeSection, panelCollapsed])

  async function handleSignOut() {
    const supabase = createClient()
    const { revokeCodeSession } = await import('@/lib/auth/session')
    const { clearAllAuthLocalState } = await import('@/lib/auth/code-session')
    await revokeCodeSession(supabase)
    await supabase.auth.signOut({ scope: 'local' })
    clearAllAuthLocalState()
    router.push('/auth/id-entry')
    router.refresh()
  }

  const displayName = employee
    ? `${employee.name} ${employee.surname}`
    : platformOnly
      ? 'Platform Operator'
      : 'Unknown'
  const roleLabel = employee?.access_level
    ? employee.access_level.charAt(0).toUpperCase() + employee.access_level.slice(1)
    : platformOnly
      ? 'Platform Admin'
      : ''

  const showMobileDrawer = open && !isDesktop
  const desktopPanel = Boolean(activeSection && !platformOnly)

  // When the phone drawer opens, expand the module that matches the current route.
  // Only sync on open transition so a later flags refresh does not collapse a user expand.
  useEffect(() => {
    if (!showMobileDrawer) {
      setExpandedSectionId(null)
      return
    }
    setExpandedSectionId(activeSection?.id ?? null)
    // eslint-disable-next-line react-hooks/exhaustive-deps -- intentional: open transition only
  }, [showMobileDrawer])

  const showMyPa = !platformOnly && itemVisible(
    { label: 'My PA', href: '/dashboard/pa', icon: 'task_alt', flag: 'myPa' },
    flags,
    isOwner,
  )
  const showMyClaims = !platformOnly && itemVisible(
    { label: 'My claims', href: '/dashboard/my-claims', icon: 'receipt_long', flag: 'payroll' },
    flags,
    isOwner,
  )
  const isRep = useIsCommissionRep(company?.id, employee?.id)
  const showMyCommission = !platformOnly && isRep
  const showMessages = !platformOnly && itemVisible(
    { label: 'Messages', href: '/dashboard/messages', icon: 'chat', flag: 'messaging' },
    flags,
    isOwner,
  )

  return (
    <>
      {/* ── TOP NAV BAR ─────────────────────────────────────────────── */}
      <header className="app-chrome-top flex items-stretch shrink-0 bg-[#0C111D] border-b border-white/8 z-30">
        <div className="flex min-w-0 flex-1 items-stretch overflow-x-auto">

        <button
          type="button"
          onClick={onToggle}
          className="lg:hidden flex items-center justify-center w-11 shrink-0 self-stretch text-white/80 hover:text-white hover:bg-white/10"
          aria-label={open ? 'Close menu' : 'Open menu'}
          aria-expanded={showMobileDrawer}
        >
          <span className="material-icons text-[22px]">{open ? 'close' : 'menu'}</span>
        </button>

        {/* Logo + company name */}
        <div className="flex items-center gap-2 px-3 lg:border-r lg:border-white/10 shrink-0 min-w-0">
          {platformOnly || !company ? (
            <div className="w-7 h-7 lg:w-6 lg:h-6 rounded-md bg-[#3B5CF6] flex items-center justify-center shrink-0">
              <span className="material-icons text-white text-[14px]">bolt</span>
            </div>
          ) : (
            <CompanyMark name={brand.name ?? company.name} logoUrl={brand.logoUrl} size={28} />
          )}
          <span className="text-[13px] lg:text-[12px] font-semibold text-white truncate max-w-[200px] lg:max-w-[140px]" title={company?.name ?? undefined}>
            {company?.name ?? (platformOnly ? 'KaiSync Platform' : 'KaiSync')}
          </span>
        </div>

        {/* Desktop-only: primary tabs + module tabs (phones use the hamburger drawer) */}
        <div className="hidden lg:contents">
          <NavTopBtn
            href="/dashboard/overview"
            icon="home"
            label="Overview"
            active={!activeSection && isItemActive(pathname, '/dashboard/overview')}
          />
          {showMyPa && (
            <NavTopBtn
              href="/dashboard/pa"
              icon="task_alt"
              label="My PA"
              active={isItemActive(pathname, '/dashboard/pa')}
            />
          )}
          {showMyClaims && (
            <NavTopBtn
              href="/dashboard/my-claims"
              icon="receipt_long"
              label="My claims"
              active={isItemActive(pathname, '/dashboard/my-claims')}
            />
          )}
          {showMyCommission && (
            <NavTopBtn
              href="/dashboard/my-commission"
              icon="trending_up"
              label="My commission"
              active={isItemActive(pathname, '/dashboard/my-commission')}
            />
          )}
          {showMessages && (
            <NavTopBtn
              href="/dashboard/messages"
              icon="chat"
              label="Messages"
              active={isItemActive(pathname, '/dashboard/messages')}
            />
          )}

          <div className="w-px bg-white/10 mx-2 self-stretch shrink-0" />

          {!platformOnly && sections.map(section => (
            <NavTopBtn
              key={section.id}
              href={section.items[0]?.href ?? '#'}
              icon={section.icon}
              label={section.label}
              active={activeSection?.id === section.id}
            />
          ))}
          {showPlatform && (
            <NavTopBtn
              href="/dashboard/platform"
              icon="admin_panel_settings"
              label="Platform"
              active={isItemActive(pathname, '/dashboard/platform')}
            />
          )}
        </div>
        </div>

        {/* ── Right icon buttons: Notifications, Settings ── */}
        {!platformOnly && (
          <>
            <NavIconBtn
              href="/dashboard/notifications"
              icon="notifications"
              label="Notifications"
              active={isItemActive(pathname, '/dashboard/notifications')}
            />
            {itemVisible({ label: 'Settings', href: '/dashboard/settings', icon: 'settings', flag: 'settings' }, flags, isOwner) && (
              <NavIconBtn
                href="/dashboard/settings"
                icon="settings"
                label="Settings"
                active={isItemActive(pathname, '/dashboard/settings')}
              />
            )}
          </>
        )}

        {/* Avatar + tap dropdown */}
        <div className="flex items-center px-2 sm:px-3 border-l border-white/10 ml-1" data-account-menu>
          <div className="relative">
            <button
              type="button"
              onClick={() => setAccountOpen(v => !v)}
              className="w-9 h-9 lg:w-7 lg:h-7 rounded-full bg-[#3B5CF6] flex items-center justify-center text-white text-[11px] font-semibold"
              title={displayName}
              aria-label="Account menu"
              aria-expanded={accountOpen}
            >
              {getInitials(displayName)}
            </button>
            {accountOpen && (
              <div className="absolute right-0 top-full mt-1 w-52 bg-surface border border-divider rounded-lg shadow-lg z-50">
                <div className="px-3 py-2 border-b border-divider">
                  <p className="text-[12px] font-medium text-text-primary truncate">{displayName}</p>
                  <p className="text-[11px] text-text-secondary">{roleLabel}</p>
                </div>
                <Link
                  href="/dashboard/profile"
                  prefetch={false}
                  onClick={() => setAccountOpen(false)}
                  className="flex items-center gap-2 px-3 py-2.5 text-[13px] text-text-secondary hover:text-text-primary hover:bg-surface-elevated"
                >
                  <span className="material-icons text-[18px]">person</span>
                  My Profile
                </Link>
                <Link
                  href="/dashboard/active-sessions"
                  prefetch={false}
                  onClick={() => setAccountOpen(false)}
                  className="flex items-center gap-2 px-3 py-2.5 text-[13px] text-text-secondary hover:text-text-primary hover:bg-surface-elevated"
                >
                  <span className="material-icons text-[18px]">manage_accounts</span>
                  Active Sessions
                </Link>
                {isOwner && (
                  <Link
                    href="/dashboard/activity-log"
                    prefetch={false}
                    onClick={() => setAccountOpen(false)}
                    className="flex items-center gap-2 px-3 py-2.5 text-[13px] text-text-secondary hover:text-text-primary hover:bg-surface-elevated"
                  >
                    <span className="material-icons text-[18px]">history</span>
                    Activity Log
                  </Link>
                )}
                <div className="border-t border-divider" />
                {!platformOnly && itemVisible({ label: 'Settings', href: '/dashboard/settings', icon: 'settings', flag: 'settings' }, flags, isOwner) && (
                  <Link
                    href="/dashboard/settings"
                    prefetch={false}
                    onClick={() => setAccountOpen(false)}
                    className="flex items-center gap-2 px-3 py-2.5 text-[13px] text-text-secondary hover:text-text-primary hover:bg-surface-elevated"
                  >
                    <span className="material-icons text-[18px]">settings</span>
                    Settings
                  </Link>
                )}
                <PwaInstallButton
                  className="flex w-full items-center gap-2 px-3 py-2.5 text-[13px] text-text-secondary hover:text-text-primary hover:bg-surface-elevated"
                />
                <div className="border-t border-divider" />
                <button
                  type="button"
                  onClick={handleSignOut}
                  className="flex w-full items-center gap-2 px-3 py-2.5 text-[13px] text-text-secondary hover:text-text-primary hover:bg-surface-elevated"
                >
                  <span className="material-icons text-[18px]">logout</span>
                  Sign out
                </button>
              </div>
            )}
          </div>
        </div>
      </header>

      {/* Mobile drawer backdrop */}
      {showMobileDrawer && (
        <div
          className="fixed inset-0 bg-black/50 z-40 lg:hidden"
          style={{ top: 'var(--app-chrome-offset)' }}
          onClick={onClose}
          aria-hidden
        />
      )}

      {/* ── LEFT PANEL (desktop fixed / phone drawer) ───────────────── */}
      {((desktopPanel && isDesktop && !platformOnly) || showMobileDrawer) && (
        <aside
          className={cn(
            'fixed left-0 bottom-0 flex flex-col shrink-0 border-r border-divider overflow-hidden transition-transform duration-200 z-50 safe-pb',
            'w-72 lg:transition-[width]',
            // Soft wash on phone + desktop — avoid flat grey slab
            'bg-gradient-to-b from-[#E8F0FF] via-[#F5F8FF] to-white',
            showMobileDrawer ? 'translate-x-0' : 'max-lg:-translate-x-full',
            desktopPanel ? 'lg:translate-x-0' : 'lg:-translate-x-full',
            panelCollapsed ? 'lg:w-10' : 'lg:w-[156px]',
          )}
          style={{ top: 'var(--app-chrome-offset)' }}
        >
          <div className="flex items-center justify-between px-2 pt-1.5 pb-1 shrink-0">
            {(!panelCollapsed || !isDesktop) && (
              <span className={cn(
                'font-semibold uppercase tracking-[0.12em] px-1',
                isDesktop ? 'text-[9px] text-primary/60' : 'text-[10px] text-primary/70',
              )}>
                {isDesktop ? (activeSection?.label ?? 'Menu') : 'Menu'}
              </span>
            )}
            <button
              type="button"
              onClick={() => {
                if (!isDesktop) onClose?.()
                else setPanelCollapsed(v => !v)
              }}
              className={cn(
                'w-8 h-8 lg:w-6 lg:h-6 rounded-md flex items-center justify-center transition-colors',
                isDesktop
                  ? 'text-text-secondary/80 hover:text-primary hover:bg-white/80'
                  : 'text-primary/70 hover:text-primary hover:bg-primary/10',
                panelCollapsed && isDesktop && 'mx-auto',
              )}
              title={isDesktop ? (panelCollapsed ? 'Expand panel' : 'Collapse panel') : 'Close menu'}
            >
              <span className="material-icons text-[16px] lg:text-[14px]">
                {isDesktop ? (panelCollapsed ? 'chevron_right' : 'chevron_left') : 'close'}
              </span>
            </button>
          </div>

          <nav className="flex-1 overflow-y-auto py-1">
            {/* Phone: pinned destinations + expandable modules (no flat parent/child mix). */}
            {!isDesktop && (
              <div className="px-2 pb-3 space-y-1">
                <Link
                  href="/dashboard/overview"
                  prefetch={false}
                  onClick={onClose}
                  className={cn(
                    'flex items-center gap-2.5 rounded-xl px-2.5 h-10 text-[12px] font-medium transition-colors',
                    isItemActive(pathname, '/dashboard/overview') && !activeSection
                      ? 'bg-primary text-white shadow-sm shadow-primary/25'
                      : 'text-text-primary/80 hover:bg-white/80',
                  )}
                >
                  <span className={cn(
                    'material-icons text-[18px] w-7 h-7 rounded-lg flex items-center justify-center shrink-0',
                    isItemActive(pathname, '/dashboard/overview') && !activeSection
                      ? 'bg-white/20 text-white'
                      : 'bg-primary/10 text-primary',
                  )}>home</span>
                  Overview
                </Link>
                {showMyPa && (
                  <Link
                    href="/dashboard/pa"
                    prefetch={false}
                    onClick={onClose}
                    className={cn(
                      'flex items-center gap-2.5 rounded-xl px-2.5 h-10 text-[12px] font-medium transition-colors',
                      isItemActive(pathname, '/dashboard/pa')
                        ? 'bg-primary text-white shadow-sm shadow-primary/25'
                        : 'text-text-primary/80 hover:bg-white/80',
                    )}
                  >
                    <span className={cn(
                      'material-icons text-[18px] w-7 h-7 rounded-lg flex items-center justify-center shrink-0',
                      isItemActive(pathname, '/dashboard/pa')
                        ? 'bg-white/20 text-white'
                        : 'bg-sky-500/15 text-sky-600',
                    )}>task_alt</span>
                    My PA
                  </Link>
                )}
                {showMyClaims && (
                  <Link
                    href="/dashboard/my-claims"
                    prefetch={false}
                    onClick={onClose}
                    className={cn(
                      'flex items-center gap-2.5 rounded-xl px-2.5 h-10 text-[12px] font-medium transition-colors',
                      isItemActive(pathname, '/dashboard/my-claims')
                        ? 'bg-primary text-white shadow-sm shadow-primary/25'
                        : 'text-text-primary/80 hover:bg-white/80',
                    )}
                  >
                    <span className={cn(
                      'material-icons text-[18px] w-7 h-7 rounded-lg flex items-center justify-center shrink-0',
                      isItemActive(pathname, '/dashboard/my-claims')
                        ? 'bg-white/20 text-white'
                        : 'bg-emerald-500/15 text-emerald-600',
                    )}>receipt_long</span>
                    My claims
                  </Link>
                )}
                {showMyCommission && (
                  <Link
                    href="/dashboard/my-commission"
                    prefetch={false}
                    onClick={onClose}
                    className={cn(
                      'flex items-center gap-2.5 rounded-xl px-2.5 h-10 text-[12px] font-medium transition-colors',
                      isItemActive(pathname, '/dashboard/my-commission')
                        ? 'bg-primary text-white shadow-sm shadow-primary/25'
                        : 'text-text-primary/80 hover:bg-white/80',
                    )}
                  >
                    <span className={cn(
                      'material-icons text-[18px] w-7 h-7 rounded-lg flex items-center justify-center shrink-0',
                      isItemActive(pathname, '/dashboard/my-commission')
                        ? 'bg-white/20 text-white'
                        : 'bg-violet-500/15 text-violet-600',
                    )}>trending_up</span>
                    My commission
                  </Link>
                )}
                {showMessages && (
                  <Link
                    href="/dashboard/messages"
                    prefetch={false}
                    onClick={onClose}
                    className={cn(
                      'flex items-center gap-2.5 rounded-xl px-2.5 h-10 text-[12px] font-medium transition-colors',
                      isItemActive(pathname, '/dashboard/messages')
                        ? 'bg-primary text-white shadow-sm shadow-primary/25'
                        : 'text-text-primary/80 hover:bg-white/80',
                    )}
                  >
                    <span className={cn(
                      'material-icons text-[18px] w-7 h-7 rounded-lg flex items-center justify-center shrink-0',
                      isItemActive(pathname, '/dashboard/messages')
                        ? 'bg-white/20 text-white'
                        : 'bg-violet-500/15 text-violet-600',
                    )}>chat</span>
                    Messages
                  </Link>
                )}

                {!platformOnly && sections.length > 0 && (
                  <p className="text-[9px] font-bold uppercase tracking-[0.14em] text-primary/55 px-2.5 pt-3 pb-1">
                    Modules
                  </p>
                )}

                {!platformOnly && sections.map(section => {
                  const expanded = expandedSectionId === section.id
                  const sectionActive = activeSection?.id === section.id
                  const accent = SECTION_ACCENT[section.id] ?? SECTION_ACCENT.workforce
                  return (
                    <div key={section.id} className="mb-0.5">
                      <button
                        type="button"
                        onClick={() => setExpandedSectionId(expanded ? null : section.id)}
                        aria-expanded={expanded}
                        className={cn(
                          'flex w-full items-center gap-2 rounded-xl px-2 h-10 text-[12px] font-semibold text-left transition-colors',
                          sectionActive || expanded
                            ? 'bg-white text-text-primary shadow-sm ring-1 ring-black/5'
                            : 'text-text-primary/75 hover:bg-white/70',
                        )}
                      >
                        <span className={cn(
                          'material-icons text-[16px] w-7 h-7 rounded-lg flex items-center justify-center shrink-0',
                          accent.chip,
                          accent.icon,
                        )}>
                          {section.icon}
                        </span>
                        <span className="flex-1 truncate">{section.label}</span>
                        <span className={cn(
                          'material-icons text-[16px] shrink-0',
                          expanded ? 'text-primary' : 'text-text-secondary/60',
                        )}>
                          {expanded ? 'expand_less' : 'expand_more'}
                        </span>
                      </button>
                      {expanded && (
                        <div className={cn(
                          'mt-1 mb-1.5 ml-2 mr-1 rounded-xl border px-1 py-1',
                          accent.nest,
                        )}>
                          <PanelItems
                            items={section.items}
                            flags={flags}
                            isOwner={isOwner}
                            pathname={pathname}
                            collapsed={false}
                            onNavigate={onClose}
                            compact
                          />
                        </div>
                      )}
                    </div>
                  )
                })}

                {showPlatform && (
                  <Link
                    href="/dashboard/platform"
                    prefetch={false}
                    onClick={onClose}
                    className={cn(
                      'flex items-center gap-2.5 rounded-xl px-2.5 h-10 text-[12px] font-medium mt-1 transition-colors',
                      isItemActive(pathname, '/dashboard/platform')
                        ? 'bg-primary text-white shadow-sm shadow-primary/25'
                        : 'text-text-primary/80 hover:bg-white/80',
                    )}
                  >
                    <span className={cn(
                      'material-icons text-[18px] w-7 h-7 rounded-lg flex items-center justify-center shrink-0',
                      isItemActive(pathname, '/dashboard/platform')
                        ? 'bg-white/20 text-white'
                        : 'bg-slate-500/15 text-slate-600',
                    )}>admin_panel_settings</span>
                    Platform
                  </Link>
                )}
              </div>
            )}

            {/* Desktop: contextual items for the active module tab only */}
            {isDesktop && activeSection && (
              <PanelItems
                items={activeSection.items}
                flags={flags}
                isOwner={isOwner}
                pathname={pathname}
                collapsed={panelCollapsed}
                onNavigate={onClose}
                accent={SECTION_ACCENT[activeSection.id] ?? SECTION_ACCENT.workforce}
              />
            )}
          </nav>
        </aside>
      )}
    </>
  )
}
