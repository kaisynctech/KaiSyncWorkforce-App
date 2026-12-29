'use client'

/**
 * Payroll › SARS › SARS codes on payslips (29 Dec 2026): which IRP5 code each payslip line goes under.
 * Standard lines have fixed codes; the company picks the retirement fund type, what "Incentive pay" and "Refund"
 * are, and a code for every custom line name HR typed on payslips this tax year. Saved with Payroll settings.
 */
import { useCallback, useEffect, useMemo, useState } from 'react'
import { createClient } from '@/lib/supabase/client'
import { loadPayrollSettings, savePayrollSettings } from '@/lib/payroll-settings'
import { isPayItemLine } from '@/lib/payroll/pay-items'
import {
  codeForCustomLine, codeLabel, DEDUCTION_CODE_CHOICES, INCOME_CODE_CHOICES, lineKey, NOT_ON_IRP5,
  RETIREMENT_FUND_CHOICES, standardLines, type SarsCodeSettings,
} from '@/lib/sars-codes'
import type { PayrollSettings } from '@/types/database'

type Custom = { side: 'earning' | 'deduction'; key: string; label: string; count: number; total: number }

const AUTO_DEDUCTION = (id: unknown) => typeof id === 'string' && (id.startsWith('emp-') || id.startsWith('meibc-'))

