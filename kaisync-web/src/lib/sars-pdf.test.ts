import { describe, expect, it } from 'vitest'
import { buildEmp201Pdf } from './sars-pdf'
import { letterheadFromRow } from './letterhead'
import { emp201Totals } from './sars'

describe('EMP201 PDF', () => {
  it('builds a PDF with the totals and every person, over more than one page', () => {
    const totals = emp201Totals([{ id: '1', employee_id: 'e', status: 'approved', period_start: '2026-12-01', period_end: '2026-12-31', gross_pay: 15858.2, paye_amount: 1299.07, uif_employee: 158.58, uif_employer: 158.58, sdl_amount: 0, eti_amount: 0 }])
    const people = Array.from({ length: 70 }, (_, i) => ({ name: `Person ${i} Ndlovu`, taxNumber: i % 2 ? '0123456789' : '', status: i === 3 ? 'pending' : 'approved', gross: 15858.2, paye: 1299.07, uifEmployee: 158.58, uifEmployer: 158.58, sdl: 0, eti: 0 }))
    const doc = buildEmp201Pdf({ letterhead: letterheadFromRow({ name: 'Winterstech' }, 'Winterstech'), monthLabel: 'December 2026', dueLabel: '7 Jan 2027', payeReference: '7123456789', totals, people, filing: { prn: '7123456789LC2612', paidOn: '5 Jan 2027', amount: 1616.23 } })
    expect(doc.getNumberOfPages()).toBeGreaterThan(1)
    const out = doc.output()
    expect(out.startsWith('%PDF')).toBe(true)
    expect(out).toContain('Pay to SARS')
    expect(out).toContain('R 1 616,23')
    expect(out).toContain('Person 69 Ndlovu')
    expect(out).toContain('Person 3 Ndlovu \\(pending\\)')
  })
  it('shows the company name, not the invoice footer, at the bottom', () => {
    const totals = emp201Totals([])
    const lh = letterheadFromRow({ name: 'Ironvale', legal_name: 'Ironvale Construction (Pty) Ltd', document_footer: 'Payment due within 30 days. Use the invoice number as reference.' }, 'Ironvale')
    expect(lh.footer).toContain('Payment due')
    const out = buildEmp201Pdf({ letterhead: lh, monthLabel: 'November 2026', dueLabel: '7 Dec 2026', payeReference: '', totals, people: [] }).output()
    expect(out).not.toContain('Payment due within 30 days')
    expect(out).toContain('Ironvale Construction \\(Pty\\) Ltd')
  })
})
