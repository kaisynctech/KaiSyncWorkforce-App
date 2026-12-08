'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import { createClient } from '@/lib/supabase/client'
import { StatusPill } from '@/components/forms/FormBits'
import { FormDrawer } from '@/components/forms/FormDrawer'
import { addDays, DateRangeButton, dayOf, ListFooter, optionsOf, PickFilter, todayStr } from '@/components/forms/ListParts'
import { MONEY_TD, MONEY_TH } from '@/components/ui/StatusFilterTabs'
import { DEFAULT_PAGE_SIZE } from '@/lib/list-pagination'
import { loadFormRecord, saveFormPdf, type OfficeTemplate } from '@/lib/forms-office'
import { dayLabel, formError, STATUS_TEXT, timeOf, type FormRecord, type FormStatus } from '@/lib/digital-forms'
import { cn } from '@/lib/utils'

type Sub = {
  id: string; template_id: string; form_date: string | null; status: FormStatus; failed_items: string[]; submitted_at: string
  verified_at: string | null; verifier: string | null; topic: string | null; signoff_name: string | null
  attendees?: { employee_id?: string; signature?: string; signed_at?: string }[]
}
type Row = { key: string; day: string; form: string; detail: string; failed: string[]; by: string; status: FormStatus | 'not_done'; id: string | null; sort: string }

const COLS = 'id, template_id, form_date, status, failed_items, submitted_at, verified_at, verifier:verification->>name, topic:data->>topic, signoff_name:signoff->>name'

