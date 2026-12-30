/**
 * Leave section of the report library (31 Dec 2026): balances, leave taken, liability, sick leave, unpaid leave and
 * carried days running out. Read with the person's own access (HR); the maths is in lib/leave-reports (tested).
 */
import type { SupabaseClient } from '@supabase/supabase-js'
import { count, money } from '@/lib/insights/format'
import type { TableSpec } from '@/lib/insights/table'
import { loadLeaveBalances } from '@/lib/leave-balances'
import {
  expiringCarried, groupTotals, liabilityRows, matchesOrg, takenRows,
  type BalanceIn, type LeaveOwed, type LeavePerson, type LeaveReq, type TakenRow,
} from '@/lib/leave-reports'
import type { ReportDef, ReportFilters } from './reports'

const PEOPLE = 'id, name, surname, employee_number, department, branch, is_active, employment_date, termination_date, worker_type, monthly_salary, hourly_rate, daily_rate, daily_hours, work_days_weekly, pay_by_hour, pay_basis'
const todaySA = () => new Date(Date.now() + 2 * 3600_000).toISOString().slice(0, 10)
const r2 = (n: number) => Math.round(n * 100) / 100

async function people(sb: SupabaseClient, companyId: string, f: ReportFilters) {
  const { data, error } = await sb.from('employees').select(PEOPLE).eq('company_id', companyId).order('surname').limit(5000)
  if (error) throw new Error(error.message)
  const all = ((data ?? []) as unknown as (LeavePerson & { worker_type?: string | null })[])
    .filter(p => !['contractor', 'subcontractor'].includes(String(p.worker_type ?? '').toLowerCase()))
  const options = {
    branches: [...new Set(all.map(p => p.branch).filter(Boolean) as string[])].sort(),
    departments: [...new Set(all.map(p => p.department).filter(Boolean) as string[])].sort(),
  }
  return { all, shown: all.filter(p => matchesOrg(p, f)), options }
}

async function requests(sb: SupabaseClient, companyId: string, from: string, to: string, type?: string): Promise<LeaveReq[]> {
  let q = sb.from('leave_requests').select('id, employee_id, leave_type, start_date, end_date, total_days, status, half_day_start, half_day_end, reason')
    .eq('company_id', companyId).lte('start_date', to).gte('end_date', from).order('start_date', { ascending: false }).limit(10000)
  if (type) q = q.ilike('leave_type', type)
  const { data, error } = await q
  if (error) throw new Error(error.message)
  return (data ?? []) as unknown as LeaveReq[]
}

const takenColumns: TableSpec<TakenRow>['columns'] = [
  { key: 'from', label: 'From', kind: 'day', width: 1 },
  { key: 'to', label: 'To', kind: 'day', width: 1 },
  { key: 'name', label: 'Name', width: 1.8 },
  { key: 'department', label: 'Department', width: 1.3 },
  { key: 'branch', label: 'Site', width: 1.3 },
  { key: 'type', label: 'Leave type', width: 1.3 },
  { key: 'days', label: 'Days', kind: 'days', width: 0.7 },
  { key: 'reason', label: 'Reason', width: 2 },
]
const takenNote = 'A request that runs over the start or end of the period shows all its days.'
const sum = <T,>(rows: T[], key: keyof T) => r2(rows.reduce((a, r) => a + (Number(r[key]) || 0), 0))

