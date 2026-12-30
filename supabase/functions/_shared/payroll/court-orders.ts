/**
 * AUTO-SYNCED from kaisync-web — do not edit by hand.
 * Source: kaisync-web/src/lib/payroll/court-orders.ts
 * Regenerate: node scripts/sync-payroll-shared.mjs
 */

/**
 * Court orders and other orders to deduct from pay (31 Dec 2026). Shared by the payslip screen and the payroll-generate
 * edge function (synced to supabase/functions/_shared/payroll).
 *
 * - garnishee: emoluments attachment order, Magistrates' Courts Act s65J. All of them together may not be more than 25%
 *   of the person's basic salary (s65J(2)(b)(ii), Courts of Law Amendment Act 7 of 2017); the employer may keep a
 *   commission of up to 5% of what it deducts, taken from what is paid to the creditor (s65J(10)).
 * - maintenance: attachment of emoluments, Maintenance Act s28.
 * - sars: third-party appointment by SARS (Tax Administration Act s179).
 * - other: any other order HR must carry out.
 * They are deductions after tax: they do not change gross pay, PAYE or UIF, and are not on the IRP5.
 *
 * On a payslip each order is an extra deduction line with id "co:<order id>". The amount is the monthly instalment,
 * or what is still owed when that is less. What has been paid is worked out from approved and paid payslips, so
 * nothing has to be kept up to date by hand. A line HR changed on the payslip is kept; lines the app put there follow
 * the order (courtOrderAuto keeps what the app put on the payslip).
 */

export type CourtOrderKind = 'garnishee' | 'maintenance' | 'sars' | 'other'
export type CourtOrderRow = {
  id: string
  kind: string
  payee: string
  reference: string | null
  monthly_amount: number | string
  total_owed: number | string | null
  paid_before: number | string | null
  commission_percent: number | string | null
  starts_on: string
  ends_on: string | null
}
type Line = { id: string; label: string; amount: number }

export const COURT_ORDER_LINE_PREFIX = 'co:'
export const GARNISHEE_LIMIT_PERCENT = 25
export const GARNISHEE_COMMISSION_MAX = 5

const r2 = (n: number) => Math.round(n * 100) / 100
const num = (v: unknown) => { const n = Number(v); return Number.isFinite(n) ? n : 0 }

export const COURT_ORDER_KIND_LABEL: Record<CourtOrderKind, string> = {
  garnishee: 'Garnishee order',
  maintenance: 'Maintenance order',
  sars: 'SARS deduction order',
  other: 'Court order',
}

export const isCourtOrderLine = (id: unknown): id is string => typeof id === 'string' && id.startsWith(COURT_ORDER_LINE_PREFIX)
export const courtOrderLineId = (orderId: string) => `${COURT_ORDER_LINE_PREFIX}${orderId}`
export const orderIdOfLine = (lineId: string) => lineId.slice(COURT_ORDER_LINE_PREFIX.length)

function kindOf(k: string): CourtOrderKind {
  return (['garnishee', 'maintenance', 'sars', 'other'] as const).includes(k as CourtOrderKind) ? k as CourtOrderKind : 'other'
}

/** The line's name on the payslip, e.g. "Garnishee order – ABC Attorneys (ref 123/2026)". */
export function courtOrderLabel(o: Pick<CourtOrderRow, 'kind' | 'payee' | 'reference'>): string {
  const ref = (o.reference ?? '').trim()
  return `${COURT_ORDER_KIND_LABEL[kindOf(o.kind)]} – ${o.payee.trim()}${ref ? ` (ref ${ref})` : ''}`.slice(0, 120)
}

/** What each order has had deducted on approved and paid payslips (pass only those), by order id. */
export function paidByOrder(slips: readonly { payslip_lines?: unknown }[]): Record<string, number> {
  const paid: Record<string, number> = {}
  for (const s of slips) {
    const lines = (s.payslip_lines as { extraDeductions?: unknown } | null)?.extraDeductions
    if (!Array.isArray(lines)) continue
    for (const l of lines as { id?: unknown; amount?: unknown }[]) {
      if (!isCourtOrderLine(l?.id)) continue
      const id = orderIdOfLine(l.id)
      paid[id] = r2((paid[id] ?? 0) + Math.max(0, num(l.amount)))
    }
  }
  return paid
}

/** Still owed on an order (null: no total, e.g. maintenance that runs until it ends). */
export function owedOn(o: CourtOrderRow, paid: number): number | null {
  if (o.total_owed == null || o.total_owed === '') return null
  return r2(Math.max(0, num(o.total_owed) - num(o.paid_before) - Math.max(0, paid)))
}

