'use client'

/** Platform admin: who pays through PayFast, who is in trial, who owes and who is read-only. */

import { useCallback, useEffect, useState } from 'react'
import { createClient } from '@/lib/supabase/client'

type Row = {
  id: string; name: string; billing_enabled: boolean; locked_at: string | null; lock_reason?: string | null; subscription_status: string | null
  cancel_requested_at?: string | null; cancel_at?: string | null; cancel_data_choice?: 'delete' | 'archive' | null; cancel_reason?: string | null
  ended_at?: string | null; delete_after?: string | null
  trial_ends_at: string | null; monthly_charge: number | null; has_card: boolean; owing: number; oldest_due: string | null; last_paid_at: string | null
}

const money = (n: number | null | undefined) => `R ${Number(n ?? 0).toLocaleString('en-ZA', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
const day = (d: string | null) => (d ? new Date(d.length <= 10 ? `${d}T12:00:00` : d).toLocaleDateString('en-ZA', { day: 'numeric', month: 'short', year: 'numeric' }) : '—')

export function PlatformBillingPanel() {
  const [rows, setRows] = useState<Row[]>([])
  const [busy, setBusy] = useState<string | null>(null)
  const [err, setErr] = useState<string | null>(null)

  const load = useCallback(async () => {
    const { data, error } = await createClient().rpc('platform_billing_overview')
    if (error) { setErr(error.message); return }
    setRows((data ?? []) as Row[])
  }, [])
  useEffect(() => { void load() }, [load])

  async function set(id: string, enabled: boolean | null, unlock = false) {
    setBusy(id)
    const { error } = await createClient().rpc('platform_set_company_billing', { p_company_id: id, p_enabled: enabled, p_unlock: unlock })
    if (error) setErr(error.message)
    await load()
    setBusy(null)
  }

  return (
    <div className="px-4 py-3 border-b border-divider">
      <p className="text-[14px] font-semibold text-text-primary">PayFast billing</p>
      <p className="text-[12px] text-text-secondary mb-2">
        Companies with automatic billing get a monthly bill after their trial; saved cards are charged, others get a “Pay now” email, and 7 days late makes the account read-only.
      </p>
      {err && <p className="text-[12.5px] text-error mb-2">{err}</p>}
      <div className="overflow-x-auto">
        <table className="w-full text-[12.5px]">
          <thead className="text-text-secondary">
            <tr className="text-left">
              <th className="py-1.5 pr-3 font-medium">Company</th>
              <th className="py-1.5 pr-3 font-medium">Automatic billing</th>
              <th className="py-1.5 pr-3 font-medium">Status</th>
              <th className="py-1.5 pr-3 font-medium">Card</th>
              <th className="py-1.5 pr-3 font-medium text-right">Monthly</th>
              <th className="py-1.5 pr-3 font-medium text-right">Owing</th>
              <th className="py-1.5 pr-3 font-medium">Last paid</th>
              <th className="py-1.5 font-medium"></th>
            </tr>
          </thead>
          <tbody>
            {rows.map(r => (
              <tr key={r.id} className="border-t border-divider">
                <td className="py-1.5 pr-3">{r.name}</td>
                <td className="py-1.5 pr-3">
                  <button type="button" disabled={busy === r.id} onClick={() => set(r.id, !r.billing_enabled)}
                    className={`h-7 px-2.5 rounded-md border text-[12px] font-medium ${r.billing_enabled ? 'bg-emerald-50 border-emerald-300 text-emerald-800' : 'border-border text-text-secondary'}`}>
                    {r.billing_enabled ? 'On' : 'Off (billed by hand)'}
                  </button>
                </td>
                <td className="py-1.5 pr-3">
                  {r.cancel_requested_at ? (
                    <span className="text-amber-800 font-medium">
                      {r.ended_at ? `Ended ${day(r.cancel_at ?? null)}` : `Cancelled · ends ${day(r.cancel_at ?? null)}`}
                      <span className="block text-[11px] text-text-secondary font-normal">
                        {r.cancel_data_choice === 'archive' ? 'Archive 2 years' : 'Delete after 90 days'}{r.cancel_reason ? ` · “${r.cancel_reason}”` : ''}
                      </span>
                    </span>
                  ) : r.locked_at ? <span className="text-error font-medium">Read-only since {day(r.locked_at)}</span>
                    : r.subscription_status === 'trialing' ? `Trial until ${day(r.trial_ends_at)}` : (r.subscription_status ?? '—')}
                </td>
                <td className="py-1.5 pr-3">{r.has_card ? 'Saved' : '—'}</td>
                <td className="py-1.5 pr-3 text-right tabular-nums">{money(r.monthly_charge)}</td>
                <td className={`py-1.5 pr-3 text-right tabular-nums ${r.owing > 0 ? 'text-error font-medium' : ''}`}>{r.owing > 0 ? money(r.owing) : '—'}</td>
                <td className="py-1.5 pr-3">{day(r.last_paid_at)}</td>
                <td className="py-1.5">
                  {r.locked_at && r.lock_reason !== 'Subscription cancelled' && (
                    <button type="button" disabled={busy === r.id} onClick={() => set(r.id, null, true)}
                      className="h-7 px-2.5 rounded-md border border-border text-[12px] font-medium">Lift read-only</button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <DeletionList rows={rows} />
    </div>
  )
}

/** Cancelled companies whose data may be deleted (or soon). Deleting is done by hand, after checking. */
function DeletionList({ rows }: { rows: Row[] }) {
  const today = new Date().toISOString().slice(0, 10)
  const soon = new Date(Date.now() + 30 * 86_400_000).toISOString().slice(0, 10)
  const due = rows.filter(r => r.delete_after && r.delete_after <= soon).sort((a, b) => (a.delete_after ?? '').localeCompare(b.delete_after ?? ''))
  if (!due.length) return null
  return (
    <div className="mt-3">
      <p className="text-[13px] font-semibold text-text-primary">Due for deletion</p>
      <p className="text-[12px] text-text-secondary mb-1.5">Cancelled companies whose data may be deleted now or within 30 days. Nothing is deleted automatically.</p>
      <table className="w-full text-[12.5px]">
        <thead className="text-text-secondary">
          <tr className="text-left">
            <th className="py-1.5 pr-3 font-medium">Company</th>
            <th className="py-1.5 pr-3 font-medium">Access ended</th>
            <th className="py-1.5 pr-3 font-medium">Their choice</th>
            <th className="py-1.5 pr-3 font-medium">Delete from</th>
          </tr>
        </thead>
        <tbody>
          {due.map(r => (
            <tr key={r.id} className="border-t border-divider">
              <td className="py-1.5 pr-3">{r.name}</td>
              <td className="py-1.5 pr-3">{day(r.cancel_at ?? null)}</td>
              <td className="py-1.5 pr-3">{r.cancel_data_choice === 'archive' ? 'Archive 2 years' : 'Delete after 90 days'}</td>
              <td className={`py-1.5 pr-3 ${(r.delete_after ?? '') <= today ? 'text-error font-medium' : ''}`}>{day(r.delete_after ?? null)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}
