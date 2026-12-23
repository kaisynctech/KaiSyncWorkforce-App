/**
 * AUTO-SYNCED from kaisync-web — do not edit by hand.
 * Source: kaisync-web/src/lib/payroll/pay-items.ts
 * Regenerate: node scripts/sync-payroll-shared.mjs
 */

/**
 * Allowances, staff claims and commission on a payslip (23 Dec 2026).
 * Shared by the payslip screen and the payroll-generate edge function (synced to supabase/functions/_shared/payroll).
 *
 * Every item has the amount paid, the part PAYE is worked out on ("taxable") and its IRP5 source code. SARS
 * figures come from payroll_tax_years for the payslip's tax year (PAYE-GEN-01-G03 Guide for Employers in respect
 * of Allowances; PAYE-AE-06-G06 Guide for Codes, 2027):
 *  - Travel allowance (fixed): PAYE on 80%, or 20% when the employer is satisfied at least 80% of use is business. 3701.
 *  - Other taxable allowance (cellphone, tools …): fully taxed. 3713.
 *  - Subsistence (nights away on business): no PAYE, whatever the amount. Within the SARS daily amounts it is
 *    non-taxable (3714, into which 3705 is incorporated); above them the full amount is 3704.
 *  - Reimbursement of costs spent for the employer (receipts): not taxed, not on the IRP5.
 *  - Claims per km (own vehicle): PAYE only on the part above the SARS rate per km. 3703 when at or below the rate
 *    and no fixed travel allowance is paid, otherwise 3702. Other claims (tolls, parking, meals, parts) are
 *    reimbursements.
 *  - Commission: taxed (3606), but not UIF remuneration (Unemployment Insurance Contributions Act).
 */

export type PayItemKind = 'travel_allowance' | 'taxable_allowance' | 'subsistence' | 'reimbursement' | 'claim' | 'commission'
export type PayItemSource = 'profile' | 'payslip' | 'claim' | 'quote' | 'hr'

export type PayItem = {
  /** Within its list: allowance id, one-off id, claim id, or commission id ('q:<commission id>' / 'hr:<id>'). */
  id: string
  kind: PayItemKind
  label: string
  amount: number
  /** Part PAYE is worked out on. */
  taxable: number
  irp5: string | null
  /** How it was worked out, in plain words. */
  detail: string | null
  source: PayItemSource
  /** Claim id (claims) or commission id (commission from quotes); null otherwise. */
  claim_id?: string | null
  commission_id?: string | null
  business80?: boolean
  nights?: number
  meals?: boolean
}

export type PayItemTotals = {
  amount: number
  taxable: number
  non_taxable: number
  /** Commission (taxed, but not UIF remuneration). */
  commission: number
  allowances: number
  claims: number
}

export type PayItems = {
  allowances: PayItem[]
  claims: PayItem[]
  commission: PayItem[]
  /** Claims / commission HR left off this payslip (paid later). */
  excluded_claims: string[]
  excluded_commission: string[]
  totals: PayItemTotals
}

export type PayItemRates = {
  /** SARS rate per km for the payslip's tax year. */
  kmRate: number
  /** SARS daily subsistence: meals and incidental costs / incidental costs only. */
  mealsDay: number
  incidentalDay: number
}

/** SARS figures if payroll_tax_years has none (2026/27, from 1 March 2026). */
export const DEFAULT_PAY_ITEM_RATES: PayItemRates = { kmRate: 4.95, mealsDay: 595, incidentalDay: 184 }

const round2 = (n: number) => Math.round((Number(n) || 0) * 100) / 100
const money = (n: number) => `R${round2(n).toFixed(2)}`
const clean = (v: unknown, max = 60) => (typeof v === 'string' ? v.trim().slice(0, max) : '')

export const EMPTY_PAY_ITEMS: PayItems = {
  allowances: [], claims: [], commission: [], excluded_claims: [], excluded_commission: [],
  totals: { amount: 0, taxable: 0, non_taxable: 0, commission: 0, allowances: 0, claims: 0 },
}

// ---- Allowances -------------------------------------------------------------------------------

export function travelAllowanceItem(o: { id: string; label?: string; amount: number; business80: boolean; source: PayItemSource }): PayItem {
  const amount = round2(Math.max(0, o.amount))
  const share = o.business80 ? 0.2 : 0.8
  return {
    id: o.id, kind: 'travel_allowance', label: clean(o.label) || 'Travel allowance', amount,
    taxable: round2(amount * share), irp5: '3701', source: o.source, business80: o.business80,
    detail: `PAYE on ${o.business80 ? '20% (at least 80% business use)' : '80%'} of ${money(amount)}`,
  }
}

