/**
 * Salary history rows (29 Dec 2026): what the person was paid from which date, and the change from the row before.
 * Rows are written by the database whenever pay rates change; HR can only correct the date and the note.
 */
export type SalaryRow = {
  id: string; effective_date: string; created_at: string; kind: 'baseline' | 'start' | 'change'
  monthly_salary: number; hourly_rate: number; daily_rate: number; pay_by_hour: boolean | null; pay_basis: string | null
  changed_by_name: string | null; note: string | null
}
export type SalaryView = SalaryRow & { pay: string; amount: number; change: string | null }

const R = (v: number) => `R${v.toLocaleString('en-ZA', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`

/** The rate that counts for the person: hourly or daily when paid by the hour/day, else the monthly salary. */
export function payOf(r: Pick<SalaryRow, 'monthly_salary' | 'hourly_rate' | 'daily_rate' | 'pay_by_hour' | 'pay_basis'>): { amount: number; unit: string } {
  if (r.pay_by_hour) return r.pay_basis === 'daily' ? { amount: Number(r.daily_rate) || 0, unit: 'day' } : { amount: Number(r.hourly_rate) || 0, unit: 'hour' }
  return { amount: Number(r.monthly_salary) || 0, unit: 'month' }
}

/** Newest first, each with the change from the row before it (same pay unit only). */
export function salaryViews(rows: SalaryRow[]): SalaryView[] {
  // The baseline / starting row is the pay before any recorded change, so it always comes first, even when a later
  // change is back-dated to before the day history started.
  const first = (r: SalaryRow) => (r.kind === 'change' ? 1 : 0)
  const asc = [...rows].sort((a, b) => first(a) - first(b) || a.effective_date.localeCompare(b.effective_date) || a.created_at.localeCompare(b.created_at))
  const out: SalaryView[] = asc.map((r, i) => {
    const p = payOf(r)
    let change: string | null = null
    if (i > 0) {
      const q = payOf(asc[i - 1])
      if (q.unit !== p.unit) change = `Now paid per ${p.unit} (was ${R(q.amount)} / ${q.unit})`
      else if (p.amount !== q.amount) {
        const d = p.amount - q.amount
        change = `${d > 0 ? '+' : '−'}${R(Math.abs(d))}${q.amount > 0 ? ` (${d > 0 ? '+' : '−'}${(Math.abs(d) / q.amount * 100).toFixed(1)}%)` : ''}`
      }
    }
    return { ...r, pay: `${R(p.amount)} / ${p.unit}`, amount: p.amount, change }
  })
  return out.reverse()
}
