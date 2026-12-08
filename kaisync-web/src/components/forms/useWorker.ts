'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { createClient } from '@/lib/supabase/client'
import { resolveCurrentMember } from '@/lib/supabase/resolve-company'
import type { WorkerIds } from '@/lib/digital-forms'

/** The signed-in worker (email or code sign-in) for the forms screens. */
export function useWorker(enabled: boolean) {
  const ref = useRef<WorkerIds>({ companyId: null, employeeId: null, token: null })
  const [ready, setReady] = useState(false)
  const [missing, setMissing] = useState(false)

  useEffect(() => {
    if (!enabled) return
    let cancelled = false
    void (async () => {
      const supabase = createClient()
      const member = await resolveCurrentMember(supabase)
      if (cancelled) return
      if (!member) { setMissing(true); return }
      const token = member.sessionToken ?? (await supabase.auth.getSession()).data.session?.access_token ?? null
      ref.current = { companyId: member.companyId, employeeId: member.employeeId, token }
      setReady(true)
    })()
    return () => { cancelled = true }
  }, [enabled])

  const ids = useCallback(() => ref.current, [])
  return { ids, ready, missing }
}
