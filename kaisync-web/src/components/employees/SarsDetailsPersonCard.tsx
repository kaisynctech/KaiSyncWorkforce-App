'use client'

/**
 * A person's SARS details for the IRP5 (29 Dec 2026): ID type and number, passport country, date of birth,
 * income tax number and the home address in SARS's parts. HR (or above) saves; the database allows only that.
 * Used on the employee profile and from the year-end checks.
 */
import { useCallback, useEffect, useState } from 'react'
import { createClient } from '@/lib/supabase/client'
import { SARS_COUNTRIES } from '@/lib/sars-countries'
import { birthFromId, validTaxNumber } from '@/lib/sars-checks'
import { ID_TYPES, RES_LIMITS, effectiveIdType, sarsPersonIssues, suggestAddress, type ResAddress, type SarsPersonFields } from '@/lib/sars-person'

type Row = SarsPersonFields & { name: string; surname: string; tax_number: string | null; date_of_birth: string | null; termination_date: string | null; employment_date: string | null }
type Form = ResAddress & { id_type: string; id_number: string; passport_country: string; tax_number: string; date_of_birth: string; termination_date: string }
const COLS = 'name, surname, termination_date, employment_date, id_number, id_type, passport_country, tax_number, date_of_birth, address, res_unit, res_complex, res_street_number, res_street, res_suburb, res_city, res_postal_code, res_country'
const str = (v: unknown) => (v === null || v === undefined ? '' : String(v))
const todayIso = () => new Date().toISOString().slice(0, 10)
const ADDRESS_FIELDS: [keyof ResAddress, string][] = [['res_unit', 'Unit'], ['res_complex', 'Complex'], ['res_street_number', 'Street no.'], ['res_street', 'Street / farm'], ['res_suburb', 'Suburb'], ['res_city', 'City / town'], ['res_postal_code', 'Postal code']]

