'use client'

/** Payroll › SARS (23 Dec 2026): EMP201 per month, filing record, what to fix before filing. */

import { PayrollTabs } from '@/components/payroll/PayrollTabs'
import { SarsTab } from '@/components/payroll/SarsTab'

export default function PayrollSarsPage() {
  return (
    <div className="h-full flex flex-col">
      <div className="px-4 pt-3 pb-3 border-b border-divider shrink-0 bg-surface">
        <h1 className="text-[18px] font-semibold text-text-primary">Payroll</h1>
        <PayrollTabs active="sars" />
      </div>
      <SarsTab />
    </div>
  )
}
