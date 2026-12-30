'use client'

/**
 * Certificate of service (BCEA s42) for someone with a last day (31 Dec 2026). HR checks the details, then downloads
 * the PDF on the company letterhead. Nothing is saved; the PDF is made from the person's record each time.
 */
import { useState } from 'react'
import { createClient } from '@/lib/supabase/client'
import { companyLetterhead } from '@/lib/letterhead'
import { UIF_END_REASONS } from '@/lib/employment-end'
import { buildCertificateOfServicePdf, type PayPer } from '@/lib/certificate-of-service'

type Person = {
  id: string; company_id: string; name: string | null; surname: string | null; id_number: string | null; position: string | null
  employment_date: string | null; termination_date: string | null; termination_reason: number | null
  monthly_salary: number | null; hourly_rate: number | null; daily_rate: number | null; pay_by_hour: boolean | null; pay_basis: string | null
}
type Form = { job: string; sector: string; pay: string; per: PayPer; withReason: boolean; reason: string; other: string; signedBy: string; designation: string }

const todayIso = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Africa/Johannesburg' })
const num = (s: string) => { const n = Number(String(s).replace(/\s/g, '').replace(',', '.')); return Number.isFinite(n) ? n : NaN }

export function CertificateOfService({ employeeId }: { employeeId: string }) {
  const [p, setP] = useState<Person | null>(null)
  const [f, setF] = useState<Form | null>(null)
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<string | null>(null)

  async function open() {
    setMsg(null); setBusy(true)
    const supabase = createClient()
    const { data } = await supabase.from('employees')
      .select('id, company_id, name, surname, id_number, position, employment_date, termination_date, termination_reason, monthly_salary, hourly_rate, daily_rate, pay_by_hour, pay_basis')
      .eq('id', employeeId).maybeSingle()
    const person = data as unknown as Person | null
    let signer = '', designation = ''
    const { data: auth } = await supabase.auth.getUser()
    if (person && auth.user) {
      const { data: me } = await supabase.from('employees').select('name, surname, position').eq('user_id', auth.user.id).eq('company_id', person.company_id).maybeSingle()
      const m = me as { name?: string | null; surname?: string | null; position?: string | null } | null
      signer = `${m?.name ?? ''} ${m?.surname ?? ''}`.trim(); designation = m?.position ?? ''
    }
    setBusy(false)
    if (!person) { setMsg('Could not load this person.'); return }
    const basis = String(person.pay_basis ?? '').toLowerCase()
    const per: PayPer = person.pay_by_hour ? (basis.includes('day') ? 'day' : 'hour') : 'month'
    const pay = per === 'day' ? person.daily_rate : per === 'hour' ? person.hourly_rate : person.monthly_salary
    const reason = UIF_END_REASONS.find(([c]) => c === person.termination_reason)?.[1] ?? ''
    setP(person)
    setF({ job: person.position ?? '', sector: '', pay: pay ? String(pay) : '', per, withReason: false, reason, other: '', signedBy: signer, designation })
  }

  async function download() {
    if (!p || !f) return
    if (!p.employment_date || !p.termination_date) { setMsg('The start date and last day are needed: set them on the profile first.'); return }
    if (!f.job.trim()) { setMsg('Type the job title or the work they did.'); return }
    if (!(num(f.pay) > 0)) { setMsg('Type their pay on the last day.'); return }
    if (f.withReason && !f.reason.trim()) { setMsg('Type the reason, or untick the box.'); return }
    if (!f.signedBy.trim()) { setMsg('Type who signs the certificate.'); return }
    setBusy(true); setMsg(null)
    const lh = await companyLetterhead(createClient(), p.company_id)
    const doc = buildCertificateOfServicePdf(lh, {
      employeeName: `${p.name ?? ''} ${p.surname ?? ''}`.trim(), idNumber: p.id_number?.trim() || null,
      employerName: lh.legalName || lh.name, employerAddress: lh.address, sector: f.sector.trim() || null,
      started: p.employment_date, ended: p.termination_date, job: f.job.trim(), pay: num(f.pay), per: f.per,
      reason: f.withReason ? f.reason.trim() : null, other: f.other.trim() || null,
      signedBy: f.signedBy.trim(), designation: f.designation.trim() || null, issued: todayIso(),
    })
    doc.save(`Certificate of service - ${p.name ?? ''} ${p.surname ?? ''}.pdf`.replace(/\s+/g, ' '))
    setBusy(false)
  }

  const inp = 'h-8 rounded-md border border-border bg-surface px-2 text-[12.5px]'
  const lab = 'text-[12px] text-text-secondary'
  if (!f) {
    return (
      <div>
        <button type="button" disabled={busy} onClick={() => void open()} className="h-8 px-3 rounded-md border border-border text-[12.5px] disabled:opacity-50">{busy ? 'Loading…' : 'Certificate of service'}</button>
        {msg && <p className="text-[12.5px] text-[#991B1B]">{msg}</p>}
      </div>
    )
  }
  return (
    <div className="border-l-2 border-l-primary pl-3 space-y-2">
      <p className="text-[13px] font-semibold text-text-primary">Certificate of service</p>
      <p className="text-[12px] text-text-secondary">Everyone who leaves is entitled to one (BCEA section 42). Check the details, then download it and give it to them.</p>
      <div className="flex flex-wrap gap-2 items-end">
        <label className={lab}>Job title or work done<br /><input aria-label="Job title" className={`${inp} w-64`} maxLength={120} value={f.job} onChange={e => setF({ ...f, job: e.target.value })} /></label>
        <label className={lab}>Pay on the last day (R)<br /><input aria-label="Pay on the last day" className={`${inp} w-32`} inputMode="decimal" value={f.pay} onChange={e => setF({ ...f, pay: e.target.value })} /></label>
        <label className={lab}>Per<br />
          <select aria-label="Pay per" className={inp} value={f.per} onChange={e => setF({ ...f, per: e.target.value as PayPer })}>
            <option value="hour">hour</option><option value="day">day</option><option value="week">week</option><option value="fortnight">fortnight</option><option value="month">month</option><option value="year">year</option>
          </select>
        </label>
      </div>
      <label className={`${lab} block`}>Bargaining council or sectoral determination that covers the business (if any)<br /><input aria-label="Bargaining council or sector" className={`${inp} w-full max-w-md`} maxLength={150} placeholder="e.g. MEIBC" value={f.sector} onChange={e => setF({ ...f, sector: e.target.value })} /></label>
      <label className="flex items-center gap-2 text-[12.5px]"><input type="checkbox" checked={f.withReason} onChange={e => setF({ ...f, withReason: e.target.checked })} /> The employee asked for the reason for leaving to be on it</label>
      {f.withReason && <label className={`${lab} block`}>Reason<br /><input aria-label="Reason for leaving" className={`${inp} w-full max-w-md`} maxLength={150} value={f.reason} onChange={e => setF({ ...f, reason: e.target.value })} /></label>}
      <label className={`${lab} block`}>Other information, e.g. training received (optional)<br /><input aria-label="Other information" className={`${inp} w-full max-w-md`} maxLength={300} value={f.other} onChange={e => setF({ ...f, other: e.target.value })} /></label>
      <div className="flex flex-wrap gap-2 items-end">
        <label className={lab}>Signed by<br /><input aria-label="Signed by" className={`${inp} w-52`} maxLength={80} value={f.signedBy} onChange={e => setF({ ...f, signedBy: e.target.value })} /></label>
        <label className={lab}>Their position<br /><input aria-label="Signer position" className={`${inp} w-44`} maxLength={60} value={f.designation} onChange={e => setF({ ...f, designation: e.target.value })} /></label>
      </div>
      {msg && <p className="text-[12.5px] text-[#991B1B]">{msg}</p>}
      <div className="flex gap-2">
        <button type="button" disabled={busy} onClick={() => void download()} className="h-8 px-3 rounded-md bg-primary text-white text-[12.5px] disabled:opacity-50">{busy ? 'Making…' : 'Download PDF'}</button>
        <button type="button" onClick={() => setF(null)} className="h-8 px-3 rounded-md text-[12.5px]">Close</button>
      </div>
    </div>
  )
}