export function SarsCodesCard({ companyId, taxYear, onSaved }: { companyId: string; taxYear: number; onSaved?: () => void }) {
  const [settings, setSettings] = useState<PayrollSettings | null>(null)
  const [codes, setCodes] = useState<SarsCodeSettings | null>(null)
  const [custom, setCustom] = useState<Custom[]>([])
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)
  const [dirty, setDirty] = useState(false)

  const load = useCallback(async () => {
    setLoading(true); setMsg(null)
    const supabase = createClient()
    const start = `${taxYear - 1}-03-01`
    const end = `${taxYear}-02-${String(new Date(Date.UTC(taxYear, 2, 0)).getUTCDate()).padStart(2, '0')}`
    const res = await loadPayrollSettings(supabase, companyId)
    if (!res.ok) { setMsg({ ok: false, text: res.message }); setLoading(false); return }
    setSettings(res.settings); setCodes(res.settings.sars_codes); setDirty(false)
    const found = new Map<string, Custom>()
    for (let from = 0; ; from += 1000) {
      const { data, error } = await supabase.from('payment_approvals').select('payslip_lines')
        .eq('company_id', companyId).neq('status', 'rejected').gte('period_start', start).lte('period_start', end)
        .order('id').range(from, from + 999)
      if (error) { setMsg({ ok: false, text: error.message }); break }
      for (const row of (data ?? []) as { payslip_lines: unknown }[]) {
        const lines = row.payslip_lines && typeof row.payslip_lines === 'object' ? row.payslip_lines as Record<string, unknown> : null
        if (!lines) continue
        for (const [side, list] of [['earning', lines.extraEarnings], ['deduction', lines.extraDeductions]] as const) {
          if (!Array.isArray(list)) continue
          for (const l of list as { id?: unknown; label?: unknown; amount?: unknown }[]) {
            if (side === 'earning' && isPayItemLine(l.id)) continue
            if (side === 'deduction' && AUTO_DEDUCTION(l.id)) continue
            const label = String(l.label ?? '').trim()
            const key = lineKey(label)
            if (!key) continue
            const id = `${side}:${key}`
            const cur = found.get(id) ?? { side, key, label, count: 0, total: 0 }
            cur.count += 1; cur.total += Number(l.amount) || 0
            found.set(id, cur)
          }
        }
      }
      if ((data ?? []).length < 1000) break
    }
    setCustom([...found.values()].sort((a, b) => a.side.localeCompare(b.side) || a.label.localeCompare(b.label)))
    setLoading(false)
  }, [companyId, taxYear])

  useEffect(() => { void load() }, [load]) // eslint-disable-line react-hooks/set-state-in-effect

  const std = useMemo(() => (codes ? standardLines(codes) : []), [codes])

  if (loading) return <section className="card px-3 py-2.5"><p className="section-label">SARS CODES ON PAYSLIPS</p><p className="text-[12.5px] text-text-secondary">Loading…</p></section>
  if (!codes || !settings) return <section className="card px-3 py-2.5"><p className="section-label">SARS CODES ON PAYSLIPS</p><p className="text-[12.5px] text-[#991B1B]">{msg?.text ?? 'Could not load.'}</p></section>

  const setChoice = (k: 'pension' | 'incentive' | 'refund', v: string) => { setCodes({ ...codes, [k]: v }); setDirty(true) }
  const setCustomCode = (c: Custom, v: string) => {
    const field = c.side === 'earning' ? 'earnings' : 'deductions'
    setCodes({ ...codes, [field]: { ...codes[field], [c.key]: v } }); setDirty(true)
  }
  const unconfirmed = custom.filter(c => !codeForCustomLine(c.side, c.label, codes).confirmed)

  async function save(confirmAll: boolean) {
    if (!codes || !settings) return
    let next = codes
    if (confirmAll) {
      const earnings = { ...codes.earnings }, deductions = { ...codes.deductions }
      for (const c of unconfirmed) (c.side === 'earning' ? earnings : deductions)[c.key] = codeForCustomLine(c.side, c.label, codes).code
      next = { ...codes, earnings, deductions }
    }
    setBusy(true); setMsg(null)
    const supabase = createClient()
    // Save on top of the latest settings, so nothing else on Payroll settings is changed.
    const latest = await loadPayrollSettings(supabase, companyId)
    if (!latest.ok) { setBusy(false); setMsg({ ok: false, text: latest.message }); return }
    const res = await savePayrollSettings(supabase, companyId, { ...latest.settings, sars_codes: next })
    setBusy(false)
    if (!res.ok) { setMsg({ ok: false, text: /denied/i.test(res.message) ? 'Only the company owner can change payroll settings.' : res.message }); return }
    setCodes(next); setDirty(false); setMsg({ ok: true, text: 'SARS codes saved.' }); onSaved?.()
  }

  const th = 'text-left px-2 py-1.5 text-[11.5px] font-semibold text-text-primary bg-primary/10 whitespace-nowrap'
  const td = 'px-2 py-1.5 text-[12.5px] border-b border-divider align-top'
  const sel = 'h-7 rounded-md border border-border bg-surface px-1 text-[12px] max-w-[230px]'
  const money = (n: number) => `R ${n.toLocaleString('en-ZA', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
  const sideName = (s: string) => (s === 'earning' ? 'Income' : s === 'deduction' ? 'Deduction' : 'Tax')

  return (
    <section className="card px-3 py-2.5">
      <p className="section-label mb-1">SARS CODES ON PAYSLIPS</p>
      <p className="text-[12px] text-text-secondary mb-2">Where each payslip line goes on the IRP5 / IT3(a). Standard lines are set by SARS rules; pick the ones marked &ldquo;Your choice&rdquo;.</p>
      <div className="overflow-x-auto">
        <table className="w-full border-collapse">
          <thead><tr><th className={th}>Payslip line</th><th className={th}>Type</th><th className={th}>SARS code</th><th className={th}>Note</th></tr></thead>
          <tbody>
            {std.map(l => (
              <tr key={l.key}>
                <td className={td}>{l.label}</td>
                <td className={`${td} text-text-secondary`}>{sideName(l.side)}</td>
                <td className={td}>
                  {l.choice ? (
                    <select aria-label={`SARS code for ${l.label}`} className={sel} value={l.code} onChange={e => setChoice(l.choice!, e.target.value)}>
                      {(l.choice === 'pension' ? RETIREMENT_FUND_CHOICES : INCOME_CODE_CHOICES).map(([c, n]) => <option key={c} value={c}>{n}</option>)}
                    </select>
                  ) : <span className={l.code === NOT_ON_IRP5 ? 'text-text-secondary' : ''}>{codeLabel(l.code)}</span>}
                </td>
                <td className={`${td} text-text-secondary text-[11.5px]`}>{l.note}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <p className="section-label mt-3 mb-1">LINES TYPED ON PAYSLIPS · TAX YEAR {taxYear}</p>
      {custom.length === 0 ? (
        <p className="text-[12.5px] text-text-secondary">No typed lines on payslips this tax year.</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full border-collapse">
            <thead><tr><th className={th}>Line name</th><th className={th}>Type</th><th className={`${th} text-right`}>Payslips</th><th className={`${th} text-right`}>Total</th><th className={th}>SARS code</th><th className={th}>Status</th></tr></thead>
            <tbody>
              {custom.map(c => {
                const cur = codeForCustomLine(c.side, c.label, codes)
                return (
                  <tr key={`${c.side}:${c.key}`}>
                    <td className={td}>{c.label}</td>
                    <td className={`${td} text-text-secondary`}>{sideName(c.side)}</td>
                    <td className={`${td} text-right`}>{c.count}</td>
                    <td className={`${td} text-right whitespace-nowrap`}>{money(c.total)}</td>
                    <td className={td}>
                      <select aria-label={`SARS code for ${c.label}`} className={sel} value={cur.code} onChange={e => setCustomCode(c, e.target.value)}>
                        {(c.side === 'earning' ? INCOME_CODE_CHOICES : DEDUCTION_CODE_CHOICES).map(([code, n]) => <option key={code} value={code}>{n}</option>)}
                      </select>
                    </td>
                    <td className={`${td} text-[11.5px] ${cur.confirmed ? 'text-[#166534]' : 'text-[#92400E]'}`}>{cur.confirmed ? 'Set' : 'Suggested: check it'}</td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}
      <div className="flex flex-wrap items-center gap-2 mt-2">
        <button type="button" disabled={busy || !dirty} onClick={() => void save(false)} className="btn-primary h-8 px-3 text-[12.5px] disabled:opacity-50">{busy ? 'Saving…' : 'Save SARS codes'}</button>
        {unconfirmed.length > 0 && (
          <button type="button" disabled={busy} onClick={() => void save(true)} className="btn-secondary h-8 px-3 text-[12.5px]">Accept {unconfirmed.length} suggested and save</button>
        )}
        {msg && <span className={`text-[12px] ${msg.ok ? 'text-[#166534]' : 'text-[#991B1B]'}`}>{msg.text}</span>}
      </div>
    </section>
  )
}
