import { describe, expect, it } from 'vitest'
import {
  courtOrderLinesFor, garnisheeShare, hasCourtOrderLines, owedOn, paidByOrder, payOverFor, withCourtOrders, withoutCourtOrderLines,
  type CourtOrderRow,
} from './court-orders'

const order = (o: Partial<CourtOrderRow>): CourtOrderRow => ({
  id: 'g1', kind: 'garnishee', payee: 'ABC Attorneys', reference: '123/2026', monthly_amount: 1500, total_owed: 10000,
  paid_before: 0, commission_percent: 5, starts_on: '2026-01-01', ends_on: null, ...o,
})

describe('court orders', () => {
  it('a line for each order running in the month, never more than what is still owed', () => {
    const orders = [order({}), order({ id: 'm1', kind: 'maintenance', payee: 'Thandi M', reference: null, monthly_amount: 2000, total_owed: null, commission_percent: null })]
    const lines = courtOrderLinesFor(orders, { g1: 9000 }, '2026-12-01', '2026-12-31')
    expect(lines).toEqual([
      { id: 'co:g1', label: 'Garnishee order – ABC Attorneys (ref 123/2026)', amount: 1000 },
      { id: 'co:m1', label: 'Maintenance order – Thandi M', amount: 2000 },
    ])
    expect(courtOrderLinesFor(orders, { g1: 10000 }, '2026-12-01', '2026-12-31').map(l => l.id)).toEqual(['co:m1'])
    expect(courtOrderLinesFor([order({ starts_on: '2027-01-01' })], {}, '2026-12-01', '2026-12-31')).toEqual([])
    expect(courtOrderLinesFor([order({ ends_on: '2026-11-30' })], {}, '2026-12-01', '2026-12-31')).toEqual([])
  })
  it('works out what was paid from payslips, and what was paid before KaiSync', () => {
    const paid = paidByOrder([
      { payslip_lines: { extraDeductions: [{ id: 'co:g1', amount: 1500 }, { id: 'emp-union', amount: 45 }] } },
      { payslip_lines: { extraDeductions: [{ id: 'co:g1', amount: 1500 }] } },
      { payslip_lines: null },
    ])
    expect(paid).toEqual({ g1: 3000 })
    expect(owedOn(order({ paid_before: 2000 }), 3000)).toBe(5000)
    expect(owedOn(order({ total_owed: null }), 3000)).toBeNull()
  })
  it('lines the app put there follow the order; a line HR changed stays', () => {
    const fresh = courtOrderLinesFor([order({})], {}, '2026-12-01', '2026-12-31')
    const a = withCourtOrders({ extraDeductions: [{ id: 'emp-union', label: 'Union', amount: 45 }] }, fresh)
    expect(a.extraDeductions).toEqual([{ id: 'emp-union', label: 'Union', amount: 45 }, fresh[0]])
    expect(a.courtOrderAuto).toEqual({ 'co:g1': 1500 })
    // The order's instalment changes: the app's line follows.
    const b = withCourtOrders(a, courtOrderLinesFor([order({ monthly_amount: 1200 })], {}, '2026-12-01', '2026-12-31'))
    expect((b.extraDeductions as { amount: number }[])[1].amount).toBe(1200)
    // HR typed R800 on the payslip: it stays even when the order changes.
    const typed = { ...b, extraDeductions: [(b.extraDeductions as object[])[0], { id: 'co:g1', label: 'x', amount: 800 }] }
    const c = withCourtOrders(typed, courtOrderLinesFor([order({ monthly_amount: 1300 })], {}, '2026-12-01', '2026-12-31'))
    expect((c.extraDeductions as { amount: number }[])[1].amount).toBe(800)
    // The order is deleted: the app's line goes.
    const d = withCourtOrders(b, [])
    expect((d.extraDeductions as { id: string }[]).map(l => l.id)).toEqual(['emp-union'])
    expect(hasCourtOrderLines(d)).toBe(false)
    // Nothing to do for someone without orders.
    const plain = { extraDeductions: [] }
    expect(withCourtOrders(plain, [])).toBe(plain)
  })
  it('a new month starts again from the orders', () => {
    const a = withCourtOrders({ extraDeductions: [] }, [{ id: 'co:g1', label: 'G', amount: 1500 }])
    const n = withoutCourtOrderLines(a)
    expect(n.extraDeductions).toEqual([])
    expect(n.courtOrderAuto).toBeUndefined()
  })
  it('garnishee orders against 25% of basic salary; commission at most 5% and only on garnishee orders', () => {
    const orders = [order({}), order({ id: 'g2' }), order({ id: 'm1', kind: 'maintenance' })]
    const lines = [{ id: 'co:g1', label: 'a', amount: 1500 }, { id: 'co:g2', label: 'b', amount: 1000 }, { id: 'co:m1', label: 'c', amount: 3000 }]
    expect(garnisheeShare(lines, orders, 10000)).toEqual({ total: 2500, limit: 2500, over: false, percent: 25 })
    expect(garnisheeShare(lines, orders, 9000).over).toBe(true)
    expect(payOverFor(order({}), 1500)).toEqual({ commission: 75, payOver: 1425 })
    expect(payOverFor(order({ commission_percent: 9 }), 1000)).toEqual({ commission: 50, payOver: 950 })
    expect(payOverFor(order({ kind: 'maintenance' }), 1000)).toEqual({ commission: 0, payOver: 1000 })
  })
})
