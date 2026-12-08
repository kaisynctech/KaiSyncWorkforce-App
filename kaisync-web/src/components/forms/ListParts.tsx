'use client'

import { useEffect, useRef, useState } from 'react'
import { ColumnFilterClear, ColumnFilterStatus, ColumnFilterText, ColumnHeaderFilter } from '@/components/ui/ColumnHeaderFilter'
import { PAGE_SIZE_OPTIONS } from '@/lib/list-pagination'
import { cn } from '@/lib/utils'

const TZ = 'Africa/Johannesburg'
export const dayOf = (iso: string) => new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(new Date(iso))
export const todayStr = () => dayOf(new Date().toISOString())
export const addDays = (d: string, n: number) => { const x = new Date(`${d}T12:00:00Z`); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10) }
const short = (d: string) => new Date(`${d}T12:00:00`).toLocaleDateString('en-ZA', { day: '2-digit', month: 'short', year: 'numeric' })

/** One date range for a list; the usual shortcuts live inside it. */
export function DateRangeButton({ from, to, onChange }: { from: string; to: string; onChange: (from: string, to: string) => void }) {
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const onDoc = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false) }
    document.addEventListener('mousedown', onDoc)
    return () => document.removeEventListener('mousedown', onDoc)
  }, [open])
  const t = todayStr()
  const dow = (new Date(`${t}T12:00:00Z`).getUTCDay() + 6) % 7
  const presets: [string, string, string][] = [
    ['Today', t, t],
    ['Yesterday', addDays(t, -1), addDays(t, -1)],
    ['This week', addDays(t, -dow), t],
    ['This month', `${t.slice(0, 8)}01`, t],
    ['Last 30 days', addDays(t, -29), t],
  ]
  const label = from === to ? (from === t ? `Today · ${short(from)}` : short(from)) : `${short(from)} – ${short(to)}`
  return (
    <div ref={ref} className="relative">
      <button type="button" onClick={() => setOpen(v => !v)}
        className="h-8 px-2.5 rounded-md border border-divider bg-surface text-[12px] text-text-primary inline-flex items-center gap-1.5 whitespace-nowrap">
        <span className="material-icons text-text-secondary" style={{ fontSize: 15 }}>calendar_today</span>{label}
        <span className="material-icons text-text-secondary" style={{ fontSize: 16 }}>expand_more</span>
      </button>
      {open && (
        <div className="absolute left-0 top-full z-40 mt-1 w-[250px] rounded-lg border border-divider bg-surface p-2.5 shadow-lg">
          <div className="mb-2 flex flex-wrap gap-1">
            {presets.map(([l, a, b]) => (
              <button key={l} type="button" onClick={() => { onChange(a, b); setOpen(false) }}
                className={cn('h-7 rounded-md border px-2 text-[11px] font-medium', from === a && to === b ? 'border-primary bg-primary text-white' : 'border-divider text-text-secondary hover:bg-surface-elevated')}>
                {l}
              </button>
            ))}
          </div>
          <label className="text-[11px] text-text-secondary">From</label>
          <input type="date" value={from} max={to} onChange={e => e.target.value && onChange(e.target.value, to < e.target.value ? e.target.value : to)} className="form-input mb-1.5 h-8 w-full text-[12px]" />
          <label className="text-[11px] text-text-secondary">To</label>
          <input type="date" value={to} min={from} onChange={e => e.target.value && onChange(from > e.target.value ? e.target.value : from, e.target.value)} className="form-input h-8 w-full text-[12px]" />
        </div>
      )}
    </div>
  )
}

/** Header filter: search text. */
export function TextFilter({ label, value, onChange, placeholder }: { label: string; value: string; onChange: (v: string) => void; placeholder?: string }) {
  return (
    <ColumnHeaderFilter label={label} active={!!value}>
      <ColumnFilterText value={value} onChange={onChange} placeholder={placeholder} />
      <ColumnFilterClear disabled={!value} onClear={() => onChange('')} />
    </ColumnHeaderFilter>
  )
}

/** Header filter: tick one or more values. */
export function PickFilter({ label, options, selected, onChange }: { label: string; options: { id: string; label: string }[]; selected: string[]; onChange: (v: string[]) => void }) {
  return (
    <ColumnHeaderFilter label={label} active={selected.length > 0}>
      {options.length === 0 ? <p className="text-[11px] text-text-secondary">Nothing to filter.</p> : (
        <ColumnFilterStatus options={options} selected={selected}
          onToggle={id => onChange(selected.includes(id) ? selected.filter(x => x !== id) : [...selected, id])} />
      )}
      <ColumnFilterClear disabled={selected.length === 0} onClear={() => onChange([])} />
    </ColumnHeaderFilter>
  )
}

