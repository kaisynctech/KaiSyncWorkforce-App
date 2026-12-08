'use client'

import Link from 'next/link'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { createClient } from '@/lib/supabase/client'
import { useDashboardCompany } from '@/components/DashboardCompanyContext'
import { SignaturePad } from '@/components/SignaturePad'
import { Card, ErrorLine, PrimaryButton, StatusPill } from '@/components/forms/FormBits'
import { DailyCheckView, VerifyPanel } from '@/components/forms/DailyCheckView'
import { MONEY_TD, MONEY_TH } from '@/components/ui/StatusFilterTabs'
import { companyLetterhead } from '@/lib/letterhead'
import { buildPpePdf, buildRegisterPdf } from '@/lib/forms-pdf'
import {
  allItems, ANSWER_LABEL, dayLabel, formError, timeOf,
  type Answer, type DailyCheckConfig, type FormRecord, type FormStatus, type Prefill, type RegisterConfig,
} from '@/lib/digital-forms'
import { cn } from '@/lib/utils'

const TZ = 'Africa/Johannesburg'
const dayOf = (iso: string) => new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(new Date(iso))
const todayStr = () => dayOf(new Date().toISOString())
const addDays = (d: string, n: number) => { const x = new Date(`${d}T12:00:00Z`); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10) }

type Tab = 'ppe' | 'talks' | 'all'
type Preset = 'today' | 'yesterday' | 'week' | 'month' | 'custom'
type Template = { id: string; name: string; kind: 'form' | 'daily_check' | 'register'; config: DailyCheckConfig & RegisterConfig }
type Emp = {
  id: string; name: string | null; surname: string | null; employee_number: string | null; employee_code: string | null
  branch_id: string | null; branch: string | null; manager_id: string | null; position: string | null
  id_number: string | null; phone: string | null; is_active: boolean | null
}
type SubLite = {
  id: string; template_id: string; submitted_by: string; form_date: string | null; status: FormStatus; failed_items: string[]
  submitted_at: string; verified_at: string | null; verifier: string | null; comment: string | null; cleared: string | null
  employee: Prefill | null; answers: Record<string, Answer> | null
  topic: string | null; site: string | null; presenter: string | null; signoff_name: string | null; signed_off_at: string | null
}
type Talk = SubLite & { attendees: { key: string; name: string; employee_id?: string; signature?: string; signed_at?: string; manual?: boolean; id_number?: string; phone?: string }[] }
type PpeRow = {
  key: string; emp: Emp | null; employeeId: string; day: string; name: string; number: string; site: string
  clockedIn: string | null; sub: SubLite | null; status: FormStatus | 'not_done'; supervisor: string
}
type Filter = 'all' | 'not_done' | 'failed' | 'to_verify' | 'cleared' | 'not_cleared'

const LITE = 'id, template_id, submitted_by, form_date, status, failed_items, submitted_at, verified_at, signed_off_at, '
  + 'verifier:verification->>name, comment:verification->>comment, cleared:verification->answers->>cleared, '
  + 'employee:data->employee, answers:data->answers, topic:data->>topic, site:data->>site, presenter:data->>presenter, signoff_name:signoff->>name'