/** Employee profile → Forms: every form this person filled in or signed, and days they clocked in without doing the check. */
export function EmployeeFormsTab({ employeeId, companyId, companyName }: { employeeId: string; companyId: string; companyName: string }) {
  const t = todayStr()
  const [from, setFrom] = useState(`${t.slice(0, 8)}01`)
  const [to, setTo] = useState(t)
  const [templates, setTemplates] = useState<OfficeTemplate[]>([])
  const [subs, setSubs] = useState<Sub[]>([])
  const [talks, setTalks] = useState<Sub[]>([])
  const [ins, setIns] = useState<Record<string, string>>({})
  const [loading, setLoading] = useState(true)
  const [err, setErr] = useState<string | null>(null)
  const [fForm, setFForm] = useState<string[]>([])
  const [fFailed, setFFailed] = useState<string[]>([])
  const [fStatus, setFStatus] = useState<string[]>([])
  const [page, setPage] = useState(1)
  const [pageSize, setPageSize] = useState<number>(DEFAULT_PAGE_SIZE)
  const [open, setOpen] = useState<FormRecord | null>(null)
  const [busy, setBusy] = useState<string | null>(null)

  const load = useCallback(async () => {
    setLoading(true)
    setErr(null)
    const sb = createClient()
    try {
      const { data: tData, error } = await sb.from('workflow_form_templates').select('id, name, kind, config, created_at').eq('company_id', companyId)
      if (error) throw error
      const tpl = (tData as OfficeTemplate[]) ?? []
      setTemplates(tpl)
      const daily = tpl.find(x => x.kind === 'daily_check')
      const regIds = tpl.filter(x => x.kind === 'register').map(x => x.id)
      const [sRes, tRes, pRes] = await Promise.all([
        sb.from('workflow_form_submissions').select(COLS).eq('company_id', companyId).eq('submitted_by', employeeId)
          .gte('form_date', from).lte('form_date', to).limit(1000),
        regIds.length ? sb.from('workflow_form_submissions').select(`${COLS}, attendees:data->attendees`).in('template_id', regIds)
          .gte('form_date', from).lte('form_date', to).contains('data', { attendees: [{ employee_id: employeeId }] }).limit(1000)
          : Promise.resolve({ data: [], error: null }),
        daily ? sb.from('time_punches').select('date_time').eq('employee_id', employeeId).eq('type', 'in')
          .gte('date_time', `${from}T00:00:00+02:00`).lt('date_time', `${addDays(to, 1)}T00:00:00+02:00`).order('date_time').limit(1000)
          : Promise.resolve({ data: [], error: null }),
      ])
      if (sRes.error) throw sRes.error
      setSubs((sRes.data as Sub[]) ?? [])
      setTalks((tRes.data as Sub[]) ?? [])
      const first: Record<string, string> = {}
      for (const p of (pRes.data as { date_time: string }[]) ?? []) { const d = dayOf(p.date_time); if (!first[d]) first[d] = p.date_time }
      setIns(first)
    } catch (e) { setErr(formError(e as { message?: string })) }
    setLoading(false)
  }, [companyId, employeeId, from, to])

  // eslint-disable-next-line react-hooks/set-state-in-effect -- load on open (same as the other profile tabs)
  useEffect(() => { void load() }, [load])

  const tplName = useCallback((id: string) => templates.find(x => x.id === id)?.name ?? 'Form', [templates])
  const daily = templates.find(x => x.kind === 'daily_check') ?? null

  const rows = useMemo<Row[]>(() => {
    const out: Row[] = []
    const checkedDays = new Set<string>()
    for (const s of subs) {
      const kind = templates.find(x => x.id === s.template_id)?.kind
      if (kind === 'register') continue
      if (kind === 'daily_check' && s.form_date) checkedDays.add(s.form_date)
      out.push({
        key: s.id, id: s.id, day: s.form_date ?? s.submitted_at.slice(0, 10), form: tplName(s.template_id),
        detail: kind === 'daily_check' ? `${ins[s.form_date ?? ''] ? `Clocked in ${timeOf(ins[s.form_date ?? ''])} · ` : ''}checked ${timeOf(s.submitted_at)}` : `Submitted ${timeOf(s.submitted_at)}`,
        failed: s.failed_items ?? [], by: s.verifier ? `${s.verifier} · ${timeOf(s.verified_at)}` : '', status: s.status, sort: s.submitted_at,
      })
    }
    for (const s of talks) {
      const me = (s.attendees ?? []).find(a => a.employee_id === employeeId)
      out.push({
        key: s.id, id: s.id, day: s.form_date ?? '', form: 'Toolbox talk',
        detail: `${s.topic ?? ''} · ${me?.signature ? `signed ${timeOf(me.signed_at)}` : 'not signed'}`,
        failed: [], by: s.signoff_name ?? '', status: s.status, sort: s.submitted_at,
      })
    }
    if (daily) {
      const since = daily.created_at ? dayOf(daily.created_at) : ''
      for (const [d, at] of Object.entries(ins)) {
        if (checkedDays.has(d) || d < since) continue
        out.push({ key: `nd-${d}`, id: null, day: d, form: daily.name, detail: `Clocked in ${timeOf(at)} · not done`, failed: [], by: '', status: 'not_done', sort: at })
      }
    }
    return out.sort((a, b) => b.day.localeCompare(a.day) || b.sort.localeCompare(a.sort))
  }, [subs, talks, ins, templates, daily, employeeId, tplName])

  const shown = rows.filter(r =>
    (fForm.length === 0 || fForm.includes(r.form))
    && (fFailed.length === 0 || (fFailed.includes('any') && r.failed.length > 0) || (fFailed.includes('none') && r.failed.length === 0))
    && (fStatus.length === 0 || fStatus.includes(r.status)))
  const start = (Math.min(page, Math.max(1, Math.ceil(shown.length / pageSize))) - 1) * pageSize

  const ppeRows = rows.filter(r => r.form === daily?.name)
  const done = ppeRows.filter(r => r.status !== 'not_done').length
  const tiles = [
    { v: daily ? `${done} of ${ppeRows.length}` : '—', l: 'PPE checks done', c: '' },
    { v: String(ppeRows.filter(r => r.failed.length > 0).length), l: 'with failed items', c: 'text-red-700' },
    { v: String(ppeRows.filter(r => r.status === 'not_cleared').length), l: 'not cleared to work', c: '' },
    { v: String(talks.filter(s => (s.attendees ?? []).some(a => a.employee_id === employeeId && a.signature)).length), l: 'toolbox talks signed', c: '' },
  ]
  const TH = `${MONEY_TH} text-left`

  async function openRow(id: string) {
    try { setOpen(await loadFormRecord(createClient(), id, templates)) } catch (e) { setErr(formError(e as { message?: string })) }
  }
  async function pdf(id: string) {
    setBusy(id)
    try { await saveFormPdf(createClient(), companyId, companyName, await loadFormRecord(createClient(), id, templates)) } catch (e) { setErr(formError(e as { message?: string })) }
    setBusy(null)
  }

  if (!loading && templates.every(x => x.kind === 'form') && rows.length === 0) {
    return <p className="py-10 text-center text-[12px] text-text-secondary">No forms are set up for this company yet.</p>
  }

  return (
    <div className="space-y-3">
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        {tiles.map(x => (
          <div key={x.l} className="rounded-lg border border-divider bg-surface px-3 py-2">
            <p className={cn('text-[17px] font-bold text-text-primary', x.c)}>{loading ? '…' : x.v}</p>
            <p className="text-[11px] text-text-secondary">{x.l}</p>
          </div>
        ))}
      </div>
      <div className="overflow-hidden rounded-xl border border-divider bg-surface">
        <div className="flex flex-wrap items-center gap-2 border-b border-divider px-3 py-2">
          <DateRangeButton from={from} to={to} onChange={(a, b) => { setFrom(a); setTo(b); setPage(1) }} />
          <button type="button" disabled={!fForm.length && !fFailed.length && !fStatus.length}
            onClick={() => { setFForm([]); setFFailed([]); setFStatus([]); setPage(1) }}
            className="ml-auto inline-flex h-8 items-center gap-1 rounded-md border border-divider px-2.5 text-[11px] font-medium text-text-secondary disabled:opacity-40">
            <span className="material-icons text-[14px]">filter_alt_off</span>Reset filters
          </button>
        </div>
        {err && <p className="px-3 py-2 text-[12px] text-red-700">{err}</p>}
        {loading ? <p className="py-10 text-center text-[12px] text-text-secondary">Loading…</p> : (
          <table className="w-full">
            <thead>
              <tr className="border-b border-divider bg-surface-elevated">
                <th className={TH}>Date</th>
                <th className={TH}><PickFilter label="Form" options={optionsOf(rows.map(r => r.form))} selected={fForm} onChange={v => { setFForm(v); setPage(1) }} /></th>
                <th className={cn(TH, 'hidden sm:table-cell')}>Detail</th>
                <th className={cn(TH, 'hidden sm:table-cell')}><PickFilter label="Failed items" options={[{ id: 'any', label: 'Has failed items' }, { id: 'none', label: 'No failed items' }]} selected={fFailed} onChange={v => { setFFailed(v); setPage(1) }} /></th>
                <th className={cn(TH, 'hidden md:table-cell')}>Verified / signed off by</th>
                <th className={TH}><PickFilter label="Status" options={optionsOf(rows.map(r => r.status)).map(o => ({ id: o.id, label: o.id === 'not_done' ? 'Not done' : STATUS_TEXT[o.id as FormStatus] }))} selected={fStatus} onChange={v => { setFStatus(v); setPage(1) }} /></th>
                <th className={MONEY_TH} />
              </tr>
            </thead>
            <tbody className="divide-y divide-divider">
              {shown.length === 0 && <tr><td colSpan={7} className="py-8 text-center text-[12px] text-text-secondary">No forms for these dates.</td></tr>}
              {shown.slice(start, start + pageSize).map(r => (
                <tr key={r.key} onClick={() => r.id && void openRow(r.id)} className={cn(r.id && 'cursor-pointer hover:bg-surface-elevated')}>
                  <td className={MONEY_TD}>{dayLabel(r.day)}</td>
                  <td className={MONEY_TD}><div className="font-medium text-text-primary">{r.form}</div><div className="text-[10.5px] text-text-secondary sm:hidden">{r.detail}</div></td>
                  <td className={cn(MONEY_TD, 'hidden text-text-secondary sm:table-cell')}>{r.detail}</td>
                  <td className={cn(MONEY_TD, 'hidden sm:table-cell', r.failed.length ? 'font-semibold text-red-700' : 'text-text-secondary')}>{r.failed.length ? r.failed.join(', ') : '—'}</td>
                  <td className={cn(MONEY_TD, 'hidden md:table-cell')}>{r.by || '—'}</td>
                  <td className={MONEY_TD}><StatusPill status={r.status === 'not_done' ? null : r.status} /></td>
                  <td className={cn(MONEY_TD, 'text-right')} onClick={e => e.stopPropagation()}>
                    {r.id && templates.find(x => x.name === r.form)?.kind !== 'form' && (
                      <button type="button" disabled={busy === r.id} onClick={() => void pdf(r.id!)} className="rounded-md border border-divider px-2 py-0.5 text-[11px] font-semibold">PDF</button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {!loading && <ListFooter total={shown.length} page={page} pageSize={pageSize} onPage={setPage} onPageSize={setPageSize} />}
      </div>
      {open && (
        <FormDrawer rec={open} onClose={() => setOpen(null)} pdfBusy={busy === open.id} onPdf={() => void pdf(open.id)}
          onChanged={async () => { await openRow(open.id); void load() }} />
      )}
    </div>
  )
}