/** Header filter: a time window (e.g. clocked in between 07:00 and 07:30). */
export function TimeFilter({ label, from, to, onChange }: { label: string; from: string; to: string; onChange: (from: string, to: string) => void }) {
  return (
    <ColumnHeaderFilter label={label} active={!!(from || to)}>
      <div className="flex flex-col gap-1.5">
        <label className="text-[11px] text-text-secondary">From</label>
        <input type="time" value={from} onChange={e => onChange(e.target.value, to)} className="form-input h-8 w-full text-[12px]" />
        <label className="text-[11px] text-text-secondary">To</label>
        <input type="time" value={to} onChange={e => onChange(from, e.target.value)} className="form-input h-8 w-full text-[12px]" />
      </div>
      <ColumnFilterClear disabled={!from && !to} onClear={() => onChange('', '')} />
    </ColumnHeaderFilter>
  )
}

export function optionsOf(values: (string | null | undefined)[]): { id: string; label: string }[] {
  return [...new Set(values.map(v => (v ?? '').trim()).filter(Boolean))].sort((a, b) => a.localeCompare(b)).map(v => ({ id: v, label: v }))
}

/** "07:31" in South African time, for time-window filters. */
export function hhmm(iso: string | null | undefined): string {
  if (!iso) return ''
  return new Date(iso).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: TZ })
}
export function inTime(iso: string | null | undefined, from: string, to: string): boolean {
  if (!from && !to) return true
  const t = hhmm(iso)
  if (!t) return false
  return (!from || t >= from) && (!to || t <= to)
}

export function StatusPills<T extends string>({ pills, value, onChange }: {
  pills: { id: T; label: string; count: number; tone: 'slate' | 'gray' | 'red' | 'amber' | 'green' | 'blue' }[]
  value: T
  onChange: (v: T) => void
}) {
  const tones = {
    slate: ['border-slate-200 text-slate-700 hover:bg-slate-50', 'bg-slate-700 text-white border-slate-700'],
    gray: ['border-gray-200 text-gray-600 hover:bg-gray-50', 'bg-gray-500 text-white border-gray-500'],
    red: ['border-red-200 text-red-700 hover:bg-red-50', 'bg-red-600 text-white border-red-600'],
    amber: ['border-amber-200 text-amber-700 hover:bg-amber-50', 'bg-amber-500 text-white border-amber-500'],
    green: ['border-green-200 text-green-700 hover:bg-green-50', 'bg-green-600 text-white border-green-600'],
    blue: ['border-blue-200 text-blue-700 hover:bg-blue-50', 'bg-blue-600 text-white border-blue-600'],
  } as const
  return (
    <div className="ml-auto flex flex-wrap gap-1">
      {pills.map(p => {
        const on = value === p.id
        return (
          <button key={p.id} type="button" onClick={() => onChange(p.id)}
            className={cn('h-8 rounded-md border bg-surface px-2.5 text-[11px] font-semibold transition-colors', on ? tones[p.tone][1] : tones[p.tone][0])}>
            {p.label}<span className={cn('ml-1 font-medium tabular-nums', on ? 'text-white/85' : 'opacity-70')}>({p.count})</span>
          </button>
        )
      })}
    </div>
  )
}

export function ListFooter({ total, page, pageSize, onPage, onPageSize }: { total: number; page: number; pageSize: number; onPage: (p: number) => void; onPageSize: (n: number) => void }) {
  if (total === 0) return null
  const pages = Math.max(1, Math.ceil(total / pageSize))
  const p = Math.min(page, pages)
  const from = (p - 1) * pageSize
  return (
    <div className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-t border-divider bg-surface px-4 py-1.5">
      <p className="text-[11px] text-text-secondary">Showing {from + 1}–{Math.min(from + pageSize, total)} of {total}</p>
      <div className="flex items-center gap-2">
        <select value={pageSize} onChange={e => { onPageSize(Number(e.target.value)); onPage(1) }} className="form-input h-7 w-24 text-[11px]">
          {PAGE_SIZE_OPTIONS.map(n => <option key={n} value={n}>{n} / page</option>)}
        </select>
        <button type="button" disabled={p <= 1} onClick={() => onPage(p - 1)} className="h-7 rounded-md border border-divider px-2.5 text-[11px] disabled:opacity-40">Prev</button>
        <span className="text-[11px] text-text-secondary">{p} / {pages}</span>
        <button type="button" disabled={p >= pages} onClick={() => onPage(p + 1)} className="h-7 rounded-md border border-divider px-2.5 text-[11px] disabled:opacity-40">Next</button>
      </div>
    </div>
  )
}
