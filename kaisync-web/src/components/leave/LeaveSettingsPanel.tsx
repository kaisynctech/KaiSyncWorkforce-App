'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import * as XLSX from 'xlsx'
import { createClient } from '@/lib/supabase/client'
import { useDashboardCompany } from '@/components/DashboardCompanyContext'
import { LEAVE_TYPES } from '@/lib/leave-policy'
import {
  CUSTOM_LEAVE_TYPE_LIMIT, leaveEntitlementFields, leavePolicyNameError, loadLeaveSettings, normalizeLeavePolicyName,
  readCustomLeaveTypes, readDisabledLeaveTypes, readLeaveYear, resolveLeaveTypeOptions,
  type LeaveSettingsMap, type LeaveYearMode,
} from '@/lib/leave-settings'
import {
  balanceKey, computeBalance, fmtDays, importLeaveBalances, loadLeaveBalances, round2, saveLeaveSettingsPatch,
} from '@/lib/leave-balances'

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']
const box = 'h-8 bg-surface border border-border rounded-sm px-2 text-[13px] text-text-primary outline-none focus:border-primary'
const card = 'bg-surface border border-divider rounded-lg overflow-hidden'
const head = 'px-4 py-2.5 border-b border-divider'

type Person = { id: string; name: string; surname: string; employee_number: string | null }
type TypeRow = { key: string; label: string; days: string; on: boolean; custom: boolean; carry: string; months: string }
type Preview = {
  row: number
  person: Person | null
  name: string
  leaveType: string
  annual: number
  used: number
  usedBefore: number
  expires: string | null
  status: 'new' | 'changed' | 'same' | 'error'
  note?: string
  was?: { annual: number; used: number; expires: string | null }
}

function currentLeaveYear(mode: LeaveYearMode, start: string): string {
  if (mode === 'employee') return "Each employee's own leave year, from their start date"
  const [m, d] = mode === 'company' ? start.split('-').map(Number) : [1, 1]
  const now = new Date()
  let s = new Date(now.getFullYear(), m - 1, d)
  if (s > now) s = new Date(now.getFullYear() - 1, m - 1, d)
  const e = new Date(s.getFullYear() + 1, s.getMonth(), s.getDate() - 1)
  const f = (x: Date) => x.toLocaleDateString('en-ZA', { day: 'numeric', month: 'short', year: 'numeric' })
  return `${f(s)} – ${f(e)}`
}

/** Excel dates come in as numbers, Date objects or text. Gives YYYY-MM-DD, '' for empty, null if it can't be read. */
function cellDate(v: unknown): string | null {
  if (v == null || v === '') return ''
  if (v instanceof Date && !Number.isNaN(v.getTime())) return `${v.getFullYear()}-${String(v.getMonth() + 1).padStart(2, '0')}-${String(v.getDate()).padStart(2, '0')}`
  if (typeof v === 'number') {
    const p = XLSX.SSF.parse_date_code(v)
    return p ? `${p.y}-${String(p.m).padStart(2, '0')}-${String(p.d).padStart(2, '0')}` : null
  }
  const t = String(v).trim()
  if (/^\d{4}-\d{2}-\d{2}$/.test(t)) return t
  const m = t.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/)
  if (m) return `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`
  return null
}

function cellNum(v: unknown): number | null | 'bad' {
  if (v == null || String(v).trim() === '') return null
  const n = Number(String(v).replace(',', '.'))
  return Number.isFinite(n) && n >= 0 && n <= 366 ? round2(n) : 'bad'
}