export function SarsDetailsPersonCard({ employeeId, onSaved, title = true }: { employeeId: string; onSaved?: () => void; title?: boolean }) {
  const [row, setRow] = useState<Row | null>(null)
  const [form, setForm] = useState<Form | null>(null)
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)
  const [busy, setBusy] = useState(false)

  const load = useCallback(async () => {
    const { data, error } = await createClient().from('employees').select(COLS).eq('id', employeeId).maybeSingle()
    if (error || !data) { setMsg({ ok: false, text: error?.message ?? 'Person not found.' }); return }
    const r = data as unknown as Row
    setRow(r)
    setForm({
      id_type: str(r.id_type), id_number: str(r.id_number), passport_country: str(r.passport_country), tax_number: str(r.tax_number), date_of_birth: str(r.date_of_birth), termination_date: str(r.termination_date),
      res_unit: str(r.res_unit), res_complex: str(r.res_complex), res_street_number: str(r.res_street_number), res_street: str(r.res_street),
      res_suburb: str(r.res_suburb), res_city: str(r.res_city), res_postal_code: str(r.res_postal_code), res_country: str(r.res_country) || 'ZA',
    })
  }, [employeeId])
  useEffect(() => { void load() }, [load]) // eslint-disable-line react-hooks/set-state-in-effect

  if (!form || !row) return <div className="text-[12.5px] text-text-secondary">{msg?.text ?? 'Loading…'}</div>

  const preview: SarsPersonFields = { ...form, address: row.address, id_type: form.id_type || null }
  const issues = sarsPersonIssues(preview)
  const type = effectiveIdType(preview)
  const idNumber = form.id_number.replace(/\s+/g, '')
  const dobFromId = type === 'sa_id' ? birthFromId(idNumber, todayIso()) : null
  const tax = form.tax_number.replace(/\D/g, '')
  const set = (k: keyof Form, v: string) => setForm(f => (f ? { ...f, [k]: v } : f))

  function suggest() {
    const s = suggestAddress(row?.address)
    setForm(f => (f ? { ...f, ...Object.fromEntries(Object.entries(s).filter(([, v]) => v)) } : f))
    setMsg({ ok: true, text: 'Filled in from the one-line address. Check every part, then save.' })
  }

  async function save() {
    if (!form) return
    if (form.termination_date && row?.employment_date && form.termination_date < row.employment_date) { setMsg({ ok: false, text: 'The leaving date is before the start date.' }); return }
    setBusy(true); setMsg(null)
    const clean = (v: string) => v.trim() || null
    const { error } = await createClient().from('employees').update({
      id_type: clean(form.id_type), id_number: clean(form.id_number.replace(/\s+/g, '')), passport_country: form.id_type === 'passport' ? clean(form.passport_country) : null,
      tax_number: clean(form.tax_number.replace(/\D/g, '')), date_of_birth: clean(form.date_of_birth), termination_date: clean(form.termination_date),
      res_unit: clean(form.res_unit), res_complex: clean(form.res_complex), res_street_number: clean(form.res_street_number), res_street: clean(form.res_street),
      res_suburb: clean(form.res_suburb), res_city: clean(form.res_city), res_postal_code: clean(form.res_postal_code), res_country: clean(form.res_country) ?? 'ZA',
    } as never).eq('id', employeeId)
    setBusy(false)
    if (error) { setMsg({ ok: false, text: /permission|policy|denied/i.test(error.message) ? 'Only HR or the owner can change SARS details.' : error.message }); return }
    setMsg({ ok: true, text: 'SARS details saved.' })
    await load()
    onSaved?.()
  }

  const inp = 'h-8 rounded-md border border-border bg-surface px-2 text-[12.5px] w-full'
  const lab = 'text-[11.5px] text-text-secondary'
  return (
    <div>
      {title && <p className="text-[13px] font-semibold text-text-primary mb-1">SARS details for the IRP5 · {row.name} {row.surname}</p>}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
        <label><span className={lab}>ID type</span>
          <select aria-label="ID type" className={inp} value={form.id_type} onChange={e => set('id_type', e.target.value)}>
            <option value="">{type === 'sa_id' && !form.id_type ? 'SA ID (from the number)' : 'Choose…'}</option>
            {ID_TYPES.map(([v, n]) => <option key={v} value={v}>{n}</option>)}
          </select>
        </label>
        <label><span className={lab}>{type === 'passport' ? 'Passport number' : type === 'asylum' ? 'Permit number' : 'ID number'}</span>
          <input aria-label="ID or passport number" className={inp} value={form.id_number} maxLength={18} onChange={e => set('id_number', e.target.value)} />
        </label>
        {(form.id_type === 'passport') && (
          <label className="col-span-2"><span className={lab}>Passport country</span>
            <select aria-label="Passport country" className={inp} value={form.passport_country} onChange={e => set('passport_country', e.target.value)}>
              <option value="">Choose…</option>
              {SARS_COUNTRIES.map(([n, , c3]) => <option key={c3} value={c3}>{n}</option>)}
            </select>
          </label>
        )}
        <label><span className={lab}>Date of birth{dobFromId ? ` (ID: ${dobFromId})` : ''}</span>
          <input aria-label="Date of birth" type="date" className={inp} value={form.date_of_birth} onChange={e => set('date_of_birth', e.target.value)} />
        </label>
        <label><span className={lab}>Income tax number</span>
          <input aria-label="Income tax number" inputMode="numeric" className={inp} value={form.tax_number} maxLength={12} onChange={e => set('tax_number', e.target.value)} />
          {tax && !validTaxNumber(tax) && <span className="text-[11px] text-[#92400E]">Does not pass the SARS check: please check it.</span>}
        </label>
        <label><span className={lab}>Left on (last day, if they left)</span>
          <input aria-label="Left on" type="date" className={inp} value={form.termination_date} min={row.employment_date ?? undefined} onChange={e => set('termination_date', e.target.value)} />
        </label>
      </div>
      <div className="flex flex-wrap items-center gap-2 mt-2">
        <p className="text-[12px] font-semibold text-text-primary">Home address</p>
        {row.address && <span className="text-[11.5px] text-text-secondary">On file: &quot;{row.address}&quot;</span>}
        {row.address && <button type="button" onClick={suggest} className="text-[12px] text-primary underline">Suggest from this address</button>}
      </div>
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 mt-1">
        {ADDRESS_FIELDS.map(([k, n]) => (
          <label key={k}><span className={lab}>{n}</span>
            <input aria-label={n} className={inp} value={form[k]} maxLength={RES_LIMITS[k]} inputMode={k === 'res_postal_code' ? 'numeric' : undefined} onChange={e => set(k, e.target.value)} />
          </label>
        ))}
        <label><span className={lab}>Country</span>
          <select aria-label="Address country" className={inp} value={form.res_country} onChange={e => set('res_country', e.target.value)}>
            {SARS_COUNTRIES.filter((c, i, l) => l.findIndex(x => x[1] === c[1]) === i).map(([n, c2]) => <option key={c2} value={c2}>{n}</option>)}
          </select>
        </label>
      </div>
      {issues.length > 0 && <ul className="text-[12px] text-[#991B1B] list-disc pl-4 mt-2">{issues.map(i => <li key={i.text}>{i.text}</li>)}</ul>}
      <div className="flex items-center gap-3 mt-2">
        <button type="button" disabled={busy} onClick={() => void save()} className="h-8 px-3 rounded-md bg-primary text-white text-[12.5px] disabled:opacity-50">{busy ? 'Saving…' : 'Save SARS details'}</button>
        {msg && <span className={`text-[12.5px] ${msg.ok ? 'text-[#166534]' : 'text-[#991B1B]'}`}>{msg.text}</span>}
      </div>
    </div>
  )
}
