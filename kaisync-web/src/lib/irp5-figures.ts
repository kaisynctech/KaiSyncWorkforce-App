/**
 * IRP5 / IT3(a) figures from KaiSync payslips (29 Dec 2026). One function turns a payslip into SARS codes;
 * the year-end checks and the certificates (step 4) both use it, so they always agree.
 *
 * Rules:
 * - Gross pay is the sum of the payslip's earning lines. Unpaid leave / absence are deduction lines on the payslip,
 *   so salary (3601) is earnings less those (the employee was not paid that money).
 * - Allowances, claims and commission carry their own SARS code (pay items). Travel allowance (3701) also gives
 *   the PAYE'd portion for 4582.
 * - Sunday / public holiday pay is paid inside the Overtime line: that part goes to 3601, the rest to 3607.
 * - Lines typed by HR use the company's confirmed code; unconfirmed ones are listed, never guessed into a total
 *   except income, which uses the suggestion so no pay goes missing (and is listed for HR to confirm).
 * - PAYE 4102 = the payslip PAYE + typed lines confirmed as 4102 (same as the EMP201). UIF 4141 = employee + company.
 */
import { codeForCustomLine, NOT_ON_IRP5, type SarsCodeSettings } from '@/lib/sars-codes'
import { benefitCodes, parseBenefits } from '@/lib/payroll/benefits'

export type Irp5Slip = {
  id: string
  employee_id: string
  status: string
  period_start: string
  gross_pay: number | string | null
  paye_amount: number | string | null
  uif_employee: number | string | null
  uif_employer: number | string | null
  sdl_amount: number | string | null
  eti_amount: number | string | null
  earnings_breakdown?: unknown
  deductions_breakdown?: unknown
  payslip_lines?: unknown
  pay_items?: unknown
  sunday_holiday?: unknown
  benefits?: unknown
}

export type SlipFigures = {
  codes: Record<string, number>
  notOnIrp5: number
  unconfirmed: { side: 'earning' | 'deduction'; label: string; amount: number; suggested: string }[]
  problems: string[]
  noLines: boolean
}

const num = (v: unknown) => { const x = Number(v ?? 0); return Number.isFinite(x) ? x : 0 }
const r2 = (v: number) => Math.round(v * 100) / 100
const lines = (v: unknown): { label: string; amount: number }[] =>
  Array.isArray(v) ? (v as { label?: unknown; amount?: unknown }[]).map(l => ({ label: String(l?.label ?? '').trim(), amount: num(l?.amount) })) : []

type Item = { label: string; amount: number; irp5: string | null; kind: string; taxable: number; used?: boolean }
function payItems(v: unknown): Item[] {
  if (!v || typeof v !== 'object') return []
  const out: Item[] = []
  for (const k of ['allowances', 'claims', 'commission']) {
    const list = (v as Record<string, unknown>)[k]
    if (!Array.isArray(list)) continue
    for (const i of list as Record<string, unknown>[]) out.push({ label: String(i.label ?? '').trim(), amount: num(i.amount), irp5: i.irp5 ? String(i.irp5) : null, kind: String(i.kind ?? ''), taxable: num(i.taxable) })
  }
  return out
}

const SALARY = /^(regular earnings|regular hours|base salary|basic salary|salary|wages|paid leave|public holidays?\b|leave taken)/i
const LESS_SALARY = /^(absent\b|unpaid leave)/i
const NOT_IRP5_DEDUCTION = /^(union|loan deduction|meibc|miebc)/i