export function taxableAllowanceItem(o: { id: string; label: string; amount: number; source: PayItemSource }): PayItem {
  const amount = round2(Math.max(0, o.amount))
  return { id: o.id, kind: 'taxable_allowance', label: clean(o.label) || 'Allowance', amount, taxable: amount, irp5: '3713', source: o.source, detail: 'Fully taxed' }
}

export function subsistenceItem(o: { id: string; label?: string; amount: number; nights: number; meals: boolean; source: PayItemSource }, rates: PayItemRates): PayItem {
  const amount = round2(Math.max(0, o.amount))
  const nights = Math.max(0, Math.round(Number(o.nights) || 0))
  const daily = o.meals ? rates.mealsDay : rates.incidentalDay
  const deemed = round2(nights * daily)
  const within = amount <= deemed + 0.004
  return {
    id: o.id, kind: 'subsistence', label: clean(o.label) || `Subsistence – ${nights} night${nights === 1 ? '' : 's'} away`, amount,
    taxable: 0, irp5: within ? '3714' : '3704', source: o.source, nights, meals: o.meals,
    detail: within
      ? `No PAYE. Within SARS ${money(daily)} a day (${o.meals ? 'meals and incidentals' : 'incidentals only'}) × ${nights}`
      : `No PAYE. Above SARS ${money(daily)} a day × ${nights} = ${money(deemed)}, so SARS taxes the extra on assessment`,
  }
}

export function reimbursementItem(o: { id: string; label: string; amount: number; source: PayItemSource }): PayItem {
  const amount = round2(Math.max(0, o.amount))
  return { id: o.id, kind: 'reimbursement', label: clean(o.label) || 'Reimbursement', amount, taxable: 0, irp5: null, source: o.source, detail: 'Costs paid back, not taxed' }
}

// ---- Claims ------------------------------------------------------------------------------------

export type ClaimRow = {
  id: string; kind: string; claim_date: string; amount: number; km?: number | null; rate_per_km?: number | null
  vehicle?: string | null; description?: string | null; from_place?: string | null; to_place?: string | null
}

const CLAIM_LABEL: Record<string, string> = { travel: 'Travel', toll: 'Tolls', parking: 'Parking', meal: 'Meals away', parts: 'Parts bought', other: 'Other' }

export function claimItem(c: ClaimRow, rates: PayItemRates, hasTravelAllowance: boolean): PayItem {
  const amount = round2(Math.max(0, Number(c.amount) || 0))
  const km = Number(c.km) || 0
  const rate = Number(c.rate_per_km) || 0
  const base = { id: c.id, kind: 'claim' as const, amount, source: 'claim' as const, claim_id: c.id }
  if (c.kind === 'travel' && km > 0 && rate > 0 && (c.vehicle ?? 'own') !== 'company') {
    const above = Math.max(0, round2(rate - rates.kmRate))
    const taxable = Math.min(amount, round2(above * km))
    const code = taxable > 0 || hasTravelAllowance ? '3702' : '3703'
    return {
      ...base, label: `Claim: travel ${km} km`, taxable, irp5: code,
      detail: taxable > 0
        ? `${km} km × ${money(rate)}. SARS rate ${money(rates.kmRate)}: ${money(above)}/km above it is taxed`
        : `${km} km × ${money(rate)}, within the SARS rate of ${money(rates.kmRate)}${hasTravelAllowance ? ' (also has a travel allowance)' : ''}`,
    }
  }
  return { ...base, label: `Claim: ${(CLAIM_LABEL[c.kind] ?? 'Other').toLowerCase()}`, taxable: 0, irp5: null, detail: 'Costs paid back, not taxed' }
}

// ---- Commission --------------------------------------------------------------------------------

export function commissionItem(o: { id: string; label?: string; amount: number; detail?: string | null; commission_id?: string | null; source: PayItemSource }): PayItem {
  const amount = round2(Math.max(0, o.amount))
  return {
    id: o.id, kind: 'commission', label: clean(o.label) || 'Commission', amount, taxable: amount, irp5: '3606', source: o.source,
    commission_id: o.commission_id ?? null, detail: o.detail ?? 'Taxed (no UIF on commission)',
  }
}

// ---- Totals, lines and tax -----------------------------------------------------------------------

