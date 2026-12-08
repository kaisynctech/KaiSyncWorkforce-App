'use client'

import { HrModuleGate } from '@/components/HrModuleGate'

export default function FormsLayout({ children }: { children: React.ReactNode }) {
  return <HrModuleGate flag="paperless">{children}</HrModuleGate>
}
