'use client'

/**
 * Payroll settings › SARS year-end details: what SARS needs about the company on every IRP5 / IT3(a) file
 * (e@syFile employer record, codes 2010–2082). Saved with the other payroll settings (29 Dec 2026).
 */
import { sarsDetailsIssues, type SarsDetails } from '@/lib/sars-codes'
import { SIC7_CODES, sic7Description } from '@/lib/sars-sic7'

const FIELDS: { key: keyof SarsDetails; label: string; max: number; width?: number; placeholder?: string; inputMode?: 'tel' | 'email' | 'numeric' }[] = [
  { key: 'trading_name', label: 'Trading name (as registered with SARS)', max: 90 },
  { key: 'contact_first_name', label: 'Contact person: first name', max: 50 },
  { key: 'contact_surname', label: 'Contact person: surname', max: 50 },
  { key: 'contact_phone', label: 'Contact person: phone', max: 15, width: 160, inputMode: 'tel' },
  { key: 'contact_email', label: 'Contact person: email (optional)', max: 70, inputMode: 'email' },
  { key: 'unit_number', label: 'Unit number (optional)', max: 8, width: 90 },
  { key: 'complex', label: 'Complex / building (optional)', max: 26 },
  { key: 'street_number', label: 'Street number (optional)', max: 8, width: 90 },
  { key: 'street', label: 'Street / farm name', max: 26 },
  { key: 'suburb', label: 'Suburb / district', max: 33 },
  { key: 'city', label: 'City / town', max: 21 },
  { key: 'postal_code', label: 'Postal code', max: 4, width: 70, inputMode: 'numeric' },
]

export function SarsDetailsCard({ value, onChange }: { value: SarsDetails; onChange: (next: SarsDetails) => void }) {
  const set = (k: keyof SarsDetails, v: string) => onChange({ ...value, [k]: v })
  const issues = sarsDetailsIssues(value, '')
  const sicName = sic7Description(value.sic7)
  return (
    <div className="card p-4">
      <p className="section-label mb-1">SARS YEAR-END DETAILS</p>
      <p className="text-[12px] text-text-secondary mb-2">
        Needed on the IRP5 / IT3(a) file for SARS e@syFile. The business address is where the company operates.
      </p>
      <div className="grid grid-cols-[1fr_auto] items-center gap-3 py-1.5 border-b border-divider">
        <label htmlFor="sars-sic7" className="text-sm text-text-primary">Industry (SIC7 code)</label>
        <div className="flex flex-col items-end gap-0.5">
          <input
            id="sars-sic7" list="sars-sic7-list" inputMode="numeric" maxLength={5}
            value={value.sic7} onChange={e => set('sic7', e.target.value.replace(/\D/g, '').slice(0, 5))}
            placeholder="Type a word or code" className="dark-entry text-sm" style={{ width: 160 }}
          />
          <datalist id="sars-sic7-list">
            {SIC7_CODES.map(([c, d]) => <option key={c} value={c}>{d}</option>)}
          </datalist>
          <span className="text-[11px] text-text-secondary max-w-[260px] text-right">
            {value.sic7 ? (sicName ?? 'Not a SARS SIC7 code') : 'Type a code, or pick from the list'}
          </span>
        </div>
      </div>
      {FIELDS.map(f => (
        <div key={f.key} className="grid grid-cols-[1fr_auto] items-center gap-3 py-1.5 border-b border-divider last:border-0">
          <label htmlFor={`sars-${f.key}`} className="text-sm text-text-primary">{f.label}</label>
          <input
            id={`sars-${f.key}`} type="text" maxLength={f.max} inputMode={f.inputMode}
            value={value[f.key]} placeholder={f.placeholder}
            onChange={e => set(f.key, f.key === 'postal_code' ? e.target.value.replace(/\D/g, '') : e.target.value)}
            className="dark-entry text-sm" style={{ width: f.width ?? 220 }}
          />
        </div>
      ))}
      <p className={`text-[12px] mt-2 ${issues.length ? 'text-[#92400E]' : 'text-[#166534]'}`}>
        {issues.length ? `Still needed for the SARS file: ${issues.join(', ')}.` : 'Complete for the SARS file.'}
      </p>
    </div>
  )
}
