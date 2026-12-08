'use client'

import { ANSWER_LABEL, STATUS_TEXT, STATUS_TONE, type Answer, type FormStatus } from '@/lib/digital-forms'
import { cn } from '@/lib/utils'

/** Big tap targets for Yes / No / N/A. "No" turns red when it is a failed answer. */
export function AnswerButtons({ options, value, onChange, failOn, disabled }: {
  options: Answer[]
  value: Answer | undefined
  onChange: (a: Answer) => void
  failOn?: Answer | null
  disabled?: boolean
}) {
  return (
    <div className="flex shrink-0 gap-1">
      {options.map(o => {
        const on = value === o
        const bad = on && failOn === o
        return (
          <button key={o} type="button" disabled={disabled} onClick={() => onChange(o)}
            className={cn(
              'h-8 min-w-[42px] rounded-lg border px-2 text-[12px] font-semibold transition-colors disabled:opacity-60',
              !on && 'border-slate-300 bg-white text-slate-600',
              on && !bad && o === 'yes' && 'border-emerald-600 bg-emerald-600 text-white',
              on && !bad && o !== 'yes' && 'border-slate-700 bg-slate-700 text-white',
              bad && 'border-red-600 bg-red-600 text-white',
            )}>
            {ANSWER_LABEL[o]}
          </button>
        )
      })}
    </div>
  )
}

export function StatusPill({ status, className }: { status: FormStatus | null | undefined; className?: string }) {
  if (!status) return <span className={cn('inline-flex rounded-full bg-slate-100 px-2 py-0.5 text-[11px] font-semibold text-slate-600', className)}>Not done</span>
  return <span className={cn('inline-flex whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] font-semibold', STATUS_TONE[status], className)}>{STATUS_TEXT[status]}</span>
}

/** A labelled value that KaiSync filled in (shown with a small "auto" tag). */
export function AutoField({ label, value, auto = true }: { label: string; value: string | null | undefined; auto?: boolean }) {
  return (
    <div className="flex items-center justify-between gap-3 border-b border-slate-100 py-1.5 last:border-0">
      <span className="text-[12px] text-slate-500">{label}</span>
      <span className="flex items-center gap-1.5 text-right text-[12.5px] font-medium text-slate-900">
        {value || '—'}
        {auto && <span className="rounded bg-blue-50 px-1 text-[9.5px] font-semibold uppercase text-blue-700">auto</span>}
      </span>
    </div>
  )
}

export function Card({ title, children, className, right }: { title?: string; children: React.ReactNode; className?: string; right?: React.ReactNode }) {
  return (
    <section className={cn('rounded-xl border border-slate-200 bg-white px-3.5 py-3', className)}>
      {title && (
        <div className="mb-2 flex items-center justify-between gap-2">
          <h2 className="text-[13px] font-semibold text-slate-900">{title}</h2>
          {right}
        </div>
      )}
      {children}
    </section>
  )
}

export function PrimaryButton({ children, className, ...rest }: React.ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button type="button" {...rest}
      className={cn('h-11 w-full rounded-xl bg-[#1E3A5F] px-4 text-[14px] font-semibold text-white disabled:opacity-50', className)}>
      {children}
    </button>
  )
}

export function ErrorLine({ text }: { text: string | null }) {
  if (!text) return null
  return <p className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-[12.5px] text-red-700">{text}</p>
}