export default function HrFormsPage() {
  const { company } = useDashboardCompany()
  const companyId = company?.id ?? null
  const [tab, setTab] = useState<Tab>('ppe')
  const [preset, setPreset] = useState<Preset>('today')
  const [from, setFrom] = useState(todayStr())
  const [to, setTo] = useState(todayStr())
  const [filter, setFilter] = useState<Filter>('all')
  const [search, setSearch] = useState('')
  const [templates, setTemplates] = useState<Template[]>([])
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

  function choose(p: Preset) {
    setPreset(p)
    const t = todayStr()
    if (p === 'today') { setFrom(t); setTo(t) }
    if (p === 'yesterday') { setFrom(addDays(t, -1)); setTo(addDays(t, -1)) }
    if (p === 'week') { const dow = (new Date(`${t}T12:00:00Z`).getUTCDay() + 6) % 7; setFrom(addDays(t, -dow)); setTo(t) }
    if (p === 'month') { setFrom(`${t.slice(0, 8)}01`); setTo(t) }
  }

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
        sb.from('workflow_form_templates').select('id, name, kind, config').eq('company_id', companyId),
        sb.from('employees').select('id, name, surname, employee_number, employee_code, branch_id, branch, manager_id, position, id_number, phone, is_active').eq('company_id', companyId),
        sb.from('branches').select('id, name').eq('company_id', companyId),
      ])
      if (tRes.error) throw tRes.error
      const tpl = (tRes.data as Template[]) ?? []
      setTemplates(tpl)
      setEmps((eRes.data as Emp[]) ?? [])
      setBranches(Object.fromEntries(((bRes.data as { id: string; name: string }[]) ?? []).map(b => [b.id, b.name])))
      const daily = tpl.find(t => t.kind === 'daily_check')
      const regIds = tpl.filter(t => t.kind === 'register').map(t => t.id)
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

  // eslint-disable-next-line react-hooks/set-state-in-effect -- load on ready (same as other portal screens)
  useEffect(() => { void load() }, [load])

  const daily = templates.find(t => t.kind === 'daily_check') ?? null
  const empById = useMemo(() => Object.fromEntries(emps.map(e => [e.id, e])), [emps])
  const fullName = (e: Emp | null | undefined) => (e ? `${e.name ?? ''} ${e.surname ?? ''}`.trim() : '')

  const ppeRows = useMemo<PpeRow[]>(() => {
    if (!daily) return []
    const map = new Map<string, PpeRow>()
    const make = (employeeId: string, day: string): PpeRow => {
      const e = empById[employeeId] ?? null
      return {
        key: `${employeeId}|${day}`, emp: e, employeeId, day, name: fullName(e) || 'Unknown',
        number: e?.employee_number || e?.employee_code || '', site: (e?.branch_id && branches[e.branch_id]) || e?.branch || '',
        clockedIn: ins[`${employeeId}|${day}`] ?? null, sub: null, status: 'not_done',
        supervisor: fullName(e?.manager_id ? empById[e.manager_id] : null),
      }
    }
    for (const k of Object.keys(ins)) {
      const [id, day] = k.split('|')
      if (empById[id]?.is_active === false) continue
      map.set(k, make(id, day))
    }
    for (const s of subs) {
      if (s.template_id !== daily.id || !s.form_date) continue
      const k = `${s.submitted_by}|${s.form_date}`
      const row = map.get(k) ?? make(s.submitted_by, s.form_date)
      row.sub = s
      row.status = s.status
      if (s.employee) { row.name = s.employee.name || row.name; row.site = s.employee.site || row.site; row.number = s.employee.number || row.number }
      map.set(k, row)
    }
    return [...map.values()].sort((a, b) => b.day.localeCompare(a.day) || (a.status === 'not_done' ? -1 : 0) - (b.status === 'not_done' ? -1 : 0) || a.name.localeCompare(b.name))
  }, [daily, subs, ins, empById, branches]) // eslint-disable-line react-hooks/exhaustive-deps

  const counts = useMemo(() => ({
    all: ppeRows.length,
    not_done: ppeRows.filter(r => r.status === 'not_done').length,
    failed: ppeRows.filter(r => (r.sub?.failed_items.length ?? 0) > 0).length,
    to_verify: ppeRows.filter(r => r.status === 'to_verify').length,
    cleared: ppeRows.filter(r => r.status === 'cleared').length,
    not_cleared: ppeRows.filter(r => r.status === 'not_cleared').length,
  }), [ppeRows])

  const shownPpe = ppeRows.filter(r =>
    (filter === 'all' || (filter === 'failed' ? (r.sub?.failed_items.length ?? 0) > 0 : r.status === filter))
    && (!search || `${r.name} ${r.number} ${r.site}`.toLowerCase().includes(search.toLowerCase())))
  const shownTalks = talks.filter(t => !search || `${t.topic} ${t.site} ${t.presenter}`.toLowerCase().includes(search.toLowerCase()))
  const tplName = (id: string) => templates.find(t => t.id === id)?.name ?? 'Form'
  const shownAll = subs.filter(s => !search || `${tplName(s.template_id)} ${s.employee?.name ?? ''} ${s.topic ?? ''} ${fullName(empById[s.submitted_by])}`.toLowerCase().includes(search.toLowerCase()))
  const multiDay = from !== to

  async function openSub(id: string) {
    const { data, error } = await createClient().from('workflow_form_submissions').select('*').eq('id', id).single()
    if (error || !data) { setErr(formError(error)); return null }
    const t = templates.find(x => x.id === (data as { template_id: string }).template_id)
    const rec = { ...(data as object), kind: t?.kind ?? 'form', name: t?.name ?? 'Form', config: t?.config ?? {} } as FormRecord
    setOpen(rec)
    return rec
  }

  async function pdf(id: string) {
    if (!companyId) return
    setBusy(`pdf:${id}`)
    try {
      const { data } = await createClient().from('workflow_form_submissions').select('*').eq('id', id).single()
      const t = templates.find(x => x.id === (data as { template_id: string }).template_id)
      const rec = { ...(data as object), kind: t?.kind, name: t?.name, config: t?.config ?? {} } as FormRecord
      const lh = await companyLetterhead(createClient(), companyId, company?.name ?? '')
      if (rec.kind === 'register') {
        const doc = buildRegisterPdf(lh, rec, eid => { const e = empById[eid]; return e ? { id_number: e.id_number, phone: e.phone, number: e.employee_number } : null })
        doc.save(`Toolbox talk - ${rec.data.topic ?? ''} - ${rec.form_date}.pdf`)
      } else {
        const doc = buildPpePdf(lh, rec)
        doc.save(`PPE check - ${rec.data.employee?.name ?? ''} - ${rec.form_date}.pdf`)
      }
    } catch (e) { setErr(formError(e as { message?: string })) }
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
    if (tab !== 'talks' && daily) {
      const items = allItems(daily.config)
      const rows = shownPpe.map(r => {
        const o: Record<string, string> = {
          Date: r.day, Employee: r.name, 'Employee number': r.number, Site: r.site, 'Clocked in': timeOf(r.clockedIn),
          'PPE check': r.sub ? timeOf(r.sub.submitted_at) : 'Not done',
        }
        for (const { item } of items) o[item.short ?? item.label] = r.sub?.answers?.[item.key] ? ANSWER_LABEL[r.sub.answers[item.key]] : ''
        o['Failed items'] = r.sub?.failed_items.join(', ') ?? ''
        o['Verified by'] = r.sub?.verifier ?? ''
        o['Verified at'] = r.sub?.verified_at ? `${r.sub.verified_at.slice(0, 10)} ${timeOf(r.sub.verified_at)}` : ''
        o['Cleared to work'] = r.sub?.cleared === 'yes' ? 'Yes' : r.sub?.cleared === 'no' ? 'No' : ''
        o.Comments = r.sub?.comment ?? ''
        o.Status = r.status === 'not_done' ? 'Not done' : r.status
        return o
      })
      XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(rows), 'PPE checks')
    }
    if (tab !== 'ppe') {
      const rows = shownTalks.flatMap(t => (t.attendees.length ? t.attendees : [null]).map((a, i) => {
        const e = a?.employee_id ? empById[a.employee_id] : null
        return {
          Date: t.form_date ?? '', Topic: t.topic ?? '', Site: t.site ?? '', 'Presented by': t.presenter ?? '', No: a ? i + 1 : '',
          Employee: a?.name ?? '', 'ID/Passport number': (a?.manual ? a.id_number : e?.id_number) ?? '', 'Contact number': (a?.manual ? a.phone : e?.phone) ?? '',
          Signed: a?.signature ? `Yes ${timeOf(a.signed_at)}` : 'No', 'Signed off by': t.signoff_name ?? '', 'Signed off': t.signed_off_at?.slice(0, 10) ?? '',
        }
      }))
      XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(rows), 'Toolbox talks')
    }
    XLSX.writeFile(wb, `Forms ${from}${multiDay ? ` to ${to}` : ''}.xlsx`, { compression: true })
  }

  const pill = (on: boolean) => cn('h-7 rounded-full border px-3 text-[11.5px] font-semibold', on ? 'border-[#1E3A5F] bg-[#1E3A5F] text-white' : 'border-slate-300 bg-white text-slate-600')
  const notDoneToday = ppeRows.filter(r => r.status === 'not_done' && r.day === todayStr())

  return (
    <div className="flex h-full flex-col overflow-hidden bg-white">
      <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-slate-200 px-4 py-2.5">
        <h1 className="mr-2 text-[17px] font-semibold text-slate-900">Forms</h1>
        <div className="flex gap-1">
          {([['ppe', daily?.name ?? 'Daily PPE check'], ['talks', 'Toolbox talks'], ['all', 'All forms']] as [Tab, string][]).map(([k, l]) => (
            <button key={k} type="button" onClick={() => setTab(k)} className={cn('h-8 rounded-lg px-3 text-[12.5px] font-semibold', tab === k ? 'bg-slate-900 text-white' : 'text-slate-600 hover:bg-slate-100')}>{l}</button>
          ))}
        </div>
        <span className="flex-1" />
        {daily && <Link href="/dashboard/employee/forms/ppe" className="flex h-8 items-center rounded-lg border border-slate-300 px-3 text-[12.5px] font-medium text-slate-700">My PPE check</Link>}
        {templates.some(t => t.kind === 'register') && <Link href="/dashboard/employee/forms/talk" className="flex h-8 items-center rounded-lg bg-[#1E3A5F] px-3 text-[12.5px] font-semibold text-white">Run a toolbox talk</Link>}
        <button type="button" onClick={() => void exportExcel()} disabled={loading} className="flex h-8 items-center gap-1 rounded-lg border border-slate-300 px-3 text-[12.5px] font-medium text-slate-700">
          <span className="material-icons-outlined text-[16px]">download</span>Excel
        </button>
      </div>

      <div className="flex shrink-0 flex-wrap items-center gap-1.5 border-b border-slate-100 px-4 py-2">
        {([['today', 'Today'], ['yesterday', 'Yesterday'], ['week', 'This week'], ['month', 'This month']] as [Preset, string][]).map(([k, l]) => (
          <button key={k} type="button" onClick={() => choose(k)} className={pill(preset === k)}>{l}</button>
        ))}
        <input type="date" value={from} onChange={e => { setPreset('custom'); setFrom(e.target.value) }} className="h-7 rounded-md border border-slate-300 px-1.5 text-[11.5px]" />
        <span className="text-[11px] text-slate-400">to</span>
        <input type="date" value={to} onChange={e => { setPreset('custom'); setTo(e.target.value) }} className="h-7 rounded-md border border-slate-300 px-1.5 text-[11.5px]" />
        <input value={search} onChange={e => setSearch(e.target.value)} placeholder="Search…" className="ml-auto h-7 w-40 rounded-md border border-slate-300 px-2 text-[12px]" />
      </div>

      {tab === 'ppe' && daily && (
        <div className="flex shrink-0 flex-wrap items-center gap-1.5 px-4 py-2">
          {([['all', 'All'], ['not_done', 'Not done'], ['failed', 'Failed items'], ['to_verify', 'To verify'], ['cleared', 'Cleared'], ['not_cleared', 'Not cleared']] as [Filter, string][])
            .filter(([k]) => k !== 'not_cleared' || counts.not_cleared > 0)
            .map(([k, l]) => (
              <button key={k} type="button" onClick={() => setFilter(k)}
                className={cn(pill(filter === k), k === 'failed' && counts.failed > 0 && filter !== k && 'border-red-300 text-red-700')}>
                {l} ({counts[k]})
              </button>
            ))}
          {notDoneToday.length > 1 && (
            <button type="button" disabled={busy === 'remind'} onClick={() => void remind(notDoneToday.map(r => r.employeeId))}
              className="ml-auto h-7 rounded-md border border-amber-400 bg-amber-50 px-2.5 text-[11.5px] font-semibold text-amber-800">
              Remind all not done ({notDoneToday.length})
            </button>
          )}
        </div>
      )}

      <div className="flex-1 overflow-auto px-4 pb-6">
        {err && <div className="my-2"><ErrorLine text={err} /></div>}
        {loading ? <p className="py-10 text-center text-[13px] text-slate-500">Loading…</p> : (
          <>
            {tab === 'ppe' && (!daily ? (
              <p className="py-10 text-center text-[13px] text-slate-500">No daily PPE check is set up for this company yet.</p>
            ) : (
              <table className="w-full min-w-[760px] border-collapse">
                <thead className="sticky top-0 z-10 bg-slate-50">
                  <tr className="border-b border-slate-200 text-left">
                    <th className={MONEY_TH}>Employee</th><th className={MONEY_TH}>Site</th>{multiDay && <th className={MONEY_TH}>Date</th>}
                    <th className={MONEY_TH}>Clocked in</th><th className={MONEY_TH}>PPE check</th><th className={MONEY_TH}>Failed items</th>
                    <th className={MONEY_TH}>Supervisor</th><th className={MONEY_TH}>Status</th><th className={`${MONEY_TH} text-right`} />
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {shownPpe.length === 0 && <tr><td colSpan={9} className="py-8 text-center text-[12.5px] text-slate-500">Nothing here for these dates.</td></tr>}
                  {shownPpe.map(r => {
                    const f = r.sub?.failed_items ?? []
                    const rem = reminded[r.key]
                    return (
                      <tr key={r.key} onClick={() => r.sub && void openSub(r.sub.id)} className={cn(r.sub && 'cursor-pointer hover:bg-slate-50', f.length > 0 && 'bg-red-50/60')}>
                        <td className={MONEY_TD}><div className="font-semibold text-slate-900">{r.name}</div><div className="text-[10.5px] text-slate-500">{r.number}</div></td>
                        <td className={MONEY_TD}>{r.site || '—'}</td>
                        {multiDay && <td className={MONEY_TD}>{dayLabel(r.day)}</td>}
                        <td className={MONEY_TD}>{timeOf(r.clockedIn)}</td>
                        <td className={MONEY_TD}>{r.sub ? timeOf(r.sub.submitted_at) : '—'}</td>
                        <td className={cn(MONEY_TD, f.length ? 'font-semibold text-red-700' : 'text-slate-500')}>{f.length ? f.join(', ') : r.sub ? 'none' : '—'}</td>
                        <td className={MONEY_TD}>{r.sub?.verifier ? `${r.sub.verifier} · ${timeOf(r.sub.verified_at)}` : <span className="text-slate-400">{r.supervisor || '—'}</span>}</td>
                        <td className={MONEY_TD}>
                          <StatusPill status={r.status === 'not_done' ? null : r.status} />
                          {r.status === 'not_done' && rem && <div className="text-[10px] text-slate-500">reminded {timeOf(rem)}</div>}
                        </td>
                        <td className={`${MONEY_TD} text-right`} onClick={e => e.stopPropagation()}>
                          {r.status === 'to_verify' && <button type="button" onClick={() => void openSub(r.sub!.id)} className="mr-1 rounded-md bg-[#1E3A5F] px-2 py-1 text-[11px] font-semibold text-white">Verify</button>}
                          {r.sub && <button type="button" disabled={busy === `pdf:${r.sub.id}`} onClick={() => void pdf(r.sub!.id)} className="rounded-md border border-slate-300 px-2 py-1 text-[11px] font-semibold text-slate-700">PDF</button>}
                          {r.status === 'not_done' && r.day === todayStr() && (
                            <button type="button" disabled={busy === 'remind'} onClick={() => void remind([r.employeeId])} className="rounded-md border border-amber-400 px-2 py-1 text-[11px] font-semibold text-amber-800">Remind</button>
                          )}
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            ))}

            {tab === 'talks' && (
              <table className="mt-2 w-full min-w-[700px] border-collapse">
                <thead className="sticky top-0 z-10 bg-slate-50">
                  <tr className="border-b border-slate-200 text-left">
                    <th className={MONEY_TH}>Date</th><th className={MONEY_TH}>Topic</th><th className={MONEY_TH}>Site</th><th className={MONEY_TH}>Presented by</th>
                    <th className={MONEY_TH}>Signed</th><th className={MONEY_TH}>Sign-off</th><th className={`${MONEY_TH} text-right`} />
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {shownTalks.length === 0 && <tr><td colSpan={7} className="py-8 text-center text-[12.5px] text-slate-500">No toolbox talks for these dates.</td></tr>}
                  {shownTalks.map(t => {
                    const signed = t.attendees.filter(a => a.signature).length
                    return (
                      <tr key={t.id} onClick={() => void openSub(t.id)} className="cursor-pointer hover:bg-slate-50">
                        <td className={MONEY_TD}>{dayLabel(t.form_date)}</td>
                        <td className={`${MONEY_TD} font-semibold text-slate-900`}>{t.topic}</td>
                        <td className={MONEY_TD}>{t.site}</td>
                        <td className={MONEY_TD}>{t.presenter}</td>
                        <td className={MONEY_TD}>{signed} of {t.attendees.length}</td>
                        <td className={MONEY_TD}>{t.status === 'signed' ? `${t.signoff_name ?? ''} · ${dayLabel(t.signed_off_at)}` : <StatusPill status={t.status} />}</td>
                        <td className={`${MONEY_TD} text-right`} onClick={e => e.stopPropagation()}>
                          {t.status !== 'signed' && <button type="button" onClick={() => void openSub(t.id)} className="mr-1 rounded-md bg-[#1E3A5F] px-2 py-1 text-[11px] font-semibold text-white">Sign off</button>}
                          <button type="button" disabled={busy === `pdf:${t.id}`} onClick={() => void pdf(t.id)} className="rounded-md border border-slate-300 px-2 py-1 text-[11px] font-semibold text-slate-700">PDF</button>
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            )}

            {tab === 'all' && (
              <table className="mt-2 w-full min-w-[600px] border-collapse">
                <thead className="sticky top-0 z-10 bg-slate-50">
                  <tr className="border-b border-slate-200 text-left">
                    <th className={MONEY_TH}>Date</th><th className={MONEY_TH}>Form</th><th className={MONEY_TH}>By</th><th className={MONEY_TH}>Detail</th><th className={MONEY_TH}>Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {shownAll.length === 0 && <tr><td colSpan={5} className="py-8 text-center text-[12.5px] text-slate-500">No forms for these dates.</td></tr>}
                  {shownAll.map(s => (
                    <tr key={s.id} onClick={() => void openSub(s.id)} className="cursor-pointer hover:bg-slate-50">
                      <td className={MONEY_TD}>{dayLabel(s.form_date ?? s.submitted_at)} {timeOf(s.submitted_at)}</td>
                      <td className={`${MONEY_TD} font-semibold text-slate-900`}>{tplName(s.template_id)}</td>
                      <td className={MONEY_TD}>{s.employee?.name ?? s.presenter ?? fullName(empById[s.submitted_by])}</td>
                      <td className={cn(MONEY_TD, s.failed_items?.length && 'text-red-700')}>{s.topic ?? (s.failed_items?.length ? `No: ${s.failed_items.join(', ')}` : '')}</td>
                      <td className={MONEY_TD}><StatusPill status={s.status} /></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </>
        )}
      </div>

      {open && (
        <div className="fixed inset-0 z-50 flex justify-end bg-slate-900/30" onClick={() => setOpen(null)}>
          <div className="flex h-full w-full max-w-xl flex-col bg-slate-50 shadow-xl" onClick={e => e.stopPropagation()}>
            <div className="flex shrink-0 items-center gap-2 border-b border-slate-200 bg-white px-4 py-3">
              <h2 className="flex-1 truncate text-[15px] font-semibold text-slate-900">
                {open.kind === 'register' ? `Toolbox talk · ${open.data.topic ?? ''}` : open.kind === 'daily_check' ? `${open.name} · ${open.data.employee?.name ?? ''}` : open.name}
              </h2>
              {open.kind !== 'form' && <button type="button" onClick={() => void pdf(open.id)} className="rounded-md border border-slate-300 px-2.5 py-1 text-[12px] font-semibold text-slate-700">PDF</button>}
              <button type="button" onClick={() => setOpen(null)} className="material-icons-outlined text-[22px] text-slate-500" aria-label="Close">close</button>
            </div>
            <div className="flex-1 space-y-3 overflow-y-auto p-4">
              {open.kind === 'daily_check' && (
                <>
                  <DailyCheckView rec={open} />
                  {open.status === 'to_verify' && (
                    <VerifyPanel rec={open} onSave={async (answers, comment, signature) => {
                      const { error } = await createClient().rpc('hr_verify_daily_check' as never, { p_submission_id: open.id, p_answers: answers, p_comment: comment, p_signature: signature } as never)
                      if (error) return formError(error)
                      await openSub(open.id)
                      void load()
                      return null
                    }} />
                  )}
                </>
              )}
              {open.kind === 'register' && <RegisterDetail rec={open} onSigned={async () => { await openSub(open.id); void load() }} />}
              {open.kind === 'form' && (
                <Card>
                  <dl className="space-y-1 text-[12.5px]">
                    {Object.entries(open.data as Record<string, unknown>).map(([k, v]) => (
                      <div key={k} className="flex gap-3"><dt className="w-40 shrink-0 text-slate-500">{k}</dt><dd className="break-words text-slate-900">{typeof v === 'string' && v.startsWith('data:image') ? <img src={v} alt={k} className="h-14" /> : String(typeof v === 'object' ? JSON.stringify(v) : v ?? '')}</dd></div>
                    ))}
                  </dl>
                </Card>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

function RegisterDetail({ rec, onSigned }: { rec: FormRecord; onSigned: () => Promise<void> }) {
  const [name, setName] = useState(rec.config.signoff_name ?? '')
  const [sig, setSig] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const att = rec.data.attendees ?? []
  return (
    <>
      <Card right={<StatusPill status={rec.status} />} title="Toolbox talk">
        <dl className="grid grid-cols-2 gap-x-3 gap-y-1 text-[12px]">
          <dt className="text-slate-500">Site</dt><dd>{rec.data.site}</dd>
          <dt className="text-slate-500">Topic</dt><dd className="font-medium">{rec.data.topic}</dd>
          <dt className="text-slate-500">Date</dt><dd>{dayLabel(rec.form_date)}</dd>
          <dt className="text-slate-500">Presented by</dt><dd>{rec.data.presenter}</dd>
        </dl>
      </Card>
      <Card title={`Attendees · ${att.filter(a => a.signature).length} of ${att.length} signed`}>
        <table className="w-full text-[12px]">
          <tbody className="divide-y divide-slate-100">
            {att.map((a, i) => (
              <tr key={a.key}>
                <td className="w-6 py-1.5 text-slate-400">{i + 1}</td>
                <td className="py-1.5 font-medium text-slate-900">{a.name}</td>
                <td className="py-1.5 text-right">{a.signature ? <img src={a.signature} alt={`${a.name} signature`} className="ml-auto h-9 max-w-[140px] object-contain" /> : <span className="text-slate-400">not signed</span>}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <p className="mt-1.5 text-[11px] text-slate-500">ID and phone numbers are taken from employee records and shown on the PDF only.</p>
      </Card>
      {rec.status === 'signed' && rec.signoff ? (
        <Card title={`Signed off by ${rec.signoff.title}`}>
          <div className="flex items-end justify-between gap-3">
            <p className="text-[12.5px]">{rec.signoff.name}<br /><span className="text-slate-500">{dayLabel(rec.signoff.at)} {timeOf(rec.signoff.at)}{rec.signoff.signed_by && rec.signoff.signed_by !== rec.signoff.name ? ` · by ${rec.signoff.signed_by}` : ''}</span></p>
            <img src={rec.signoff.signature} alt="Sign-off signature" className="h-14 max-w-[50%] object-contain" />
          </div>
        </Card>
      ) : (
        <Card title={`Sign off as ${rec.config.signoff_title ?? 'Managing Director'}`}>
          {rec.status === 'open' && <p className="mb-2 text-[11.5px] text-amber-700">The presenter has not sent this yet; people may still be signing.</p>}
          <label className="block text-[12px] text-slate-500">Name
            <input value={name} onChange={e => setName(e.target.value)} className="mt-1 h-9 w-full rounded-lg border border-slate-300 px-2.5 text-[13px] text-slate-900" />
          </label>
          <div className="mt-2"><SignaturePad title="Signature" onChange={setSig} height={120} /></div>
          <div className="mt-2 space-y-2">
            <ErrorLine text={err} />
            <PrimaryButton disabled={!sig || busy} onClick={async () => {
              setBusy(true); setErr(null)
              const { error } = await createClient().rpc('hr_register_signoff' as never, { p_submission_id: rec.id, p_signature: sig, p_name: name } as never)
              setBusy(false)
              if (error) { setErr(formError(error)); return }
              await onSigned()
            }}>{busy ? 'Saving…' : 'Sign off'}</PrimaryButton>
          </div>
        </Card>
      )}
    </>
  )
}
