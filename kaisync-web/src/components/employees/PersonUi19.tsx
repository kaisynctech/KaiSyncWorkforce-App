'use client'

/** UI-19 for one person who is leaving (31 Dec 2026): they need it to claim UIF benefits. */
import { useState } from 'react'
import { createClient } from '@/lib/supabase/client'
import { loadUi19, ui19EmployerIssues } from '@/lib/ui19-data'
import { buildUi19Pdf, monthName, ui19Rows } from '@/lib/ui19'

export function PersonUi19({ employeeId, companyId, lastDay, name }: { employeeId: string; companyId: string; lastDay: string; name: string }) {
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<string | null>(null)
  const [month, setMonth] = useState(lastDay.slice(0, 7))

  async function download() {
    setBusy(true); setMsg(null)
    try {
      const d = await loadUi19(createClient(), companyId, month, employeeId)
      const rows = ui19Rows(d.people, d.slips, month)
      if (!rows.length) { setMsg(`${name} was not employed in ${monthName(month)}.`); return }
      const issues = [...ui19EmployerIssues(d.employer), ...rows[0].issues]
      buildUi19Pdf(d.employer, rows, month).save(`UI-19 ${name} ${monthName(month)}.pdf`)
      if (issues.length) setMsg(`Downloaded. Check: ${issues.join('; ')}.`)
    } catch (e) { setMsg(e instanceof Error ? e.message : 'Could not make the UI-19.') }
    finally { setBusy(false) }
  }

  return (
    <div className="flex flex-wrap items-end gap-2">
      <label className="text-[12px] text-text-secondary">UI-19 month<br />
        <input type="month" aria-label="UI-19 month" value={month} onChange={e => e.target.value && setMonth(e.target.value)} className="h-8 rounded-md border border-border bg-surface px-2 text-[12.5px]" />
      </label>
      <button type="button" disabled={busy} onClick={() => void download()} className="h-8 px-3 rounded-md border border-border text-[12.5px] disabled:opacity-50">{busy ? 'Making…' : 'Download UI-19'}</button>
      {msg && <p className="w-full text-[12.5px] text-[#92400E]">{msg}</p>}
    </div>
  )
}
