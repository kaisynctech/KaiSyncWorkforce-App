'use client'

import Link from 'next/link'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { createClient } from '@/lib/supabase/client'
import { useDashboardCompany } from '@/components/DashboardCompanyContext'
import { StatusPill } from '@/components/forms/FormBits'
import { FormDrawer } from '@/components/forms/FormDrawer'
import {
  addDays, DateRangeButton, inTime, ListFooter, optionsOf, PickFilter, StatusPills, TextFilter, TimeFilter, todayStr, dayOf,
} from '@/components/forms/ListParts'
import { MONEY_TD, MONEY_TH } from '@/components/ui/StatusFilterTabs'
import { DEFAULT_PAGE_SIZE } from '@/lib/list-pagination'
import { loadFormRecord, saveFormPdf, type OfficeTemplate } from '@/lib/forms-office'
import { allItems, ANSWER_LABEL, dayLabel, formError, STATUS_TEXT, timeOf, type Answer, type FormRecord, type FormStatus, type Prefill } from '@/lib/digital-forms'
import { cn } from '@/lib/utils'

type View = 'ppe' | 'talks' | 'all'
type Emp = {
  id: string; name: string | null; surname: string | null; employee_number: string | null; employee_code: string | null
  branch_id: string | null; branch: string | null; manager_id: string | null; is_active: boolean | null
}
type SubLite = {
  id: string; template_id: string; submitted_by: string; form_date: string | null; status: FormStatus; failed_items: string[]
  submitted_at: string; verified_at: string | null; verifier: string | null; comment: string | null; cleared: string | null
  employee: Prefill | null; answers: Record<string, Answer> | null
  topic: string | null; site: string | null; presenter: string | null; signoff_name: string | null; signed_off_at: string | null
}
type Talk = SubLite & { attendees: { key: string; name: string; employee_id?: string; signature?: string; signed_at?: string; manual?: boolean; id_number?: string; phone?: string }[] }
type PpeRow = {
  key: string; employeeId: string; day: string; name: string; number: string; site: string; supervisor: string
  clockedIn: string | null; sub: SubLite | null; status: FormStatus | 'not_done'
}

const LITE = 'id, template_id, submitted_by, form_date, status, failed_items, submitted_at, verified_at, signed_off_at, '
  + 'verifier:verification->>name, comment:verification->>comment, cleared:verification->answers->>cleared, '
  + 'employee:data->employee, answers:data->answers, topic:data->>topic, site:data->>site, presenter:data->>presenter, signoff_name:signoff->>name'

const PPE_STATUS = [
  { id: 'not_done', label: 'Not done' }, { id: 'to_verify', label: 'To verify' },
  { id: 'cleared', label: 'Cleared' }, { id: 'not_cleared', label: 'Not cleared' },
]
const EMPTY = {
  emp: '', site: [] as string[], inFrom: '', inTo: '', chkFrom: '', chkTo: '', failed: [] as string[], sup: [] as string[],
  verFrom: '', verTo: '', status: [] as string[],
  topic: '', tSite: [] as string[], presenter: [] as string[], signed: [] as string[], signoff: [] as string[], tStatus: [] as string[],
  form: [] as string[], by: '', aStatus: [] as string[],
}