export const LEAVE_REPORTS: ReportDef[] = [
  {
    key: 'leave-balances',
    title: 'Leave balances',
    description: 'Each person and leave type: days for the leave year, carried over, used and left.',
    section: 'Leave', icon: 'event_available', org: true, asAt: true,
    async load(sb, id, f) {
      const [{ shown, options }, b] = await Promise.all([people(sb, id, f), loadLeaveBalances(sb, id)])
      if (b.error) throw new Error(b.error)
      const ok = new Set(shown.filter(p => p.is_active !== false).map(p => p.id))
      const byId = new Map(shown.map(p => [p.id, p]))
      type Row = { name: string; code: string; department: string; branch: string; type: string; entitled: number; carried: number; used: number; remaining: number }
      const rows: Row[] = []
      for (const [k, v] of b.balances) {
        const [pid, ...rest] = k.split('|'); const p = byId.get(pid)
        if (!p || !ok.has(pid)) continue
        const type = rest.join('|').replace(/\b\w/g, c => c.toUpperCase())
        rows.push({ name: `${p.surname ?? ''}, ${p.name ?? ''}`, code: p.employee_number ?? '', department: p.department ?? '', branch: p.branch ?? '', type, entitled: v.entitled, carried: v.carried, used: v.used, remaining: v.remaining })
      }
      rows.sort((a, c) => a.name.localeCompare(c.name) || a.type.localeCompare(c.type))
      const annual = rows.filter(r => r.type === 'Annual Leave')
      return {
        options,
        kpis: [
          { label: 'People', value: count(new Set(rows.map(r => r.name + r.code)).size) },
          { label: 'Annual leave left (days)', value: count(Math.round(sum(annual, 'remaining'))) },
          { label: 'Annual leave used (days)', value: count(Math.round(sum(annual, 'used'))) },
        ],
        tables: [{
          title: 'Leave balances',
          columns: [
            { key: 'name', label: 'Name', width: 1.8 }, { key: 'code', label: 'No.', width: 0.8 }, { key: 'department', label: 'Department', width: 1.3 },
            { key: 'type', label: 'Leave type', width: 1.4 }, { key: 'entitled', label: 'This year', kind: 'days', width: 0.8 },
            { key: 'carried', label: 'Carried', kind: 'days', width: 0.8 }, { key: 'used', label: 'Used', kind: 'days', width: 0.8 },
            { key: 'remaining', label: 'Left', kind: 'days', width: 0.8 },
          ],
          rows,
          note: 'This year = the days earned so far this leave year (all of them when leave is given at the start of the year). Left = this year + carried - used.',
        } satisfies TableSpec<Row>],
      }
    },
  },
  {
    key: 'leave-taken',
    title: 'Leave taken',
    description: 'Every approved leave request in the period: who, which type, from and to, and the days.',
    section: 'Leave', icon: 'event_note', org: true,
    async load(sb, id, f) {
      const [{ shown, options }, reqs] = await Promise.all([people(sb, id, f), requests(sb, id, f.from, f.to)])
      const rows = takenRows(shown, reqs, f.from, f.to)
      const byType = groupTotals(rows, 'type', ['days'])
      return {
        options,
        kpis: [
          { label: 'Requests', value: count(rows.length) },
          { label: 'People', value: count(new Set(rows.map(r => r.employee_id)).size) },
          { label: 'Days', value: count(Math.round(sum(rows, 'days'))) },
        ],
        tables: [
          { title: 'By leave type', columns: [{ key: 'name', label: 'Leave type', width: 2 }, { key: 'people', label: 'Requests', kind: 'count' }, { key: 'days', label: 'Days', kind: 'days' }], rows: byType },
          { title: 'Leave taken', columns: takenColumns, rows, totals: { days: sum(rows, 'days') }, note: takenNote } satisfies TableSpec<TakenRow>,
        ],
      }
    },
  },
  {
    key: 'leave-liability',
    title: 'Leave liability',
    description: 'Annual leave owed to staff today in rands: days earned so far, carried and taken, at each person\'s daily rate.',
    section: 'Leave', icon: 'account_balance', org: true, asAt: true,
    async load(sb, id, f) {
      const asAt = todaySA()
      const [{ shown, options }, o] = await Promise.all([people(sb, id, f), sb.rpc('hr_leave_liability' as never, { p_company_id: id, p_as_at: asAt } as never)])
      if (o.error) throw new Error(o.error.message)
      const owed = new Map(((o.data ?? []) as unknown as { employee_id: string; owed: LeaveOwed }[]).map(x => [x.employee_id, x.owed]))
      const rows = liabilityRows(shown, owed)
      return {
        options,
        kpis: [
          { label: 'Annual leave owed', value: money(sum(rows, 'value')) },
          { label: 'Days owed', value: count(Math.round(sum(rows, 'days'))) },
          { label: 'People', value: count(rows.length) },
        ],
        tables: [
          { title: 'By department', columns: [{ key: 'name', label: 'Department', width: 2 }, { key: 'people', label: 'People', kind: 'count' }, { key: 'days', label: 'Days owed', kind: 'days' }, { key: 'value', label: 'Value', kind: 'money' }], rows: groupTotals(rows, 'department', ['days', 'value']) },
          {
            title: 'Each person',
            columns: [
              { key: 'name', label: 'Name', width: 1.8 }, { key: 'code', label: 'No.', width: 0.8 }, { key: 'department', label: 'Department', width: 1.3 },
              { key: 'earned', label: 'Earned', kind: 'days', width: 0.8 }, { key: 'carried', label: 'Carried', kind: 'days', width: 0.8 }, { key: 'taken', label: 'Taken', kind: 'days', width: 0.8 },
              { key: 'days', label: 'Owed', kind: 'days', width: 0.8 }, { key: 'daily', label: 'Daily rate', kind: 'money', width: 1 }, { key: 'value', label: 'Value', kind: 'money', width: 1.1 },
            ],
            rows, totals: { days: sum(rows, 'days'), value: sum(rows, 'value') },
            note: 'What the company would pay for annual leave if everyone left today (the same rule as final pay; daily rate as in BCEA s35). For your books; not paid to anyone.',
          },
        ],
      }
    },
  },
  {
    key: 'sick-leave',
    title: 'Sick leave',
    description: 'Sick leave taken in the period, and how much of each person\'s 3-year sick leave is left.',
    section: 'Leave', icon: 'local_hospital', org: true,
    async load(sb, id, f) {
      const [{ shown, options }, reqs, b] = await Promise.all([people(sb, id, f), requests(sb, id, f.from, f.to, 'sick leave'), loadLeaveBalances(sb, id)])
      if (b.error) throw new Error(b.error)
      const rows = takenRows(shown, reqs, f.from, f.to)
      const nameOf = new Map(rows.map(r => [r.employee_id, r.name]))
      const per = groupTotals(rows, 'employee_id', ['days']).map(g => {
        const bal = b.balances.get(`${g.name}|sick leave`)
        return { ...g, name: nameOf.get(String(g.name)) ?? '', left: bal ? bal.remaining : null }
      }).sort((x, y) => String(x.name).localeCompare(String(y.name)))
      return {
        options,
        kpis: [{ label: 'Sick leave requests', value: count(rows.length) }, { label: 'People', value: count(per.length) }, { label: 'Days', value: count(Math.round(sum(rows, 'days'))) }],
        tables: [
          { title: 'Each person', columns: [{ key: 'name', label: 'Name', width: 2 }, { key: 'people', label: 'Times', kind: 'count' }, { key: 'days', label: 'Days in the period', kind: 'days' }, { key: 'left', label: 'Left in the 3-year cycle', kind: 'days' }], rows: per },
          { title: 'Sick leave taken', columns: takenColumns, rows, totals: { days: sum(rows, 'days') }, note: takenNote },
        ],
      }
    },
  },
  {
    key: 'unpaid-leave',
    title: 'Unpaid leave',
    description: 'Approved unpaid leave in the period (taken off pay).',
    section: 'Leave', icon: 'money_off', org: true,
    async load(sb, id, f) {
      const [{ shown, options }, reqs] = await Promise.all([people(sb, id, f), requests(sb, id, f.from, f.to, 'unpaid leave')])
      const rows = takenRows(shown, reqs, f.from, f.to)
      return {
        options,
        kpis: [{ label: 'Requests', value: count(rows.length) }, { label: 'People', value: count(new Set(rows.map(r => r.employee_id)).size) }, { label: 'Days', value: count(Math.round(sum(rows, 'days'))) }],
        tables: [{ title: 'Unpaid leave', columns: takenColumns, rows, totals: { days: sum(rows, 'days') }, note: `${takenNote} Absences without leave are in the Attendance register.` }],
      }
    },
  },
  {
    key: 'leave-carry-expiring',
    title: 'Carried leave running out',
    description: 'Days carried over from last leave year that expire in the next 60 days and are not used yet.',
    section: 'Leave', icon: 'hourglass_bottom', org: true, asAt: true,
    async load(sb, id, f) {
      const [{ shown, options }, b] = await Promise.all([people(sb, id, f), loadLeaveBalances(sb, id)])
      if (b.error) throw new Error(b.error)
      const list: BalanceIn[] = []
      for (const [k, v] of b.balances) { const [pid, ...rest] = k.split('|'); list.push({ employee_id: pid, leave_type: rest.join('|').replace(/\b\w/g, c => c.toUpperCase()), entitled: v.entitled, carried: v.carried, used: v.used, remaining: v.remaining, carriedExpiresOn: v.carriedExpiresOn }) }
      const rows = expiringCarried(shown.filter(p => p.is_active !== false), list, todaySA())
      return {
        options,
        kpis: [{ label: 'People', value: count(new Set(rows.map(r => r.employee_id)).size) }, { label: 'Carried days at risk', value: count(Math.round(sum(rows, 'carried'))) }],
        tables: [{
          title: 'Carried leave running out',
          columns: [
            { key: 'expires', label: 'Expires', kind: 'day', width: 1 }, { key: 'daysLeft', label: 'In (days)', kind: 'count', width: 0.7 },
            { key: 'name', label: 'Name', width: 1.8 }, { key: 'department', label: 'Department', width: 1.3 }, { key: 'type', label: 'Leave type', width: 1.3 },
            { key: 'carried', label: 'Carried', kind: 'days', width: 0.8 }, { key: 'remaining', label: 'Left in total', kind: 'days', width: 0.9 },
          ],
          rows,
          note: 'Leave taken uses carried days first. Carried days not taken by the date are lost (Leave settings).',
        }],
      }
    },
  },
]
