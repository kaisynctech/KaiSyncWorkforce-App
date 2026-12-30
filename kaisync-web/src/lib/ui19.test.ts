import { describe, expect, it } from 'vitest'
import { ui19Rows, type Ui19Person } from './ui19'

const p = (o: Partial<Ui19Person>): Ui19Person => ({
  id: 'a', name: 'Ruth Anne', surname: 'du Plessis', id_number: '9001015009087', employment_date: '2020-03-01', termination_date: null,
  termination_reason: null, uif_exempt: false, worker_type: 'employee', is_active: true, daily_hours: 8, work_days_weekly: 5, pay_by_hour: false, ...o,
})

describe('UI-19 rows', () => {
  it('everyone employed in the month, from the payslips; leavers with their reason code; contractors left out', () => {
    const rows = ui19Rows([
      p({}),
      p({ id: 'b', surname: 'Botha', name: 'Katlego', termination_date: '2026-12-10', termination_reason: 6, is_active: false }),
      p({ id: 'c', surname: 'Old', termination_date: '2026-11-30', termination_reason: 6, is_active: false }),
      p({ id: 'd', surname: 'Contractor', worker_type: 'contractor' }),
      p({ id: 'e', surname: 'New', employment_date: '2027-01-05' }),
      p({ id: 'f', surname: 'Casual', uif_exempt: true, pay_by_hour: true }),
    ], [
      { employee_id: 'a', status: 'approved', gross_pay: 22000, regular_hours: 0, overtime_hours: 0, pay_basis: 'monthly' },
      { employee_id: 'b', status: 'approved', gross_pay: 17193.55, regular_hours: 56, overtime_hours: 0, pay_basis: 'monthly', payslip_lines: { extraEarnings: [{ id: 'ls:3901:t0:TEST0001:20261210', label: 'Severance', amount: 10000 }] } },
      { employee_id: 'f', status: 'approved', gross_pay: 600, regular_hours: 16, overtime_hours: 0, pay_basis: 'hourly' },
    ], '2026-12')
    expect(rows.map(r => r.surname)).toEqual(['Botha', 'Casual', 'du Plessis'])
    const ruth = rows.find(r => r.surname === 'du Plessis')!
    expect(ruth).toMatchObject({ initials: 'RA', gross: 22000, hours: 173, ended: null, reason: null, contributor: true, issues: [] })
    expect(rows.find(r => r.surname === 'Botha')).toMatchObject({ ended: '2026-12-10', reason: 6, contributor: true, hours: 56, gross: 7193.55 })
    expect(rows.find(r => r.surname === 'Casual')).toMatchObject({ contributor: false, nonContributorReason: 1, hours: 16 })
  })
})