export function LeaveSettingsPanel({ companyId, companyName: nameProp }: { companyId: string; companyName?: string }) {
  const dash = useDashboardCompany()
  const companyName = nameProp ?? dash?.company?.name ?? undefined
  const [settings, setSettings] = useState<LeaveSettingsMap>({})
  const [loading, setLoading] = useState(true)
  const [mode, setMode] = useState<LeaveYearMode>('calendar')
  const [startMonth, setStartMonth] = useState(1)
  const [startDay, setStartDay] = useState(1)
  const [types, setTypes] = useState<TypeRow[]>([])
  const [newType, setNewType] = useState('')
  const [accrual, setAccrual] = useState<'upfront' | 'monthly'>('upfront')
  const [newStarter, setNewStarter] = useState<'prorata' | 'full'>('prorata')
  const [maternityPaid, setMaternityPaid] = useState(true)
  const [allowNegative, setAllowNegative] = useState(false)
  const [showBalances, setShowBalances] = useState(true)
  const [saving, setSaving] = useState(false)
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)
  const [preview, setPreview] = useState<Preview[] | null>(null)
  const [importing, setImporting] = useState(false)
  const [importMsg, setImportMsg] = useState<{ ok: boolean; text: string } | null>(null)
  const fileRef = useRef<HTMLInputElement>(null)

  const load = useCallback(async () => {
    const res = await loadLeaveSettings(createClient(), companyId)
    const s = res.ok ? res.data : {}
    setSettings(s)
    const y = readLeaveYear(s)
    setMode(y.mode)
    const [m, d] = y.start.split('-').map(Number)
    setStartMonth(m)
    setStartDay(d)
    const off = readDisabledLeaveTypes(s)
    const rules = (s.leave_rules && typeof s.leave_rules === 'object' ? s.leave_rules : {}) as Record<string, { carry_max?: number | null; carry_expire_months?: number | null }>
    const ruleOf = (k: string) => ({ carry: rules[k]?.carry_max != null ? String(rules[k]!.carry_max) : '', months: rules[k]?.carry_expire_months != null ? String(rules[k]!.carry_expire_months) : '' })
    setAccrual(s.accrual_mode === 'monthly' ? 'monthly' : 'upfront')
    setNewStarter(s.new_starter_mode === 'full' ? 'full' : 'prorata')
    setMaternityPaid(s.maternity_paid !== false)
    setAllowNegative(s.allow_negative === true)
    setShowBalances(s.show_balances_to_employees !== false)
    const builtIn = leaveEntitlementFields().map(f => {
      const opt = resolveLeaveTypeOptions({ ...s, disabled_leave_types: [] }).find(o => o.key === f.leaveType)
      return { key: f.leaveType, label: f.label, days: String(opt?.annualDays ?? f.defaultDays), on: !off.has(f.leaveType.toLowerCase()), custom: false, ...ruleOf(f.leaveType) }
    })
    const custom = readCustomLeaveTypes(s).map(t => ({ key: t.name, label: t.name, days: String(t.days), on: !off.has(t.name.toLowerCase()), custom: true, ...ruleOf(t.name) }))
    setTypes([...builtIn, ...custom])
    setLoading(false)
  }, [companyId])

  useEffect(() => { void load() }, [load]) // eslint-disable-line react-hooks/set-state-in-effect

  const startText = `${String(startMonth).padStart(2, '0')}-${String(startDay).padStart(2, '0')}`

  async function save() {
    setMsg(null)
    const patch: Record<string, unknown> = { leave_year_mode: mode, leave_year_start: startText }
    for (const t of types) {
      if (!/^\d+$/.test(t.days.trim()) || Number(t.days) > 366) { setMsg({ ok: false, text: `${t.label}: days must be a whole number from 0 to 366.` }); return }
    }
    for (const f of leaveEntitlementFields()) {
      const t = types.find(x => x.key === f.leaveType)
      if (t) patch[f.settingsKey] = Number(t.days)
    }
    patch.custom_leave_types = types.filter(t => t.custom).map(t => ({ name: t.key, days: Number(t.days) }))
    patch.disabled_leave_types = types.filter(t => !t.on).map(t => t.key)
    const rules: Record<string, { carry_max: number | null; carry_expire_months: number | null }> = {}
    for (const t of types) {
      if (t.carry.trim() !== '' && (!/^\d+(\.\d+)?$/.test(t.carry.trim()) || Number(t.carry) > 366)) { setMsg({ ok: false, text: `${t.label}: carry over must be 0 to 366 days.` }); return }
      if (t.months.trim() !== '' && (!/^\d+$/.test(t.months.trim()) || Number(t.months) > 36)) { setMsg({ ok: false, text: `${t.label}: carried days must expire within 36 months.` }); return }
      rules[t.key] = { carry_max: t.carry.trim() === '' ? null : Number(t.carry), carry_expire_months: t.months.trim() === '' ? null : Number(t.months) }
    }
    patch.leave_rules = rules
    patch.accrual_mode = accrual
    patch.new_starter_mode = newStarter
    patch.maternity_paid = maternityPaid
    patch.allow_negative = allowNegative
    patch.min_notice_days = 0
    patch.show_balances_to_employees = showBalances
    setSaving(true)
    const err = await saveLeaveSettingsPatch(createClient(), companyId, patch)
    setSaving(false)
    if (err) { setMsg({ ok: false, text: err }); return }
    setMsg({ ok: true, text: 'Leave settings saved. Balances now use these settings.' })
    void load()
  }

  function addType() {
    const err = leavePolicyNameError(newType, types.filter(t => t.custom).map(t => t.key))
    if (err) { setMsg({ ok: false, text: err }); return }
    if (types.filter(t => t.custom).length >= CUSTOM_LEAVE_TYPE_LIMIT) { setMsg({ ok: false, text: `At most ${CUSTOM_LEAVE_TYPE_LIMIT} additional leave types.` }); return }
    const name = normalizeLeavePolicyName(newType)!
    setTypes([...types, { key: name, label: name, days: '0', on: true, custom: true, carry: '', months: '' }])
    setNewType('')
    setMsg(null)
  }

  // Leave types that are on, for the Excel template (Unpaid Leave has no limit, so it is left out).
  const excelTypes = useMemo(() => resolveLeaveTypeOptions(settings).filter(t => t.key !== 'Unpaid Leave'), [settings])

  async function loadPeopleAndBalances() {
    const supabase = createClient()
    const [{ data }, b] = await Promise.all([
      supabase.from('employees').select('id, name, surname, employee_number').eq('company_id', companyId).eq('is_active', true).order('surname'),
      loadLeaveBalances(supabase, companyId),
    ])
    return { people: (data ?? []) as Person[], balances: b.balances }
  }

  async function downloadTemplate() {
    setImportMsg(null)
    const { people, balances } = await loadPeopleAndBalances()
    const header = ['Employee no.', 'Name', 'Surname']
    for (const t of excelTypes) header.push(`${t.label} – days`, `${t.label} – used`, `${t.label} – expires (YYYY-MM-DD)`)
    header.push('KaiSync ID (do not change)')
    const aoa: (string | number)[][] = [header]
    for (const p of people) {
      const line: (string | number)[] = [p.employee_number ?? '', p.name, p.surname]
      for (const t of excelTypes) {
        const b = computeBalance(balances.get(balanceKey(p.id, t.key)), t.annualDays)
        line.push(b.annual, b.used, b.expiresOn ?? '')
      }
      line.push(p.id)
      aoa.push(line)
    }
    const ws = XLSX.utils.aoa_to_sheet(aoa)
    ws['!cols'] = header.map((h, i) => ({ wch: i < 3 ? 16 : Math.min(30, h.length + 2) }))
    const wb = XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(wb, ws, 'Leave balances')
    const safe = (companyName || 'company').replace(/[^a-z0-9]+/gi, '-').toLowerCase()
    XLSX.writeFile(wb, `leave-balances-${safe}.xlsx`)
  }

  async function readFile(file: File) {
    setImportMsg(null)
    setPreview(null)
    const wb = XLSX.read(await file.arrayBuffer(), { type: 'array', cellDates: true })
    const ws = wb.Sheets[wb.SheetNames[0]]
    if (!ws) { setImportMsg({ ok: false, text: 'The file has no sheet.' }); return }
    const grid = XLSX.utils.sheet_to_json<unknown[]>(ws, { header: 1, raw: true, defval: '' })
    const header = (grid[0] ?? []).map(h => String(h).trim())
    const col = (label: string) => header.findIndex(h => h.toLowerCase() === label.toLowerCase())
    const idCol = header.findIndex(h => h.toLowerCase().startsWith('kaisync id'))
    const numCol = col('Employee no.')
    const { people, balances } = await loadPeopleAndBalances()
    const byId = new Map(people.map(p => [p.id, p]))
    const byNum = new Map(people.filter(p => p.employee_number).map(p => [String(p.employee_number).trim().toLowerCase(), p]))
    const out: Preview[] = []
    for (let r = 1; r < grid.length; r++) {
      const line = grid[r] ?? []
      if (line.every(c => String(c ?? '').trim() === '')) continue
      const idText = idCol >= 0 ? String(line[idCol] ?? '').trim() : ''
      const numText = numCol >= 0 ? String(line[numCol] ?? '').trim() : ''
      const person = byId.get(idText) ?? (numText ? byNum.get(numText.toLowerCase()) : undefined) ?? null
      const name = person ? `${person.name} ${person.surname}` : `${String(line[col('Name')] ?? '')} ${String(line[col('Surname')] ?? '')}`.trim() || `Row ${r + 1}`
      for (const t of excelTypes) {
        const di = col(`${t.label} – days`), ui = col(`${t.label} – used`), ei = col(`${t.label} – expires (YYYY-MM-DD)`)
        if (di < 0 && ui < 0 && ei < 0) continue
        const dv = di >= 0 ? cellNum(line[di]) : null
        const uv = ui >= 0 ? cellNum(line[ui]) : null
        const ev = ei >= 0 ? cellDate(line[ei]) : ''
        if (dv === null && uv === null && ev === '') continue
        const base = { row: r + 1, person, name, leaveType: t.key, annual: 0, used: 0, usedBefore: 0, expires: null as string | null }
        if (!person) { out.push({ ...base, status: 'error', note: numText ? `Employee number ${numText} not found` : 'Employee not found' }); break }
        if (dv === 'bad' || uv === 'bad') { out.push({ ...base, status: 'error', note: 'Days must be numbers from 0 to 366' }); continue }
        if (ev === null) { out.push({ ...base, status: 'error', note: 'Expiry date must look like 2027-06-30' }); continue }
        const cur = computeBalance(balances.get(balanceKey(person.id, t.key)), t.annualDays)
        const annual = dv ?? cur.annual
        const used = uv ?? cur.used
        const usedBefore = round2(used - cur.approved)
        if (usedBefore < 0) { out.push({ ...base, status: 'error', note: `Used can't be less than the ${fmtDays(cur.approved)} day(s) already approved` }); continue }
        const expires = ev === '' ? cur.expiresOn : ev
        const same = Math.abs(annual - cur.annual) < 0.005 && Math.abs(used - cur.used) < 0.005 && expires === cur.expiresOn && cur.custom
        out.push({ ...base, annual, used, usedBefore, expires, status: same ? 'same' : cur.custom ? 'changed' : 'new', was: { annual: cur.annual, used: cur.used, expires: cur.expiresOn } })
      }
    }
    if (out.length === 0) setImportMsg({ ok: false, text: 'Nothing to import. Check that the file is the KaiSync template and has days filled in.' })
    setPreview(out)
  }

  async function applyImport() {
    if (!preview) return
    const rowsToSave = preview.filter(p => (p.status === 'new' || p.status === 'changed') && p.person).map(p => ({
      employee_id: p.person!.id, leave_type: p.leaveType, annual_days: p.annual, used_before: p.usedBefore, expires_on: p.expires,
    }))
    if (rowsToSave.length === 0) return
    setImporting(true)
    const res = await importLeaveBalances(createClient(), companyId, rowsToSave)
    setImporting(false)
    if ('error' in res) { setImportMsg({ ok: false, text: res.error }); return }
    setImportMsg({ ok: true, text: `Saved ${res.count} leave balance${res.count === 1 ? '' : 's'}.` })
    setPreview(null)
  }

  if (loading) return <p className="text-[13px] text-text-secondary">Loading leave settings…</p>

  const counts = preview ? {
    save: preview.filter(p => p.status === 'new' || p.status === 'changed').length,
    err: preview.filter(p => p.status === 'error').length,
  } : null
  const chip = (s: Preview['status']) => s === 'new' ? 'bg-green-100 text-green-700' : s === 'changed' ? 'bg-amber-100 text-amber-700' : s === 'error' ? 'bg-red-100 text-red-700' : 'bg-slate-100 text-slate-600'
  const radio = (on: boolean) => `flex items-start gap-2 border rounded-lg px-3 py-2 cursor-pointer ${on ? 'border-blue-300 bg-blue-50' : 'border-divider'}`

  return (
    <div className="space-y-4 max-w-4xl">
      <div className={card}>
        <div className={head}>
          <p className="text-[13px] font-semibold text-text-primary">Leave year</p>
          <p className="text-[12px] text-text-secondary">When the leave year starts. Used days start again from 0 at the start of each leave year.</p>
        </div>
        <div className="p-4 flex flex-wrap gap-3">
          <label className={radio(mode === 'calendar')}><input type="radio" checked={mode === 'calendar'} onChange={() => setMode('calendar')} className="mt-1" />
            <span><span className="block text-[13px] font-semibold">Calendar year</span><span className="text-[11px] text-text-secondary">1 January – 31 December</span></span></label>
          <label className={radio(mode === 'company')}><input type="radio" checked={mode === 'company'} onChange={() => setMode('company')} className="mt-1" />
            <span><span className="block text-[13px] font-semibold">Company year</span>
              <span className="text-[11px] text-text-secondary flex items-center gap-1 mt-0.5">Starts on
                <select value={startDay} onChange={e => { setMode('company'); setStartDay(Number(e.target.value)) }} className={`${box} h-7 px-1`}>
                  {Array.from({ length: 31 }, (_, i) => i + 1).map(d => <option key={d} value={d}>{d}</option>)}
                </select>
                <select value={startMonth} onChange={e => { setMode('company'); setStartMonth(Number(e.target.value)) }} className={`${box} h-7 px-1`}>
                  {MONTHS.map((m, i) => <option key={m} value={i + 1}>{m}</option>)}
                </select>
              </span></span></label>
          <label className={radio(mode === 'employee')}><input type="radio" checked={mode === 'employee'} onChange={() => setMode('employee')} className="mt-1" />
            <span><span className="block text-[13px] font-semibold">Each employee&apos;s start date</span><span className="text-[11px] text-text-secondary">Leave cycle per person (BCEA)</span></span></label>
        </div>
        <p className="px-4 pb-3 text-[12px] text-text-secondary">Current leave year: <b className="text-text-primary">{currentLeaveYear(mode, startText)}</b></p>
      </div>

      <div className={card}>
        <div className={head}>
          <p className="text-[13px] font-semibold text-text-primary">Leave types</p>
          <p className="text-[12px] text-text-secondary">Days for someone who works 5 days a week. Each person&apos;s days follow their work week (6 days: × 1.2, 4 days: × 0.8) and never go below the law (BCEA): annual leave 3 weeks of work days (15 on a 5-day week, 18 on 6), sick leave 6 weeks of work days every 3 years from the start date (30 on a 5-day week; 1 day per 26 worked in the first 6 months), family responsibility 3 days a year after 4 months for people working 4 or more days a week. One person can still be changed under Leave balances. Switched-off types can&apos;t be applied for.</p>
        </div>
        <table className="w-full">
          <thead><tr className="border-b border-divider bg-surface-elevated">
            <th className="text-left px-4 py-2 text-[11px] font-semibold text-text-secondary">Leave type</th>
            <th className="text-right px-4 py-2 text-[11px] font-semibold text-text-secondary">Days (5-day week)</th>
            <th className="text-right px-4 py-2 text-[11px] font-semibold text-text-secondary">Carry over (max days)</th>
            <th className="text-right px-4 py-2 text-[11px] font-semibold text-text-secondary">Carried days expire after</th>
            <th className="text-left px-4 py-2 text-[11px] font-semibold text-text-secondary">On</th>
            <th className="w-10" />
          </tr></thead>
          <tbody>
            {types.map((t, i) => (
              <tr key={t.key} className="border-b border-divider last:border-0">
                <td className="px-4 py-1.5 text-[13px] font-medium text-text-primary">{t.label}
                  {!t.custom && <span className="ml-2 text-[11px] text-text-secondary font-normal">default {LEAVE_TYPES.find(x => x.key === t.key)?.annualDays}{t.key === 'Sick Leave' ? ' per 3 years' : t.key === 'Parental Leave' ? ' calendar days per child, shared by the parents' : ' a year'}</span>}</td>
                <td className="px-4 py-1.5 text-right">
                  <input type="number" min="0" max="366" step="1" value={t.days} className={`${box} w-20 text-right`}
                    onChange={e => setTypes(types.map((x, j) => (j === i ? { ...x, days: e.target.value } : x)))} />
                </td>
                <td className="px-4 py-1.5 text-right">
                  <input type="number" min="0" max="366" step="0.5" value={t.carry} placeholder="None" className={`${box} w-20 text-right`}
                    onChange={e => setTypes(types.map((x, j) => (j === i ? { ...x, carry: e.target.value } : x)))} />
                </td>
                <td className="px-4 py-1.5 text-right whitespace-nowrap">
                  <input type="number" min="0" max="36" step="1" value={t.months} placeholder="Never" disabled={t.carry.trim() === '' || Number(t.carry) === 0} className={`${box} w-16 text-right disabled:opacity-40`}
                    onChange={e => setTypes(types.map((x, j) => (j === i ? { ...x, months: e.target.value } : x)))} />
                  <span className="text-[11px] text-text-secondary ml-1">months</span>
                </td>
                <td className="px-4 py-1.5"><input type="checkbox" checked={t.on} onChange={e => setTypes(types.map((x, j) => (j === i ? { ...x, on: e.target.checked } : x)))} /></td>
                <td className="px-2 py-1.5">{t.custom && (
                  <button type="button" title="Remove" onClick={() => setTypes(types.filter((_, j) => j !== i))} className="text-text-secondary hover:text-error">
                    <span className="material-icons text-[16px]">close</span></button>)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <div className="px-4 py-2 flex flex-wrap gap-2 border-t border-divider">
          <input value={newType} onChange={e => setNewType(e.target.value)} placeholder="New leave type, e.g. Long service leave" className={`${box} flex-1 min-w-[200px] max-w-sm`} />
          <button type="button" onClick={addType} className="h-8 px-3 rounded-sm border border-border text-[13px] font-medium hover:border-primary">+ Add leave type</button>
        </div>
      </div>

      <div className={card}>
        <div className={head}>
          <p className="text-[13px] font-semibold text-text-primary">How annual leave builds up</p>
          <p className="text-[12px] text-text-secondary">Carry over: unused days move to the next leave year (up to the maximum) and expire the number of months after the year ends. Leave taken uses carried days first.</p>
        </div>
        <div className="p-4 flex flex-wrap gap-3">
          <label className={radio(accrual === 'upfront')}><input type="radio" checked={accrual === 'upfront'} onChange={() => setAccrual('upfront')} className="mt-1" />
            <span><span className="block text-[13px] font-semibold">All at the start of the leave year</span><span className="text-[11px] text-text-secondary">New starters: see below</span></span></label>
          <label className={radio(accrual === 'monthly')}><input type="radio" checked={accrual === 'monthly'} onChange={() => setAccrual('monthly')} className="mt-1" />
            <span><span className="block text-[13px] font-semibold">Monthly</span><span className="text-[11px] text-text-secondary">Days per year ÷ 12 for each full month (15 days = 1.25 a month)</span></span></label>
        </div>
        {accrual === 'upfront' && (
          <div className="px-4 pb-4">
            <p className="text-[12px] font-semibold text-text-primary mb-2">Someone who starts during the leave year gets</p>
            <div className="flex flex-wrap gap-3">
              <label className={radio(newStarter === 'prorata')}><input type="radio" checked={newStarter === 'prorata'} onChange={() => setNewStarter('prorata')} className="mt-1" />
                <span><span className="block text-[13px] font-semibold">The part of the year that is left</span><span className="text-[11px] text-text-secondary">Starts 1 July: half the year&apos;s days</span></span></label>
              <label className={radio(newStarter === 'full')}><input type="radio" checked={newStarter === 'full'} onChange={() => setNewStarter('full')} className="mt-1" />
                <span><span className="block text-[13px] font-semibold">The full year&apos;s days</span><span className="text-[11px] text-text-secondary">Starts 1 July: all the year&apos;s days</span></span></label>
            </div>
          </div>
        )}
      </div>

      <div className={card}>
        <div className={head}>
          <p className="text-[13px] font-semibold text-text-primary">Parental leave pay</p>
          <p className="text-[12px] text-text-secondary">Parental leave replaced maternity and paternity leave (Constitutional Court, October 2025): the parents share 4 months and 10 days. The law does not make the company pay it; an employee who is not paid can claim from UIF.</p>
        </div>
        <div className="p-4 flex flex-wrap gap-3">
          <label className={radio(maternityPaid)}><input type="radio" checked={maternityPaid} onChange={() => setMaternityPaid(true)} className="mt-1" />
            <span><span className="block text-[13px] font-semibold">Paid by the company</span><span className="text-[11px] text-text-secondary">Payroll pays parental leave days</span></span></label>
          <label className={radio(!maternityPaid)}><input type="radio" checked={!maternityPaid} onChange={() => setMaternityPaid(false)} className="mt-1" />
            <span><span className="block text-[13px] font-semibold">Unpaid</span><span className="text-[11px] text-text-secondary">Payroll takes parental leave days off as unpaid leave</span></span></label>
        </div>
      </div>

      <div className={card}>
        <div className={head}><p className="text-[13px] font-semibold text-text-primary">Applying for leave</p></div>
        <div className="px-4 py-2 divide-y divide-divider text-[13px]">
          <label className="flex items-center justify-between gap-3 py-2"><span>Employees may apply for more days than they have left</span>
            <input type="checkbox" checked={allowNegative} onChange={e => setAllowNegative(e.target.checked)} /></label>
          <label className="flex items-center justify-between gap-3 py-2"><span>Show leave balances to employees in the app</span>
            <input type="checkbox" checked={showBalances} onChange={e => setShowBalances(e.target.checked)} /></label>
        </div>
      </div>

      <div className="flex items-center gap-3">
        <button type="button" onClick={() => { void save() }} disabled={saving} className="h-9 px-4 rounded-sm bg-primary text-white text-[13px] font-semibold disabled:opacity-50">
          {saving ? 'Saving…' : 'Save leave settings'}</button>
        {msg && <p className={`text-[12px] ${msg.ok ? 'text-success' : 'text-error'}`}>{msg.text}</p>}
      </div>

      <div className={card}>
        <div className={head}>
          <p className="text-[13px] font-semibold text-text-primary">Fill in everyone&apos;s leave with Excel</p>
          <p className="text-[12px] text-text-secondary">Download the template with all active employees and their current balances, change the days, then upload it. You see every change before anything is saved. Empty cells are left as they are.</p>
        </div>
        <div className="p-4 flex flex-wrap items-center gap-3">
          <button type="button" onClick={() => { void downloadTemplate() }} className="h-9 px-4 rounded-sm bg-primary text-white text-[13px] font-semibold">
            <span className="material-icons text-[16px] align-[-3px] mr-1">download</span>Download Excel template</button>
          <button type="button" onClick={() => fileRef.current?.click()} className="h-9 px-4 rounded-sm border border-border text-[13px] font-medium hover:border-primary">
            <span className="material-icons text-[16px] align-[-3px] mr-1">upload</span>Upload filled file</button>
          <input ref={fileRef} type="file" accept=".xlsx,.xls,.csv" className="hidden"
            onChange={e => { const f = e.target.files?.[0]; e.target.value = ''; if (f) void readFile(f) }} />
          {importMsg && <p className={`text-[12px] ${importMsg.ok ? 'text-success' : 'text-error'}`}>{importMsg.text}</p>}
        </div>
        {preview && preview.length > 0 && (
          <>
            <p className="px-4 pb-2 text-[11px] font-semibold text-text-secondary uppercase tracking-wide">Check before saving</p>
            <div className="overflow-x-auto max-h-[420px] overflow-y-auto">
              <table className="w-full" style={{ minWidth: 640 }}>
                <thead className="sticky top-0"><tr className="border-b border-divider bg-surface-elevated">
                  {['Row', 'Employee', 'Leave type', 'Days', 'Used', 'Remaining', 'Expires', 'Change'].map(h => (
                    <th key={h} className={`px-3 py-2 text-[11px] font-semibold text-text-secondary ${['Days', 'Used', 'Remaining'].includes(h) ? 'text-right' : 'text-left'}`}>{h}</th>))}
                </tr></thead>
                <tbody>
                  {preview.map((p, i) => (
                    <tr key={i} className="border-b border-divider last:border-0 text-[12px]">
                      <td className="px-3 py-1.5 text-text-secondary">{p.row}</td>
                      <td className="px-3 py-1.5 font-medium text-text-primary">{p.name}</td>
                      <td className="px-3 py-1.5">{p.leaveType}</td>
                      {p.status === 'error' ? (
                        <td colSpan={4} className="px-3 py-1.5 text-error">{p.note}</td>
                      ) : (
                        <>
                          <td className="px-3 py-1.5 text-right">{p.was && p.status === 'changed' && Math.abs(p.was.annual - p.annual) > 0.005 ? <>{fmtDays(p.was.annual)} → <b>{fmtDays(p.annual)}</b></> : fmtDays(p.annual)}</td>
                          <td className="px-3 py-1.5 text-right">{p.was && p.status === 'changed' && Math.abs(p.was.used - p.used) > 0.005 ? <>{fmtDays(p.was.used)} → <b>{fmtDays(p.used)}</b></> : fmtDays(p.used)}</td>
                          <td className="px-3 py-1.5 text-right">{fmtDays(round2(p.annual - p.used))}</td>
                          <td className="px-3 py-1.5">{p.expires ?? '—'}</td>
                        </>
                      )}
                      <td className="px-3 py-1.5"><span className={`text-[10px] font-bold uppercase px-1.5 py-0.5 rounded ${chip(p.status)}`}>{p.status === 'same' ? 'No change' : p.status}</span></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="px-4 py-3 border-t border-divider flex flex-wrap items-center justify-end gap-2">
              {counts && counts.err > 0 && <span className="text-[12px] text-error mr-auto">{counts.err} row{counts.err === 1 ? '' : 's'} with errors will be skipped.</span>}
              <button type="button" onClick={() => setPreview(null)} className="h-8 px-3 rounded-sm border border-border text-[13px]">Cancel</button>
              <button type="button" disabled={importing || !counts || counts.save === 0} onClick={() => { void applyImport() }}
                className="h-8 px-3 rounded-sm bg-primary text-white text-[13px] font-medium disabled:opacity-50">
                {importing ? 'Saving…' : `Save ${counts?.save ?? 0} change${counts?.save === 1 ? '' : 's'}`}</button>
            </div>
          </>
        )}
      </div>
    </div>
  )
}