export default function HrFormsPage() {
  const { company } = useDashboardCompany()
  const companyId = company?.id ?? null
  const [view, setView] = useState<View>('ppe')
  const [from, setFrom] = useState(todayStr())
  const [to, setTo] = useState(todayStr())
  const [search, setSearch] = useState('')
  const [pill, setPill] = useState('all')
  const [f, setF] = useState(EMPTY)
  const [page, setPage] = useState(1)
  const [pageSize, setPageSize] = useState<number>(DEFAULT_PAGE_SIZE)
  const [templates, setTemplates] = useState<OfficeTemplate[]>([])
  const [emps, setEmps] = useState<Emp[]>([])
  const [branches, setBranches] = useState<Record<string, string>>({})
  const [subs, setSubs] = useState<SubLite[]>([])
  const [talks, setTalks] = useState<Talk[]>([])
  const [ins, setIns] = useState<Record<string, string>>({})
  const [reminded, setReminded] = useState<Record<string, string>>({})
  const [loading, setLoading] = useState(true)
  const [err, setErr] = useState<string | null>(null)
  const [open, setOpen] = useState<FormRecord | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const patch = (p: Partial<typeof EMPTY>) => { setF(prev => ({ ...prev, ...p })); setPage(1) }

  const load = useCallback(async () => {
    if (!companyId) return
    setLoading(true)
    setErr(null)
    const sb = createClient()
    const fromIso = `${from}T00:00:00+02:00`
    const toIso = `${addDays(to, 1)}T00:00:00+02:00`
    const all = async <T,>(q: (a: number, b: number) => PromiseLike<{ data: unknown; error: { message: string } | null }>) => {
      const out: T[] = []
      for (let a = 0; ; a += 1000) {
        const { data, error } = await q(a, a + 999)
        if (error) throw error
        const rows = (data as T[]) ?? []
        out.push(...rows)
        if (rows.length < 1000) return out
      }
    }
    try {
      const [tRes, eRes, bRes] = await Promise.all([
        sb.from('workflow_form_templates').select('id, name, kind, config, created_at').eq('company_id', companyId),
        all<Emp>((a, b) => sb.from('employees').select('id, name, surname, employee_number, employee_code, branch_id, branch, manager_id, is_active').eq('company_id', companyId).order('id').range(a, b)),
        sb.from('branches').select('id, name').eq('company_id', companyId),
      ])
      if (tRes.error) throw tRes.error
      const tpl = (tRes.data as OfficeTemplate[]) ?? []
      setTemplates(tpl)
      setEmps(eRes)
      setBranches(Object.fromEntries(((bRes.data as { id: string; name: string }[]) ?? []).map(b => [b.id, b.name])))
      const daily = tpl.find(t => t.kind === 'daily_check')
      const regIds = tpl.filter(t => t.kind === 'register').map(t => t.id)
      if (!daily) setView(v => (v === 'ppe' ? (regIds.length ? 'talks' : 'all') : v))
      const [sRes, talkRes, punches, rRes] = await Promise.all([
        all<SubLite>((a, b) => sb.from('workflow_form_submissions').select(LITE).eq('company_id', companyId)
          .or(`and(form_date.gte.${from},form_date.lte.${to}),and(form_date.is.null,submitted_at.gte.${fromIso},submitted_at.lt.${toIso})`)
          .order('submitted_at', { ascending: false }).order('id').range(a, b)),
        regIds.length ? sb.from('workflow_form_submissions').select(`${LITE}, attendees:data->attendees`).in('template_id', regIds)
          .gte('form_date', from).lte('form_date', to).order('submitted_at', { ascending: false }) : Promise.resolve({ data: [], error: null }),
        daily ? all<{ employee_id: string; date_time: string }>((a, b) => sb.from('time_punches').select('employee_id, date_time')
          .eq('company_id', companyId).eq('type', 'in').gte('date_time', fromIso).lt('date_time', toIso).order('date_time').order('id').range(a, b)) : Promise.resolve([]),
        daily ? sb.from('workflow_form_reminders').select('employee_id, day, sent_at').eq('template_id', daily.id).gte('day', from).lte('day', to) : Promise.resolve({ data: [], error: null }),
      ])
      setSubs(sRes)
      setTalks(((talkRes.data as Talk[]) ?? []).map(t => ({ ...t, attendees: t.attendees ?? [] })))
      const first: Record<string, string> = {}
      for (const p of punches) { const k = `${p.employee_id}|${dayOf(p.date_time)}`; if (!first[k]) first[k] = p.date_time }
      setIns(first)
      setReminded(Object.fromEntries(((rRes.data as { employee_id: string; day: string; sent_at: string }[]) ?? []).map(r => [`${r.employee_id}|${r.day}`, r.sent_at])))
    } catch (e) {
      setErr(formError(e as { message?: string }))
    }
    setLoading(false)
  }, [companyId, from, to])

  // eslint-disable-next-line react-hooks/set-state-in-effect -- load on ready (same as other office lists)
  useEffect(() => { void load() }, [load])

  const daily = templates.find(t => t.kind === 'daily_check') ?? null
  const hasTalks = templates.some(t => t.kind === 'register')
  const empById = useMemo(() => Object.fromEntries(emps.map(e => [e.id, e])), [emps])
  const fullName = useCallback((e: Emp | null | undefined) => (e ? `${e.name ?? ''} ${e.surname ?? ''}`.trim() : ''), [])

  const ppeRows = useMemo<PpeRow[]>(() => {
    if (!daily) return []
    const map = new Map<string, PpeRow>()
    const make = (employeeId: string, day: string): PpeRow => {
      const e = empById[employeeId] ?? null
      return {
        key: `${employeeId}|${day}`, employeeId, day, name: fullName(e) || 'Unknown',
        number: e?.employee_number || e?.employee_code || '', site: (e?.branch_id && branches[e.branch_id]) || e?.branch || '',
        supervisor: fullName(e?.manager_id ? empById[e.manager_id] : null),
        clockedIn: ins[`${employeeId}|${day}`] ?? null, sub: null, status: 'not_done',
      }
    }
    // Days before the check was set up are not "not done".
    const since = daily.created_at ? dayOf(daily.created_at) : ''
    for (const k of Object.keys(ins)) {
      const [id, day] = k.split('|')
      if (empById[id]?.is_active === false || day < since) continue
      map.set(k, make(id, day))
    }
    for (const s of subs) {
      if (s.template_id !== daily.id || !s.form_date) continue
      const k = `${s.submitted_by}|${s.form_date}`
      const row = map.get(k) ?? make(s.submitted_by, s.form_date)
      row.sub = s
      row.status = s.status
      if (s.employee) {
        row.name = s.employee.name || row.name
        row.site = s.employee.site || row.site
        row.number = s.employee.number || row.number
        row.supervisor = s.employee.supervisor || row.supervisor
      }
      map.set(k, row)
    }
    return [...map.values()].sort((a, b) => b.day.localeCompare(a.day) || a.name.localeCompare(b.name))
  }, [daily, subs, ins, empById, branches, fullName])

  const q = search.trim().toLowerCase()
  const has = (s: string) => !q || s.toLowerCase().includes(q)
  const failedOf = (r: PpeRow) => r.sub?.failed_items ?? []

  // PPE: search + column filters first, then the pills count what is left.
  const ppeFiltered = ppeRows.filter(r =>
    has(`${r.name} ${r.number} ${r.site} ${r.supervisor}`)
    && (!f.emp || `${r.name} ${r.number}`.toLowerCase().includes(f.emp.toLowerCase()))
    && (f.site.length === 0 || f.site.includes(r.site))
    && inTime(r.clockedIn, f.inFrom, f.inTo)
    && inTime(r.sub?.submitted_at, f.chkFrom, f.chkTo)
    && (f.failed.length === 0 || (f.failed.includes('__any') && failedOf(r).length > 0) || (f.failed.includes('__none') && r.sub && failedOf(r).length === 0) || failedOf(r).some(x => f.failed.includes(x)))
    && (f.sup.length === 0 || f.sup.includes(r.sub?.verifier || r.supervisor))
    && inTime(r.sub?.verified_at, f.verFrom, f.verTo)
    && (f.status.length === 0 || f.status.includes(r.status)))
  const ppeCounts = {
    all: ppeFiltered.length,
    not_done: ppeFiltered.filter(r => r.status === 'not_done').length,
    failed: ppeFiltered.filter(r => failedOf(r).length > 0).length,
    to_verify: ppeFiltered.filter(r => r.status === 'to_verify').length,
    cleared: ppeFiltered.filter(r => r.status === 'cleared').length,
  }
  const ppeShown = ppeFiltered.filter(r => pill === 'all' || (pill === 'failed' ? failedOf(r).length > 0 : r.status === pill))

  const talkFiltered = talks.filter(t => {
    const signed = t.attendees.filter(a => a.signature).length
    const signedOpt = signed === t.attendees.length ? 'all' : 'some'
    return has(`${t.topic} ${t.site} ${t.presenter}`)
      && (!f.topic || (t.topic ?? '').toLowerCase().includes(f.topic.toLowerCase()))
      && (f.tSite.length === 0 || f.tSite.includes(t.site ?? ''))
      && (f.presenter.length === 0 || f.presenter.includes(t.presenter ?? ''))
      && (f.signed.length === 0 || f.signed.includes(signedOpt))
      && (f.signoff.length === 0 || f.signoff.includes(t.signoff_name ?? ''))
      && (f.tStatus.length === 0 || f.tStatus.includes(t.status))
  })
  const talkCounts = { all: talkFiltered.length, to_sign: talkFiltered.filter(t => t.status !== 'signed').length, signed: talkFiltered.filter(t => t.status === 'signed').length }
  const talkShown = talkFiltered.filter(t => pill === 'all' || (pill === 'signed' ? t.status === 'signed' : t.status !== 'signed'))

  const tplName = (id: string) => templates.find(t => t.id === id)?.name ?? 'Form'
  const byName = (s: SubLite) => s.employee?.name ?? s.presenter ?? fullName(empById[s.submitted_by])
  const allFiltered = subs.filter(s =>
    has(`${tplName(s.template_id)} ${byName(s)} ${s.topic ?? ''}`)
    && (f.form.length === 0 || f.form.includes(tplName(s.template_id)))
    && (!f.by || byName(s).toLowerCase().includes(f.by.toLowerCase()))
    && (f.aStatus.length === 0 || f.aStatus.includes(s.status)))

  const total = view === 'ppe' ? ppeShown.length : view === 'talks' ? talkShown.length : allFiltered.length
  const start = (Math.min(page, Math.max(1, Math.ceil(total / pageSize))) - 1) * pageSize
  const slice = <T,>(rows: T[]) => rows.slice(start, start + pageSize)
  const hasFilters = JSON.stringify(f) !== JSON.stringify(EMPTY) || !!search || pill !== 'all'
  const multiDay = from !== to

  async function openSub(id: string) {
    try { setOpen(await loadFormRecord(createClient(), id, templates)) } catch (e) { setErr(formError(e as { message?: string })) }
  }
  async function pdf(id: string) {
    if (!companyId) return
    setBusy(`pdf:${id}`)
    try { await saveFormPdf(createClient(), companyId, company?.name ?? '', await loadFormRecord(createClient(), id, templates)) } catch (e) { setErr(formError(e as { message?: string })) }
    setBusy(null)
  }
  async function remind(ids: string[]) {
    if (!companyId || !ids.length) return
    setBusy('remind')
    const { error } = await createClient().rpc('hr_remind_daily_check' as never, { p_company_id: companyId, p_employee_ids: ids } as never)
    setBusy(null)
    if (error) { setErr(formError(error)); return }
    void load()
  }

  async function exportExcel() {
    const XLSX = await import('xlsx')
    const wb = XLSX.utils.book_new()
    if (view !== 'talks' && daily) {
      const items = allItems(daily.config)
      const rows = ppeShown.map(r => {
        const o: Record<string, string> = {
          Date: r.day, Employee: r.name, 'Employee number': r.number, Site: r.site, Supervisor: r.supervisor,
          'Clocked in': timeOf(r.clockedIn), 'PPE check': r.sub ? timeOf(r.sub.submitted_at) : 'Not done',
        }
        for (const { item } of items) o[item.short ?? item.label] = r.sub?.answers?.[item.key] ? ANSWER_LABEL[r.sub.answers[item.key]] : ''
        o['Failed items'] = failedOf(r).join(', ')
        o['Verified by'] = r.sub?.verifier ?? ''
        o['Verified at'] = r.sub?.verified_at ? `${r.sub.verified_at.slice(0, 10)} ${timeOf(r.sub.verified_at)}` : ''
        o['Cleared to work'] = r.sub?.cleared === 'yes' ? 'Yes' : r.sub?.cleared === 'no' ? 'No' : ''
        o.Comments = r.sub?.comment ?? ''
        o.Status = r.status === 'not_done' ? 'Not done' : STATUS_TEXT[r.status]
        return o
      })
      XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(rows), 'PPE checks')
    }
    if (view !== 'ppe' && hasTalks) {
      const ids = [...new Set(talkShown.flatMap(t => t.attendees.map(a => a.employee_id).filter(Boolean)))] as string[]
      const { data } = ids.length ? await createClient().from('employees').select('id, id_number, phone').in('id', ids) : { data: [] }
      const det = new Map(((data as { id: string; id_number: string | null; phone: string | null }[]) ?? []).map(e => [e.id, e]))
      const rows = talkShown.flatMap(t => (t.attendees.length ? t.attendees : [null]).map((a, i) => {
        const e = a?.employee_id ? det.get(a.employee_id) : null
        return {
          Date: t.form_date ?? '', Topic: t.topic ?? '', Site: t.site ?? '', 'Presented by': t.presenter ?? '', No: a ? i + 1 : '',
          Employee: a?.name ?? '', 'ID/Passport number': (a?.manual ? a.id_number : e?.id_number) ?? '', 'Contact number': (a?.manual ? a.phone : e?.phone) ?? '',
          Signed: a?.signature ? `Yes ${timeOf(a.signed_at)}` : 'No', 'Signed off by': t.signoff_name ?? '', 'Signed off': t.signed_off_at?.slice(0, 10) ?? '',
        }
      }))
      XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(rows), 'Toolbox talks')
    }
    if (view === 'all') {
      XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(allFiltered.map(s => ({
        Date: s.form_date ?? s.submitted_at.slice(0, 10), Time: timeOf(s.submitted_at), Form: tplName(s.template_id), By: byName(s),
        Detail: s.topic ?? (s.failed_items?.length ? `No: ${s.failed_items.join(', ')}` : ''), Status: STATUS_TEXT[s.status],
      }))), 'All forms')
    }
    XLSX.writeFile(wb, `Forms ${from}${multiDay ? ` to ${to}` : ''}.xlsx`, { compression: true })
  }

  const notDoneToday = ppeFiltered.filter(r => r.status === 'not_done' && r.day === todayStr())
  const TH = `${MONEY_TH} text-left`
  const ppeSites = optionsOf(ppeRows.map(r => r.site))
  const ppeSups = optionsOf(ppeRows.map(r => r.sub?.verifier || r.supervisor))
  const failedOpts = [{ id: '__any', label: 'Has failed items' }, { id: '__none', label: 'No failed items' },
    ...(daily ? allItems(daily.config).map(({ item }) => ({ id: item.short ?? item.label, label: item.short ?? item.label })) : [])]

  return (
    <div className="flex h-full flex-col">
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b border-divider bg-surface px-4 py-2.5">
        <div>
          <h1 className="text-[18px] font-semibold leading-tight text-text-primary">Forms</h1>
          <p className="mt-0.5 text-[11px] text-text-secondary">Daily PPE checks and toolbox talks</p>
        </div>
        <div className="flex items-center gap-2">
          <button type="button" onClick={() => void exportExcel()} disabled={loading || total === 0} className="btn-outlined h-8 px-3 text-[12px] disabled:opacity-40">Export</button>
          {daily && <Link href="/dashboard/employee/forms/ppe" className="btn-outlined inline-flex h-8 items-center px-3 text-[12px]">My PPE check</Link>}
          {hasTalks && <Link href="/dashboard/employee/forms/talk" className="btn-primary inline-flex h-8 items-center px-3 text-[12px]">+ Toolbox talk</Link>}
        </div>
      </div>

      <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-divider bg-surface px-4 py-2">
        {templates.length > 0 && <select value={view} onChange={e => { setView(e.target.value as View); setPill('all'); setPage(1) }}
          className="form-input h-8 w-auto pr-8 text-[12px] font-semibold">
          {daily && <option value="ppe">{daily.name}</option>}
          {hasTalks && <option value="talks">Toolbox talks</option>}
          <option value="all">All forms</option>
        </select>}
        <DateRangeButton from={from} to={to} onChange={(a, b) => { setFrom(a); setTo(b); setPage(1) }} />
        <input value={search} onChange={e => { setSearch(e.target.value); setPage(1) }}
          placeholder={view === 'talks' ? 'Search topic, site or presenter…' : 'Search employee, number or site…'}
          className="form-input h-8 min-w-[160px] flex-1 text-[12px]" />
        <button type="button" disabled={!hasFilters} onClick={() => { setF(EMPTY); setSearch(''); setPill('all'); setPage(1) }}
          className="inline-flex h-8 items-center gap-1 rounded-md border border-divider px-2.5 text-[11px] font-medium text-text-secondary hover:bg-surface-elevated disabled:opacity-40">
          <span className="material-icons text-[14px]">filter_alt_off</span>Reset filters
        </button>
        {view === 'ppe' && daily && (
          <StatusPills value={pill} onChange={v => { setPill(v); setPage(1) }} pills={[
            { id: 'all', label: 'All', count: ppeCounts.all, tone: 'slate' },
            { id: 'not_done', label: 'Not done', count: ppeCounts.not_done, tone: 'gray' },
            { id: 'failed', label: 'Failed items', count: ppeCounts.failed, tone: 'red' },
            { id: 'to_verify', label: 'To verify', count: ppeCounts.to_verify, tone: 'amber' },
            { id: 'cleared', label: 'Cleared', count: ppeCounts.cleared, tone: 'green' },
          ]} />
        )}
        {view === 'talks' && (
          <StatusPills value={pill} onChange={v => { setPill(v); setPage(1) }} pills={[
            { id: 'all', label: 'All', count: talkCounts.all, tone: 'slate' },
            { id: 'to_sign', label: 'To sign off', count: talkCounts.to_sign, tone: 'amber' },
            { id: 'signed', label: 'Signed off', count: talkCounts.signed, tone: 'green' },
          ]} />
        )}
        {view === 'ppe' && pill === 'not_done' && notDoneToday.length > 0 && (
          <button type="button" disabled={busy === 'remind'} onClick={() => void remind(notDoneToday.map(r => r.employeeId))}
            className="h-8 rounded-md border border-amber-300 bg-amber-50 px-2.5 text-[11px] font-semibold text-amber-800">
            Remind all not done today ({notDoneToday.length})
          </button>
        )}
      </div>

      <div className="flex-1 overflow-auto">
        {err && <p className="mx-4 my-2 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-[12px] text-red-700">{err}</p>}
        {loading ? <p className="py-16 text-center text-[12px] text-text-secondary">Loading…</p> : (
          <>
            {view === 'ppe' && (!daily ? (
              <p className="py-16 text-center text-[12px] text-text-secondary">No daily PPE check is set up for this company.</p>
            ) : (
              <table className="w-full">
                <thead className="sticky top-0 z-10">
                  <tr className="border-b border-divider bg-surface-elevated">
                    <th className={TH}><TextFilter label="Employee" value={f.emp} onChange={v => patch({ emp: v })} placeholder="Name or number…" /></th>
                    <th className={cn(TH, 'hidden md:table-cell')}><PickFilter label="Site" options={ppeSites} selected={f.site} onChange={v => patch({ site: v })} /></th>
                    {multiDay && <th className={cn(TH, 'hidden sm:table-cell')}>Date</th>}
                    <th className={cn(TH, 'hidden sm:table-cell')}><TimeFilter label="Clocked in" from={f.inFrom} to={f.inTo} onChange={(a, b) => patch({ inFrom: a, inTo: b })} /></th>
                    <th className={TH}><TimeFilter label="PPE check" from={f.chkFrom} to={f.chkTo} onChange={(a, b) => patch({ chkFrom: a, chkTo: b })} /></th>
                    <th className={cn(TH, 'hidden sm:table-cell')}><PickFilter label="Failed items" options={failedOpts} selected={f.failed} onChange={v => patch({ failed: v })} /></th>
                    <th className={cn(TH, 'hidden md:table-cell')}><PickFilter label="Supervisor" options={ppeSups} selected={f.sup} onChange={v => patch({ sup: v })} /></th>
                    <th className={cn(TH, 'hidden lg:table-cell')}><TimeFilter label="Verified" from={f.verFrom} to={f.verTo} onChange={(a, b) => patch({ verFrom: a, verTo: b })} /></th>
                    <th className={TH}><PickFilter label="Status" options={PPE_STATUS} selected={f.status} onChange={v => patch({ status: v })} /></th>
                    <th className={cn(MONEY_TH, 'hidden sm:table-cell')} />
                  </tr>
                </thead>
                <tbody className="divide-y divide-divider">
                  {ppeShown.length === 0 && <tr><td colSpan={10} className="py-10 text-center text-[12px] text-text-secondary">Nothing matches.</td></tr>}
                  {slice(ppeShown).map(r => {
                    const fl = failedOf(r)
                    const rem = reminded[r.key]
                    return (
                      <tr key={r.key} onClick={() => r.sub && void openSub(r.sub.id)} className={cn(r.sub && 'cursor-pointer hover:bg-surface-elevated')}>
                        <td className={MONEY_TD}>
                          <div className="font-semibold text-text-primary">{r.name}</div>
                          <div className="text-[10.5px] text-text-secondary">
                            {r.number}
                            <span className="sm:hidden">{r.clockedIn ? ` · in ${timeOf(r.clockedIn)}` : ''}{fl.length ? <span className="text-red-700"> · {fl.join(', ')}</span> : ''}</span>
                          </div>
                        </td>
                        <td className={cn(MONEY_TD, 'hidden md:table-cell')}>{r.site || '—'}</td>
                        {multiDay && <td className={cn(MONEY_TD, 'hidden sm:table-cell')}>{dayLabel(r.day)}</td>}
                        <td className={cn(MONEY_TD, 'hidden sm:table-cell')}>{timeOf(r.clockedIn)}</td>
                        <td className={MONEY_TD}>{r.sub ? timeOf(r.sub.submitted_at) : '—'}</td>
                        <td className={cn(MONEY_TD, 'hidden sm:table-cell', fl.length ? 'font-semibold text-red-700' : 'text-text-secondary')}>{fl.length ? fl.join(', ') : '—'}</td>
                        <td className={cn(MONEY_TD, 'hidden md:table-cell')}>{r.sub?.verifier || r.supervisor || '—'}</td>
                        <td className={cn(MONEY_TD, 'hidden lg:table-cell text-text-secondary')}>{r.sub?.verified_at ? timeOf(r.sub.verified_at) : '—'}</td>
                        <td className={MONEY_TD}>
                          <StatusPill status={r.status === 'not_done' ? null : r.status} />
                          {r.status === 'not_done' && rem && <div className="text-[10px] text-text-secondary">reminded {timeOf(rem)}</div>}
                        </td>
                        <td className={cn(MONEY_TD, 'hidden text-right sm:table-cell')} onClick={e => e.stopPropagation()}>
                          <span className="inline-flex gap-1">
                            {r.status === 'to_verify' && <button type="button" onClick={() => void openSub(r.sub!.id)} className="rounded-md bg-[#1E3A5F] px-2 py-0.5 text-[11px] font-semibold text-white">Verify</button>}
                            {r.sub && <button type="button" disabled={busy === `pdf:${r.sub.id}`} onClick={() => void pdf(r.sub!.id)} className="rounded-md border border-divider px-2 py-0.5 text-[11px] font-semibold text-text-primary">PDF</button>}
                            {r.status === 'not_done' && r.day === todayStr() && (
                              <button type="button" disabled={busy === 'remind'} onClick={() => void remind([r.employeeId])} className="rounded-md border border-amber-300 px-2 py-0.5 text-[11px] font-semibold text-amber-800">Remind</button>
                            )}
                          </span>
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            ))}

            {view === 'talks' && (
              <table className="w-full">
                <thead className="sticky top-0 z-10">
                  <tr className="border-b border-divider bg-surface-elevated">
                    <th className={TH}>Date</th>
                    <th className={TH}><TextFilter label="Topic" value={f.topic} onChange={v => patch({ topic: v })} placeholder="Topic…" /></th>
                    <th className={cn(TH, 'hidden md:table-cell')}><PickFilter label="Site" options={optionsOf(talks.map(t => t.site))} selected={f.tSite} onChange={v => patch({ tSite: v })} /></th>
                    <th className={cn(TH, 'hidden sm:table-cell')}><PickFilter label="Presented by" options={optionsOf(talks.map(t => t.presenter))} selected={f.presenter} onChange={v => patch({ presenter: v })} /></th>
                    <th className={cn(TH, 'hidden sm:table-cell')}><PickFilter label="Signed" options={[{ id: 'all', label: 'Everyone signed' }, { id: 'some', label: 'Some not signed' }]} selected={f.signed} onChange={v => patch({ signed: v })} /></th>
                    <th className={cn(TH, 'hidden md:table-cell')}><PickFilter label="Signed off by" options={optionsOf(talks.map(t => t.signoff_name))} selected={f.signoff} onChange={v => patch({ signoff: v })} /></th>
                    <th className={TH}><PickFilter label="Status" options={[{ id: 'open', label: 'Signing' }, { id: 'to_sign', label: 'To sign off' }, { id: 'signed', label: 'Signed off' }]} selected={f.tStatus} onChange={v => patch({ tStatus: v })} /></th>
                    <th className={cn(MONEY_TH, 'hidden sm:table-cell')} />
                  </tr>
                </thead>
                <tbody className="divide-y divide-divider">
                  {talkShown.length === 0 && <tr><td colSpan={8} className="py-10 text-center text-[12px] text-text-secondary">No toolbox talks match.</td></tr>}
                  {slice(talkShown).map(t => {
                    const signed = t.attendees.filter(a => a.signature).length
                    return (
                      <tr key={t.id} onClick={() => void openSub(t.id)} className="cursor-pointer hover:bg-surface-elevated">
                        <td className={MONEY_TD}>{dayLabel(t.form_date)}</td>
                        <td className={MONEY_TD}><div className="font-semibold text-text-primary">{t.topic}</div><div className="text-[10.5px] text-text-secondary sm:hidden">{t.presenter} · {signed} of {t.attendees.length} signed</div></td>
                        <td className={cn(MONEY_TD, 'hidden md:table-cell')}>{t.site}</td>
                        <td className={cn(MONEY_TD, 'hidden sm:table-cell')}>{t.presenter}</td>
                        <td className={cn(MONEY_TD, 'hidden sm:table-cell')}>{signed} of {t.attendees.length}</td>
                        <td className={cn(MONEY_TD, 'hidden md:table-cell')}>{t.signoff_name || '—'}</td>
                        <td className={MONEY_TD}><StatusPill status={t.status} /></td>
                        <td className={cn(MONEY_TD, 'hidden text-right sm:table-cell')} onClick={e => e.stopPropagation()}>
                          <span className="inline-flex gap-1">
                            {t.status !== 'signed' && <button type="button" onClick={() => void openSub(t.id)} className="rounded-md bg-[#1E3A5F] px-2 py-0.5 text-[11px] font-semibold text-white">Sign off</button>}
                            <button type="button" disabled={busy === `pdf:${t.id}`} onClick={() => void pdf(t.id)} className="rounded-md border border-divider px-2 py-0.5 text-[11px] font-semibold text-text-primary">PDF</button>
                          </span>
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            )}

            {view === 'all' && (
              <table className="w-full">
                <thead className="sticky top-0 z-10">
                  <tr className="border-b border-divider bg-surface-elevated">
                    <th className={TH}>Date</th>
                    <th className={TH}><PickFilter label="Form" options={optionsOf(subs.map(s => tplName(s.template_id)))} selected={f.form} onChange={v => patch({ form: v })} /></th>
                    <th className={TH}><TextFilter label="By" value={f.by} onChange={v => patch({ by: v })} placeholder="Name…" /></th>
                    <th className={cn(TH, 'hidden sm:table-cell')}>Detail</th>
                    <th className={TH}><PickFilter label="Status" options={optionsOf(subs.map(s => s.status)).map(o => ({ id: o.id, label: STATUS_TEXT[o.id as FormStatus] ?? o.id }))} selected={f.aStatus} onChange={v => patch({ aStatus: v })} /></th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-divider">
                  {allFiltered.length === 0 && <tr><td colSpan={5} className="py-10 text-center text-[12px] text-text-secondary">No forms match.</td></tr>}
                  {slice(allFiltered).map(s => (
                    <tr key={s.id} onClick={() => void openSub(s.id)} className="cursor-pointer hover:bg-surface-elevated">
                      <td className={MONEY_TD}>{dayLabel(s.form_date ?? s.submitted_at)} <span className="text-text-secondary">{timeOf(s.submitted_at)}</span></td>
                      <td className={cn(MONEY_TD, 'font-semibold text-text-primary')}>{tplName(s.template_id)}</td>
                      <td className={MONEY_TD}>{byName(s)}</td>
                      <td className={cn(MONEY_TD, 'hidden sm:table-cell', s.failed_items?.length && 'text-red-700')}>{s.topic ?? (s.failed_items?.length ? `No: ${s.failed_items.join(', ')}` : '')}</td>
                      <td className={MONEY_TD}><StatusPill status={s.status} /></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </>
        )}
      </div>
      {!loading && <ListFooter total={total} page={page} pageSize={pageSize} onPage={setPage} onPageSize={setPageSize} />}

      {open && (
        <FormDrawer rec={open} onClose={() => setOpen(null)} pdfBusy={busy === `pdf:${open.id}`} onPdf={() => void pdf(open.id)}
          onChanged={async () => { await openSub(open.id); void load() }} />
      )}
    </div>
  )
}