export function slipFigures(slip: Irp5Slip, codes: SarsCodeSettings): SlipFigures {
  const f: SlipFigures = { codes: {}, notOnIrp5: 0, unconfirmed: [], problems: [], noLines: false }
  const add = (code: string, a: number) => { if (a) f.codes[code] = r2((f.codes[code] ?? 0) + a) }
  const earnings = lines(slip.earnings_breakdown)
  const gross = num(slip.gross_pay)
  if (!Array.isArray(slip.earnings_breakdown)) {
    f.noLines = true
    if (gross) add('3601', gross)
  } else {
    const sum = r2(earnings.reduce((t, l) => t + l.amount, 0))
    if (Math.abs(sum - gross) >= 0.01) f.problems.push(`Payslip lines add up to R${sum.toFixed(2)} but gross pay is R${gross.toFixed(2)}`)
  }
  const items = payItems(slip.pay_items)
  const sh = slip.sunday_holiday && typeof slip.sunday_holiday === 'object' ? num((slip.sunday_holiday as Record<string, unknown>).total) : 0
  for (const l of earnings) {
    if (!l.amount) continue
    const item = items.find(i => !i.used && i.label === l.label && Math.abs(i.amount - l.amount) < 0.005)
    if (item) {
      item.used = true
      if (!item.irp5) { f.notOnIrp5 = r2(f.notOnIrp5 + l.amount); continue }
      add(item.irp5, l.amount)
      if (item.irp5 === '3701') add('4582', item.taxable)
      continue
    }
    if (SALARY.test(l.label)) { add('3601', l.amount); continue }
    if (/^overtime$/i.test(l.label)) { const s = Math.min(Math.max(sh, 0), l.amount); add('3601', s); add('3607', l.amount - s); continue }
    if (/^bonus$/i.test(l.label)) { add('3605', l.amount); continue }
    // Final pay (30 Dec 2026): leave paid out is an annual payment (3605); notice pay is normal income (3601).
    if (/^leave paid out\b/i.test(l.label)) { add('3605', l.amount); continue }
    if (/^notice pay\b/i.test(l.label)) { add('3601', l.amount); continue }
    // Back pay for months in this tax year is salary (3601); earlier years need a directive and are not on payslips.
    if (/^back pay\b/i.test(l.label)) { add('3601', l.amount); continue }
    if (/^incentive pay$/i.test(l.label)) { add(codes.incentive, l.amount); continue }
    if (/^refund$/i.test(l.label)) { add(codes.refund, l.amount); continue }
    if (/^commission\b/i.test(l.label)) { add('3606', l.amount); continue }
    const c = codeForCustomLine('earning', l.label, codes)
    if (!c.confirmed) f.unconfirmed.push({ side: 'earning', label: l.label, amount: l.amount, suggested: c.code })
    if (c.code === NOT_ON_IRP5) f.notOnIrp5 = r2(f.notOnIrp5 + l.amount)
    else add(c.code, l.amount)
  }
  for (const l of lines(slip.deductions_breakdown)) {
    if (!l.amount || /^(paye|uif)$/i.test(l.label)) continue
    if (LESS_SALARY.test(l.label)) { add('3601', -l.amount); continue }
    if (/^medical aid$/i.test(l.label)) { add('4005', l.amount); continue }
    if (/^pension$/i.test(l.label)) { add(codes.pension, l.amount); continue }
    if (NOT_IRP5_DEDUCTION.test(l.label)) continue
    const c = codeForCustomLine('deduction', l.label, codes)
    if (!c.confirmed) { f.unconfirmed.push({ side: 'deduction', label: l.label, amount: l.amount, suggested: c.code }); continue }
    if (c.code !== NOT_ON_IRP5) add(c.code, l.amount)
  }
  if ((f.codes['3601'] ?? 0) < 0) f.problems.push('Salary less unpaid leave is below zero')
  // Company contributions and fringe benefits (30 Dec 2026): not paid in cash, so not in gross pay; their own codes.
  for (const [code, a] of Object.entries(benefitCodes(parseBenefits(slip.benefits)))) add(code, a)
  add('4102', num(slip.paye_amount))
  add('4141', num(slip.uif_employee) + num(slip.uif_employer))
  add('4142', num(slip.sdl_amount))
  add('4118', num(slip.eti_amount))
  return f
}

export function addCodes(into: Record<string, number>, from: Record<string, number>) {
  for (const [c, a] of Object.entries(from)) into[c] = r2((into[c] ?? 0) + a)
}

/** Income codes (3601 – 3999) on a certificate, without the 4582 portion. */
export const incomeTotal = (codes: Record<string, number>) => r2(Object.entries(codes).filter(([c]) => c >= '3601' && c <= '3999').reduce((t, [, a]) => t + a, 0))
