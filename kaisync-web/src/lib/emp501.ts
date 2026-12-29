/**
 * EMP501 summary (29 Dec 2026): what HR types into the EMP501 on e@syFile / eFiling. Per month: the EMP201
 * declared (KaiSync filings or Before KaiSync), ETI and what was paid; the certificate totals; the differences
 * SARS checks (EMP201 declarations against certificates, payments against liabilities).
 */
import type { CheckFiling, OpeningEmp201 } from '@/lib/sars-checks'

export type Emp501Month = { month: string; source: 'KaiSync' | 'Before KaiSync' | 'Not declared'; paye: number; sdl: number; uif: number; eti: number; due: number; paid: number | null; prn: string; paidOn: string }
export type Emp501Cert = { name: string; number: string | null; type: string; taxable: number; nonTaxable: number; paye: number; uif: number; sdl: number; eti: number }
export type Emp501 = {
  taxYear: number
  months: Emp501Month[]
  declared: { paye: number; sdl: number; uif: number; eti: number; due: number; paid: number }
  certificates: { count: number; issued: number; irp5: number; it3a: number; taxable: number; nonTaxable: number; paye: number; uif: number; sdl: number; eti: number }
  differences: { paye: number; uif: number; sdl: number; eti: number; payments: number }
  rows: Emp501Cert[]
  complete: boolean
}

const r2 = (v: number) => Math.round(v * 100) / 100
const num = (v: unknown) => { const x = Number(v ?? 0); return Number.isFinite(x) ? x : 0 }

export function buildEmp501(o: {
  taxYear: number; today: string; firstKaisyncMonth: string | null
  filings: CheckFiling[]; opening: OpeningEmp201[]; certificates: Emp501Cert[]
}): Emp501 {
  const months: Emp501Month[] = []
  let complete = true
  for (let i = 0; i < 12; i++) {
    const m = new Date(Date.UTC(o.taxYear - 1, 2 + i, 1)).toISOString().slice(0, 7)
    if (m > o.today.slice(0, 7)) break
    const f = o.filings.find(x => x.period_start.slice(0, 7) === m)
    const e = o.opening.find(x => x.month.slice(0, 7) === m)
    if (f) months.push({ month: m, source: 'KaiSync', paye: num(f.paye), sdl: num(f.sdl), uif: num(f.uif), eti: num(f.eti), due: num(f.total_due), paid: num(f.amount_paid), prn: f.prn ?? '', paidOn: f.paid_on ?? '' })
    else if (e && (!o.firstKaisyncMonth || m < o.firstKaisyncMonth)) months.push({ month: m, source: 'Before KaiSync', paye: num(e.paye), sdl: num(e.sdl), uif: num(e.uif), eti: num(e.eti), due: r2(Math.max(0, num(e.paye) + num(e.sdl) + num(e.uif) - num(e.eti))), paid: e.paid_amount === null ? null : num(e.paid_amount), prn: e.prn ?? '', paidOn: e.paid_on ?? '' })
    else { complete = false; months.push({ month: m, source: 'Not declared', paye: 0, sdl: 0, uif: 0, eti: 0, due: 0, paid: null, prn: '', paidOn: '' }) }
  }
  const sum = (k: 'paye' | 'sdl' | 'uif' | 'eti' | 'due') => r2(months.reduce((t, m) => t + m[k], 0))
  const declared = { paye: sum('paye'), sdl: sum('sdl'), uif: sum('uif'), eti: sum('eti'), due: sum('due'), paid: r2(months.reduce((t, m) => t + (m.paid ?? 0), 0)) }
  const c = o.certificates
  const cs = (k: keyof Omit<Emp501Cert, 'name' | 'number' | 'type'>) => r2(c.reduce((t, x) => t + x[k], 0))
  const certificates = { count: c.length, issued: c.filter(x => x.number).length, irp5: c.filter(x => x.type === 'IRP5').length, it3a: c.filter(x => x.type !== 'IRP5').length, taxable: cs('taxable'), nonTaxable: cs('nonTaxable'), paye: cs('paye'), uif: cs('uif'), sdl: cs('sdl'), eti: cs('eti') }
  return {
    taxYear: o.taxYear, months, declared, certificates, rows: c, complete,
    differences: { paye: r2(declared.paye - certificates.paye), uif: r2(declared.uif - certificates.uif), sdl: r2(declared.sdl - certificates.sdl), eti: r2(declared.eti - certificates.eti), payments: r2(declared.paid - declared.due) },
  }
}