/** The deduction lines for the orders running in the period. */
export function courtOrderLinesFor(orders: readonly CourtOrderRow[], paid: Record<string, number>, periodStart: string, periodEnd: string): Line[] {
  const lines: Line[] = []
  for (const o of orders) {
    if (o.starts_on > periodEnd || (o.ends_on && o.ends_on < periodStart)) continue
    const owed = owedOn(o, paid[o.id] ?? 0)
    const amount = r2(owed == null ? num(o.monthly_amount) : Math.min(num(o.monthly_amount), owed))
    if (amount > 0) lines.push({ id: courtOrderLineId(o.id), label: courtOrderLabel(o), amount })
  }
  return lines
}

function linesOf(raw: unknown): Line[] {
  if (!Array.isArray(raw)) return []
  return (raw as Record<string, unknown>[])
    .filter(l => l && typeof l === 'object' && String(l.label ?? '').trim())
    .map(l => ({ id: typeof l.id === 'string' && l.id ? l.id : crypto.randomUUID(), label: String(l.label).trim(), amount: r2(Math.max(0, num(l.amount))) }))
}

function autoOf(raw: Record<string, unknown>): Record<string, number> {
  const a = raw.courtOrderAuto
  if (!a || typeof a !== 'object' || Array.isArray(a)) return {}
  const out: Record<string, number> = {}
  for (const [k, v] of Object.entries(a as Record<string, unknown>)) if (Number.isFinite(Number(v))) out[k] = r2(Number(v))
  return out
}

/**
 * Puts the orders' lines on a payslip's saved lines. A line the app put there (its amount is what courtOrderAuto says)
 * follows the order: it changes, or goes when the order ended or is paid off. A line HR changed stays as it is.
 */
export function withCourtOrders(raw: Record<string, unknown>, fresh: readonly Line[]): Record<string, unknown> {
  const existing = linesOf(raw.extraDeductions)
  const auto = autoOf(raw)
  const freshBy = new Map(fresh.map(l => [l.id, l]))
  const nextAuto: Record<string, number> = {}
  const out: Line[] = []
  for (const l of existing) {
    if (!isCourtOrderLine(l.id)) { out.push(l); continue }
    const byApp = auto[l.id] === undefined || Math.abs(auto[l.id] - l.amount) < 0.005
    const f = freshBy.get(l.id)
    freshBy.delete(l.id)
    if (!byApp) { out.push(l); if (f) nextAuto[l.id] = auto[l.id] ?? f.amount; continue }
    if (f) { out.push({ ...l, label: f.label, amount: f.amount }); nextAuto[l.id] = f.amount }
  }
  for (const f of freshBy.values()) { out.push({ ...f }); nextAuto[f.id] = f.amount }
  const had = existing.some(l => isCourtOrderLine(l.id)) || Object.keys(auto).length > 0
  if (!had && fresh.length === 0) return raw
  return { ...raw, extraDeductions: out, courtOrderAuto: nextAuto }
}

/** A new month starts from the orders, not from last month's amounts. */
export function withoutCourtOrderLines(raw: Record<string, unknown>): Record<string, unknown> {
  const rest = { ...raw }
  delete rest.courtOrderAuto
  return { ...rest, extraDeductions: linesOf(raw.extraDeductions).filter(l => !isCourtOrderLine(l.id)) }
}

/** True when the saved lines have court order lines (so they must be looked at again even if no order runs now). */
export function hasCourtOrderLines(raw: Record<string, unknown> | null | undefined): boolean {
  return Boolean(raw && (linesOf(raw.extraDeductions).some(l => isCourtOrderLine(l.id)) || Object.keys(autoOf(raw)).length > 0))
}

/** Garnishee orders on a payslip against the 25% limit of basic salary. */
export function garnisheeShare(lines: readonly Line[], orders: readonly Pick<CourtOrderRow, 'id' | 'kind'>[], basic: number) {
  const garnishee = new Set(orders.filter(o => kindOf(o.kind) === 'garnishee').map(o => courtOrderLineId(o.id)))
  const total = r2(lines.filter(l => garnishee.has(l.id)).reduce((t, l) => t + l.amount, 0))
  const limit = r2(Math.max(0, basic) * GARNISHEE_LIMIT_PERCENT / 100)
  return { total, limit, over: total > limit + 0.004, percent: basic > 0 ? r2(total / basic * 100) : 0 }
}

/** What to pay the creditor for an amount deducted: less the employer's commission on garnishee orders (max 5%). */
export function payOverFor(o: Pick<CourtOrderRow, 'kind' | 'commission_percent'>, deducted: number) {
  const pct = kindOf(o.kind) === 'garnishee' ? Math.min(GARNISHEE_COMMISSION_MAX, Math.max(0, num(o.commission_percent))) : 0
  const commission = r2(Math.max(0, deducted) * pct / 100)
  return { commission, payOver: r2(Math.max(0, deducted) - commission) }
}