export function payItemsTotals(items: Pick<PayItems, 'allowances' | 'claims' | 'commission'>): PayItemTotals {
  const all = [...items.allowances, ...items.claims, ...items.commission]
  const amount = round2(all.reduce((s, i) => s + i.amount, 0))
  const taxable = round2(all.reduce((s, i) => s + i.taxable, 0))
  return {
    amount, taxable, non_taxable: round2(amount - taxable),
    commission: round2(items.commission.reduce((s, i) => s + i.taxable, 0)),
    allowances: round2(items.allowances.reduce((s, i) => s + i.amount, 0)),
    claims: round2(items.claims.reduce((s, i) => s + i.amount, 0)),
  }
}

export function withTotals(items: Omit<PayItems, 'totals'> & { totals?: PayItemTotals }): PayItems {
  return { ...items, totals: payItemsTotals(items) }
}

/** Extra-income line id for an item: 'pi:allowances:<id>' etc. Lines with these ids are managed here, not typed. */
export const PAY_ITEM_LINE_PREFIX = 'pi:'
export const isPayItemLine = (id: unknown) => typeof id === 'string' && id.startsWith(PAY_ITEM_LINE_PREFIX)

export type ExtraLine = { id: string; label: string; amount: number }

export function payItemLines(items: PayItems): ExtraLine[] {
  const lines: ExtraLine[] = []
  for (const [list, rows] of [['allowances', items.allowances], ['claims', items.claims], ['commission', items.commission]] as const) {
    for (const i of rows) if (i.amount > 0) lines.push({ id: `${PAY_ITEM_LINE_PREFIX}${list}:${i.id}`, label: i.label, amount: i.amount })
  }
  return lines
}

/** Extra income with this payslip's pay items in place of the old ones (typed lines are kept). */
export function mergePayItemLines(extra: ExtraLine[] | null | undefined, items: PayItems | null): ExtraLine[] {
  const typed = (extra ?? []).filter(l => !isPayItemLine(l.id))
  return items ? [...typed, ...payItemLines(items)] : typed
}

/** The parts of pay that change the tax bases. */
export function payItemTaxParts(items: PayItems | null | undefined): { nonTaxable: number; commission: number } {
  if (!items?.totals) return { nonTaxable: 0, commission: 0 }
  return { nonTaxable: round2(items.totals.non_taxable || 0), commission: round2(items.totals.commission || 0) }
}

/** PAYE is worked out on taxable pay (after unpaid leave) less what is not taxed. */
export function payeBaseWith(taxable: number, items: PayItems | null | undefined): number {
  return round2(Math.max(0, taxable - payItemTaxParts(items).nonTaxable))
}

/** UIF is worked out on the PAYE base less commission. */
export function uifBaseWith(taxable: number, items: PayItems | null | undefined): number {
  return round2(Math.max(0, payeBaseWith(taxable, items) - payItemTaxParts(items).commission))
}

// ---- Reading saved pay items safely ----------------------------------------------------------------

const KINDS: PayItemKind[] = ['travel_allowance', 'taxable_allowance', 'subsistence', 'reimbursement', 'claim', 'commission']
const SOURCES: PayItemSource[] = ['profile', 'payslip', 'claim', 'quote', 'hr']

function parseItem(raw: unknown): PayItem | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  const id = clean(r.id, 80)
  const kind = KINDS.includes(r.kind as PayItemKind) ? (r.kind as PayItemKind) : null
  const amount = round2(Number(r.amount))
  if (!id || !kind || !(amount >= 0) || amount > 10_000_000) return null
  const taxable = Math.min(amount, Math.max(0, round2(Number(r.taxable))))
  return {
    id, kind, label: clean(r.label) || 'Pay', amount, taxable: Number.isFinite(taxable) ? taxable : amount,
    irp5: typeof r.irp5 === 'string' && /^\d{4}$/.test(r.irp5) ? r.irp5 : null,
    detail: typeof r.detail === 'string' ? r.detail.slice(0, 200) : null,
    source: SOURCES.includes(r.source as PayItemSource) ? (r.source as PayItemSource) : 'payslip',
    ...(typeof r.claim_id === 'string' ? { claim_id: r.claim_id } : {}),
    ...(typeof r.commission_id === 'string' ? { commission_id: r.commission_id } : r.commission_id === null ? { commission_id: null } : {}),
    ...(typeof r.business80 === 'boolean' ? { business80: r.business80 } : {}),
    ...(Number.isFinite(Number(r.nights)) && r.nights != null ? { nights: Math.max(0, Math.round(Number(r.nights))) } : {}),
    ...(typeof r.meals === 'boolean' ? { meals: r.meals } : {}),
  }
}

