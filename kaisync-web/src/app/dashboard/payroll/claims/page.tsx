'use client'

/** Payroll › Claims (23 Dec 2026): every staff claim, the same list as Workforce › Claims, inside Payroll. */

import { PayrollTabs } from '@/components/payroll/PayrollTabs'
import StaffClaimsPage from '@/app/dashboard/workforce/claims/page'

export default function PayrollClaimsPage() {
  return (
    <div className="h-full flex flex-col">
      <div className="px-4 pt-3 pb-3 border-b border-divider shrink-0 bg-surface">
        <h1 className="text-[18px] font-semibold text-text-primary">Payroll</h1>
        <PayrollTabs active="claims" />
      </div>
      <div className="flex-1 min-h-0">
        <StaffClaimsPage />
      </div>
    </div>
  )
}
