'use client'

/** Parental leave (Van Wyk [2025] ZACC 20): what the law says, the child's date and how the parents share the leave. */
import { PARENTAL_LEAVE_NOTE } from '@/lib/leave-policy'

export const isParentalLeave = (t: string) => /^parental leave$/i.test(t.trim())

export type ParentalDetails = { childDate: string; kind: 'birth' | 'adoption' | 'surrogacy'; share: string }
export const EMPTY_PARENTAL: ParentalDetails = { childDate: '', kind: 'birth', share: '' }

/** Put in front of the reason, so HR and the leave history keep it. */
export function parentalReason(d: ParentalDetails, reason: string): string {
  const what = d.kind === 'birth' ? 'Child born' : d.kind === 'adoption' ? 'Child adopted' : 'Child born (surrogacy)'
  const parts = [d.childDate ? `${what} ${d.childDate}.` : '', d.share.trim() ? `Shared with the other parent: ${d.share.trim()}.` : '', reason.trim()]
  return parts.filter(Boolean).join(' ')
}

export function ParentalLeaveFields({ value, onChange }: { value: ParentalDetails; onChange: (v: ParentalDetails) => void }) {
  const inp = 'input'
  return (
    <div className="rounded-md border border-[#FBCFE8] px-3 py-2 space-y-2">
      <p className="text-[12px] text-text-secondary leading-snug">{PARENTAL_LEAVE_NOTE}</p>
      <div className="grid sm:grid-cols-2 gap-2">
        <label className="text-[12px] text-text-secondary">For<br />
          <select aria-label="Parental leave for" className={inp} value={value.kind} onChange={e => onChange({ ...value, kind: e.target.value as ParentalDetails['kind'] })}>
            <option value="birth">A birth</option><option value="adoption">An adoption</option><option value="surrogacy">A surrogacy</option>
          </select>
        </label>
        <label className="text-[12px] text-text-secondary">{value.kind === 'adoption' ? 'Adopted on (or expected)' : 'Born on (or expected)'}<br />
          <input type="date" aria-label="Child's date" className={inp} value={value.childDate} onChange={e => onChange({ ...value, childDate: e.target.value })} />
        </label>
      </div>
      <label className="block text-[12px] text-text-secondary">How the parents share the leave (optional)<br />
        <input aria-label="How the parents share the leave" className={inp} maxLength={120} placeholder="e.g. Other parent takes 1 month and 10 days" value={value.share} onChange={e => onChange({ ...value, share: e.target.value })} />
      </label>
    </div>
  )
}
