import { describe, expect, it } from 'vitest'
import {
  DEFAULT_PAY_ITEM_RATES as R, buildPayItems, claimItem, commissionItem, mergePayItemLines, oneOffItem, parsePayItems,
  payeBaseWith, payItemLines, subsistenceItem, travelAllowanceItem, uifBaseWith, withTotals, isPayItemLine,
} from './pay-items'

describe('allowances (SARS PAYE-GEN-01-G03, 2026/27)', () => {
  it('travel allowance: PAYE on 80%, IRP5 3701', () => {
    const i = travelAllowanceItem({ id: 'a', amount: 3000, business80: false, source: 'profile' })
    expect(i.taxable).toBe(2400)
    expect(i.irp5).toBe('3701')
  })
  it('travel allowance with at least 80% business use: PAYE on 20%', () => {
    expect(travelAllowanceItem({ id: 'a', amount: 3000, business80: true, source: 'profile' }).taxable).toBe(600)
  })
  it('subsistence within R595 a day: no PAYE, 3714', () => {
    const i = subsistenceItem({ id: 's', amount: 1190, nights: 2, meals: true, source: 'payslip' }, R)
    expect(i.taxable).toBe(0)
    expect(i.irp5).toBe('3714')
  })
  it('subsistence above the daily amount: still no PAYE, 3704', () => {
    const i = subsistenceItem({ id: 's', amount: 500, nights: 2, meals: false, source: 'payslip' }, R) // 2 × R184 = R368
    expect(i.taxable).toBe(0)
    expect(i.irp5).toBe('3704')
  })
  it('reimbursement: not taxed, no IRP5 code', () => {
    const i = oneOffItem({ kind: 'reimbursement', id: 'r', label: 'Printer ink', amount: 250 }, R)
    expect(i.taxable).toBe(0)
    expect(i.irp5).toBeNull()
  })
})

describe('claims', () => {
  const travel = { id: 'c1', kind: 'travel', claim_date: '2026-12-08', amount: 440, km: 80, rate_per_km: 5.5, vehicle: 'own' }
  it('per km above R4.95: PAYE on the part above, 3702', () => {
    const i = claimItem(travel, R, false)
    expect(i.taxable).toBe(44) // 80 × R0.55
    expect(i.irp5).toBe('3702')
  })
  it('per km at the SARS rate: not taxed, 3703', () => {
    const i = claimItem({ ...travel, amount: 396, rate_per_km: 4.95 }, R, false)
    expect(i.taxable).toBe(0)
    expect(i.irp5).toBe('3703')
  })
  it('per km with a fixed travel allowance as well: 3702 (no PAYE when within the rate)', () => {
    const i = claimItem({ ...travel, amount: 396, rate_per_km: 4.95 }, R, true)
    expect(i.taxable).toBe(0)
    expect(i.irp5).toBe('3702')
  })
  it('tolls / parking: reimbursement, not taxed', () => {
    const i = claimItem({ id: 'c2', kind: 'parking', claim_date: '2026-12-19', amount: 60 }, R, false)
    expect(i.taxable).toBe(0)
    expect(i.irp5).toBeNull()
  })
})

describe('the mock-up payslip (Vusi Adams)', () => {
  const items = buildPayItems({
    existing: null,
    allowances: [
      { id: 'al1', kind: 'travel', label: 'Travel allowance', amount: 3000, business_use_80: false },
      { id: 'al2', kind: 'taxable', label: 'Cellphone allowance', amount: 400, business_use_80: false },
    ],
    claims: [
      { id: 'c1', kind: 'travel', claim_date: '2026-12-08', amount: 440, km: 80, rate_per_km: 5.5, vehicle: 'own' },
      { id: 'c2', kind: 'parking', claim_date: '2026-12-19', amount: 60 },
    ],
    commissionDue: [{ commission_id: 'q1', amount: 800, label: 'Commission Q-1042', detail: '10% of profit R8 000' }],
    rates: R,
  })
  it('totals', () => {
    expect(items.totals.amount).toBe(4700) // 3000 + 400 + 440 + 60 + 800
    expect(items.totals.taxable).toBe(3644) // 2400 + 400 + 44 + 800
    expect(items.totals.non_taxable).toBe(1056)
    expect(items.totals.commission).toBe(800)
    expect(items.totals.allowances).toBe(3400)
    expect(items.totals.claims).toBe(500)
  })
  it('PAYE and UIF bases', () => {
    const taxablePay = 18000 + 4700 // salary + all items, no unpaid leave
    expect(payeBaseWith(taxablePay, items)).toBe(21644)
    expect(uifBaseWith(taxablePay, items)).toBe(20844)
  })
  it('the settle trigger reads claim ids and commission ids', () => {
    expect(items.claims.map(c => c.id)).toEqual(['c1', 'c2'])
    expect(items.commission[0].commission_id).toBe('q1')
  })
  it('extra income lines replace old pay item lines and keep typed lines', () => {
    const merged = mergePayItemLines([{ id: 'x1', label: 'Typed', amount: 10 }, { id: 'pi:claims:old', label: 'Old', amount: 99 }], items)
    expect(merged[0]).toEqual({ id: 'x1', label: 'Typed', amount: 10 })
    expect(merged.filter(l => isPayItemLine(l.id)).length).toBe(5)
    expect(merged.some(l => l.id === 'pi:claims:old')).toBe(false)
    expect(payItemLines(items).reduce((s, l) => s + l.amount, 0)).toBe(4700)
  })
})

describe('rebuilding a payslip', () => {
  const existing = withTotals({
    allowances: [
      oneOffItem({ kind: 'subsistence', id: 'o1', label: '', amount: 1190, nights: 2, meals: true }, R),
      travelAllowanceItem({ id: 'old-profile', amount: 999, business80: false, source: 'profile' }),
    ],
    claims: [],
    commission: [commissionItem({ id: 'hr:1', label: 'Target bonus', amount: 1500, source: 'hr' })],
    excluded_claims: ['c2', 'gone'], excluded_commission: [],
  })
  const rebuilt = buildPayItems({
    existing, allowances: [], rates: R, commissionDue: [],
    claims: [{ id: 'c1', kind: 'toll', claim_date: '2026-12-01', amount: 30 }, { id: 'c2', kind: 'toll', claim_date: '2026-12-02', amount: 40 }],
  })
  it('keeps one-offs and HR commission, drops removed profile allowances', () => {
    expect(rebuilt.allowances.map(a => a.id)).toEqual(['o1'])
    expect(rebuilt.commission.map(c => c.id)).toEqual(['hr:1'])
  })
  it('leaves off claims HR excluded, and forgets exclusions for claims that are gone', () => {
    expect(rebuilt.claims.map(c => c.id)).toEqual(['c1'])
    expect(rebuilt.excluded_claims).toEqual(['c2'])
  })
})

describe('reading saved pay items', () => {
  it('ignores bad data and caps the taxed part at the amount', () => {
    const p = parsePayItems({ allowances: [{ id: 'a', kind: 'taxable_allowance', label: 'X', amount: 100, taxable: 500, irp5: '3713', source: 'profile' }, { kind: 'nope' }], claims: 'x' })
    expect(p?.allowances.length).toBe(1)
    expect(p?.allowances[0].taxable).toBe(100)
    expect(p?.claims).toEqual([])
    expect(p?.totals.amount).toBe(100)
  })
  it('nothing saved: no change to the tax bases', () => {
    expect(payeBaseWith(12000, null)).toBe(12000)
    expect(uifBaseWith(12000, parsePayItems(null))).toBe(12000)
  })
})