export function parsePayItems(raw: unknown): PayItems | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  const list = (v: unknown) => (Array.isArray(v) ? v.map(parseItem).filter((i): i is PayItem => i !== null) : [])
  const ids = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string').slice(0, 500) : [])
  return withTotals({
    allowances: list(r.allowances), claims: list(r.claims), commission: list(r.commission),
    excluded_claims: ids(r.excluded_claims), excluded_commission: ids(r.excluded_commission),
  })
}

// ---- Building a payslip's pay items ----------------------------------------------------------------

export type ProfileAllowance = { id: string; kind: 'travel' | 'taxable'; label: string; amount: number; business_use_80: boolean }
export type CommissionDue = { commission_id: string; amount: number; label: string; detail: string }

/**
 * Pay items for a payslip: the person's allowances (from the profile), one-offs HR added on this payslip,
 * approved claims (when claims are paid with the salary) and commission due, less what HR left off.
 */
export function buildPayItems(o: {
  existing: PayItems | null
  allowances: ProfileAllowance[]
  claims: ClaimRow[]
  commissionDue: CommissionDue[]
  rates: PayItemRates
  /** Pending / approved payslips keep their items; only pending ones are rebuilt. */
}): PayItems {
  const existing = o.existing ?? EMPTY_PAY_ITEMS
  const profile = o.allowances.map(a => a.kind === 'travel'
    ? travelAllowanceItem({ id: a.id, label: a.label, amount: Number(a.amount), business80: a.business_use_80, source: 'profile' })
    : taxableAllowanceItem({ id: a.id, label: a.label, amount: Number(a.amount), source: 'profile' }))
  // One-offs added on this payslip are kept, worked out again with this year's SARS figures.
  const oneOffs = existing.allowances.filter(i => i.source === 'payslip').map(i => reworkOneOff(i, o.rates))
  const allowances = [...profile, ...oneOffs].filter(i => i.amount > 0)
  const hasTravelAllowance = allowances.some(i => i.kind === 'travel_allowance')

  const excludedClaims = new Set(existing.excluded_claims)
  const claims = o.claims.filter(c => !excludedClaims.has(c.id)).map(c => claimItem(c, o.rates, hasTravelAllowance)).filter(i => i.amount > 0)

  const excludedCommission = new Set(existing.excluded_commission)
  const fromQuotes = o.commissionDue
    .filter(c => !excludedCommission.has(c.commission_id) && c.amount > 0)
    .map(c => commissionItem({ id: `q:${c.commission_id}`, label: c.label, amount: c.amount, detail: c.detail, commission_id: c.commission_id, source: 'quote' }))
  const typedByHr = existing.commission.filter(i => i.source === 'hr').map(i => commissionItem({ id: i.id, label: i.label, amount: i.amount, detail: i.detail, source: 'hr' }))

  return withTotals({
    allowances, claims, commission: [...fromQuotes, ...typedByHr],
    // Keep only exclusions that still matter.
    excluded_claims: existing.excluded_claims.filter(id => o.claims.some(c => c.id === id)),
    excluded_commission: existing.excluded_commission.filter(id => o.commissionDue.some(c => c.commission_id === id)),
  })
}

function reworkOneOff(i: PayItem, rates: PayItemRates): PayItem {
  switch (i.kind) {
    case 'travel_allowance': return travelAllowanceItem({ id: i.id, label: i.label, amount: i.amount, business80: Boolean(i.business80), source: 'payslip' })
    case 'taxable_allowance': return taxableAllowanceItem({ id: i.id, label: i.label, amount: i.amount, source: 'payslip' })
    case 'subsistence': return subsistenceItem({ id: i.id, label: i.label, amount: i.amount, nights: i.nights ?? 0, meals: i.meals !== false, source: 'payslip' }, rates)
    default: return reimbursementItem({ id: i.id, label: i.label, amount: i.amount, source: 'payslip' })
  }
}

/** A one-off HR adds on a payslip. */
export function oneOffItem(o: { kind: 'travel_allowance' | 'taxable_allowance' | 'subsistence' | 'reimbursement'; id: string; label: string; amount: number; nights?: number; meals?: boolean; business80?: boolean }, rates: PayItemRates): PayItem {
  return reworkOneOff({ id: o.id, kind: o.kind, label: o.label, amount: o.amount, taxable: 0, irp5: null, detail: null, source: 'payslip', nights: o.nights, meals: o.meals, business80: o.business80 }, rates)
}
