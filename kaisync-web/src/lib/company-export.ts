/**
 * "Download all my data": one Excel workbook, a tab per area (employees, payslips, attendance, leave, money,
 * jobs and so on), read with the signed-in owner's own access. Passwords, PINs, login codes and other
 * technical fields are left out. Names replace internal ids (employee, client, contractor).
 * Files and photos are not included (they stay downloadable from their own pages).
 */

import type { SupabaseClient } from '@supabase/supabase-js'

type Row = Record<string, unknown>
type Col = { key: string; label: string; kind?: 'date' | 'datetime' | 'time' | 'bool' | 'json' | 'money' }
type Sheet = {
  name: string
  table: string
  columns: Col[]
  /** Extra columns that turn ids into names. */
  people?: { idKey: string; label: string }[]
  client?: string
  contractor?: string
  order?: string
}

const SA = 'Africa/Johannesburg'

const SHEETS: Sheet[] = [
  {
    name: 'Employees', table: 'employees', order: 'name',
    columns: [
      { key: 'employee_number', label: 'Employee number' }, { key: 'name', label: 'First name' }, { key: 'surname', label: 'Surname' },
      { key: 'id_number', label: 'ID / passport number' }, { key: 'date_of_birth', label: 'Date of birth', kind: 'date' },
      { key: 'email', label: 'Email' }, { key: 'phone', label: 'Phone' }, { key: 'address', label: 'Address' },
      { key: 'position', label: 'Position' }, { key: 'department', label: 'Department' }, { key: 'branch', label: 'Branch' },
      { key: 'employment_type_label', label: 'Employment type' }, { key: 'employment_date', label: 'Start date', kind: 'date' },
      { key: 'termination_date', label: 'End date', kind: 'date' }, { key: 'is_active', label: 'Active', kind: 'bool' },
      { key: 'access_level', label: 'App access' }, { key: 'pay_basis', label: 'Pay basis' },
      { key: 'monthly_salary', label: 'Monthly salary', kind: 'money' }, { key: 'hourly_rate', label: 'Hourly rate', kind: 'money' },
      { key: 'daily_rate', label: 'Daily rate', kind: 'money' }, { key: 'overtime_rate', label: 'Overtime rate', kind: 'money' },
      { key: 'tax_number', label: 'Tax number' }, { key: 'paye_reference', label: 'PAYE reference' },
      { key: 'bank_name', label: 'Bank' }, { key: 'bank_account', label: 'Bank account' }, { key: 'bank_branch_code', label: 'Branch code' },
      { key: 'account_type', label: 'Account type' }, { key: 'medical_aid_member_number', label: 'Medical aid number' },
      { key: 'pension_fund_number', label: 'Pension fund number' }, { key: 'paid_leave_balance', label: 'Annual leave balance' },
      { key: 'sick_leave_balance', label: 'Sick leave balance' },
    ],
  },
  {
    name: 'Payslips', table: 'payment_approvals', order: 'period_start',
    people: [{ idKey: 'employee_id', label: 'Employee' }],
    columns: [
      { key: 'period_start', label: 'Period from', kind: 'date' }, { key: 'period_end', label: 'Period to', kind: 'date' },
      { key: 'status', label: 'Status' }, { key: 'working_days', label: 'Working days' }, { key: 'regular_hours', label: 'Normal hours' },
      { key: 'overtime_hours', label: 'Overtime hours' }, { key: 'leave_days', label: 'Leave days' }, { key: 'absent_days', label: 'Absent days' },
      { key: 'regular_pay', label: 'Normal pay', kind: 'money' }, { key: 'overtime_pay', label: 'Overtime pay', kind: 'money' },
      { key: 'bonus_amount', label: 'Bonus', kind: 'money' }, { key: 'gross_pay', label: 'Gross pay', kind: 'money' },
      { key: 'deductions', label: 'Deductions', kind: 'money' }, { key: 'net_pay', label: 'Net pay', kind: 'money' },
      { key: 'earnings_breakdown', label: 'Earnings detail', kind: 'json' }, { key: 'deductions_breakdown', label: 'Deductions detail', kind: 'json' },
      { key: 'approved_at', label: 'Approved', kind: 'datetime' }, { key: 'paid_at', label: 'Paid', kind: 'datetime' }, { key: 'notes', label: 'Notes' },
    ],
  },
  {
    name: 'Attendance', table: 'time_punches', order: 'date_time',
    people: [{ idKey: 'employee_id', label: 'Employee' }],
    columns: [
      { key: 'type', label: 'In / out' }, { key: 'date_time', label: 'Date', kind: 'date' }, { key: '__time', label: 'Time', kind: 'time' },
      { key: 'address', label: 'Place' }, { key: 'latitude', label: 'Latitude' }, { key: 'longitude', label: 'Longitude' },
      { key: 'notes', label: 'Notes' }, { key: 'punched_by_manager_id', label: 'Added by HR', kind: 'bool' },
    ],
  },
  {
    name: 'Leave', table: 'leave_requests', order: 'start_date',
    people: [{ idKey: 'employee_id', label: 'Employee' }],
    columns: [
      { key: 'leave_type', label: 'Leave type' }, { key: 'start_date', label: 'From', kind: 'date' }, { key: 'end_date', label: 'To', kind: 'date' },
      { key: 'total_days', label: 'Days' }, { key: 'status', label: 'Status' }, { key: 'reason', label: 'Reason' },
      { key: 'decision_note', label: 'HR note' }, { key: 'decided_at', label: 'Decided', kind: 'datetime' }, { key: 'created_at', label: 'Asked', kind: 'datetime' },
    ],
  },
  {
    name: 'Absences', table: 'daily_absences', order: 'date',
    people: [{ idKey: 'employee_id', label: 'Employee' }],
    columns: [{ key: 'date', label: 'Date', kind: 'date' }, { key: 'reason', label: 'Reason' }, { key: 'note', label: 'Note' }],
  },
  {
    name: 'Staff claims', table: 'staff_claims', order: 'claim_date',
    people: [{ idKey: 'employee_id', label: 'Employee' }],
    columns: [
      { key: 'kind', label: 'Kind' }, { key: 'claim_date', label: 'Date', kind: 'date' }, { key: 'description', label: 'Description' },
      { key: 'from_place', label: 'From' }, { key: 'to_place', label: 'To' }, { key: 'km', label: 'Km' },
      { key: 'amount', label: 'Amount', kind: 'money' }, { key: 'status', label: 'Status' }, { key: 'paid_at', label: 'Paid', kind: 'datetime' },
    ],
  },
  {
    name: 'Clients', table: 'clients', order: 'name',
    columns: [
      { key: 'name', label: 'Name' }, { key: 'legal_name', label: 'Legal name' }, { key: 'type', label: 'Type' },
      { key: 'account_number', label: 'Account number' }, { key: 'contact_person', label: 'Contact person' }, { key: 'email', label: 'Email' },
      { key: 'phone', label: 'Phone' }, { key: 'mobile', label: 'Mobile' }, { key: 'address', label: 'Address' },
      { key: 'billing_address', label: 'Billing address' }, { key: 'vat_number', label: 'VAT number' }, { key: 'company_number', label: 'Company number' },
      { key: 'payment_terms_days', label: 'Payment terms (days)' }, { key: 'credit_limit', label: 'Credit limit', kind: 'money' },
      { key: 'currency', label: 'Currency' }, { key: 'notes', label: 'Notes' },
    ],
  },
  {
    name: 'Contractors & suppliers', table: 'contractors', order: 'name',
    columns: [
      { key: 'name', label: 'Name' }, { key: 'partner_kind', label: 'Kind' }, { key: 'registration_number', label: 'Registration number' },
      { key: 'contact_person', label: 'Contact person' }, { key: 'email', label: 'Email' }, { key: 'phone', label: 'Phone' },
      { key: 'address', label: 'Address' }, { key: 'vat_number', label: 'VAT number' }, { key: 'tax_number', label: 'Tax number' },
      { key: 'bank_name', label: 'Bank' }, { key: 'bank_account', label: 'Bank account' }, { key: 'bank_branch_code', label: 'Branch code' },
      { key: 'account_holder_name', label: 'Account holder' }, { key: 'payment_terms', label: 'Payment terms' },
      { key: 'is_active', label: 'Active', kind: 'bool' }, { key: 'notes', label: 'Notes' },
    ],
  },
  {
    name: 'Invoices', table: 'finance_invoices', order: 'issue_date', client: 'client_id',
    columns: [
      { key: 'invoice_number', label: 'Invoice' }, { key: 'status', label: 'Status' }, { key: 'issue_date', label: 'Issued', kind: 'date' },
      { key: 'due_date', label: 'Due', kind: 'date' }, { key: 'currency', label: 'Currency' }, { key: 'subtotal', label: 'Subtotal', kind: 'money' },
      { key: 'vat_amount', label: 'VAT', kind: 'money' }, { key: 'total_amount', label: 'Total', kind: 'money' },
      { key: 'amount_paid', label: 'Paid', kind: 'money' }, { key: 'balance_due', label: 'Balance', kind: 'money' },
      { key: 'paid_date', label: 'Paid on', kind: 'date' }, { key: 'notes', label: 'Notes' },
    ],
  },
  {
    name: 'Credit notes', table: 'credit_notes', order: 'issue_date', client: 'client_id',
    columns: [
      { key: 'credit_note_number', label: 'Credit note' }, { key: 'status', label: 'Status' }, { key: 'issue_date', label: 'Issued', kind: 'date' },
      { key: 'currency', label: 'Currency' }, { key: 'subtotal', label: 'Subtotal', kind: 'money' }, { key: 'vat_amount', label: 'VAT', kind: 'money' },
      { key: 'total_amount', label: 'Total', kind: 'money' }, { key: 'reason_notes', label: 'Reason' },
    ],
  },
  {
    name: 'Quotes', table: 'commercial_quotes', order: 'created_at', client: 'client_id',
    columns: [
      { key: 'quote_number', label: 'Quote' }, { key: 'version', label: 'Version' }, { key: 'title', label: 'Title' }, { key: 'status', label: 'Status' },
      { key: 'currency', label: 'Currency' }, { key: 'subtotal', label: 'Subtotal', kind: 'money' }, { key: 'vat_amount', label: 'VAT', kind: 'money' },
      { key: 'total_amount', label: 'Total', kind: 'money' }, { key: 'valid_until', label: 'Valid until', kind: 'date' },
      { key: 'sent_at', label: 'Sent', kind: 'datetime' }, { key: 'accepted_at', label: 'Accepted', kind: 'datetime' },
      { key: 'accepted_by_name', label: 'Accepted by' }, { key: 'declined_at', label: 'Declined', kind: 'datetime' }, { key: 'created_at', label: 'Created', kind: 'datetime' },
    ],
  },
  {
    name: 'Supplier bills', table: 'supplier_invoices', order: 'created_at', contractor: 'supplier_id',
    columns: [
      { key: 'bill_number', label: 'Bill' }, { key: 'invoice_number', label: 'Supplier invoice' }, { key: 'status', label: 'Status' },
      { key: 'approval_status', label: 'Approval' }, { key: 'due_date', label: 'Due', kind: 'date' }, { key: 'currency', label: 'Currency' },
      { key: 'subtotal', label: 'Subtotal', kind: 'money' }, { key: 'vat_amount', label: 'VAT', kind: 'money' }, { key: 'total_amount', label: 'Total', kind: 'money' },
      { key: 'amount_paid', label: 'Paid', kind: 'money' }, { key: 'balance_due', label: 'Balance', kind: 'money' }, { key: 'paid_at', label: 'Paid on', kind: 'datetime' },
      { key: 'notes', label: 'Notes' },
    ],
  },
  {
    name: 'Company expenses', table: 'company_expenses', order: 'start_date',
    columns: [
      { key: 'name', label: 'Expense' }, { key: 'category', label: 'Category' }, { key: 'amount', label: 'Amount', kind: 'money' },
      { key: 'vat_amount', label: 'VAT', kind: 'money' }, { key: 'frequency', label: 'How often' }, { key: 'start_date', label: 'From', kind: 'date' },
      { key: 'end_date', label: 'To', kind: 'date' }, { key: 'payment_method', label: 'Paid by' }, { key: 'notes', label: 'Notes' },
    ],
  },
  {
    name: 'Jobs', table: 'jobs', order: 'created_at', client: 'client_id',
    columns: [
      { key: 'job_code', label: 'Job' }, { key: 'title', label: 'Title' }, { key: 'status', label: 'Status' }, { key: 'priority', label: 'Priority' },
      { key: 'address', label: 'Address' }, { key: 'scheduled_start', label: 'Scheduled from', kind: 'datetime' },
      { key: 'scheduled_end', label: 'Scheduled to', kind: 'datetime' }, { key: 'closed_at', label: 'Closed', kind: 'datetime' },
      { key: 'estimated_cost', label: 'Estimated cost', kind: 'money' }, { key: 'actual_cost', label: 'Actual cost', kind: 'money' },
      { key: 'description', label: 'Description' }, { key: 'created_at', label: 'Created', kind: 'datetime' },
    ],
  },
  {
    name: 'Assets', table: 'assets', order: 'label',
    columns: [
      { key: 'label', label: 'Asset' }, { key: 'asset_type', label: 'Type' }, { key: 'manufacturer', label: 'Make' }, { key: 'model_number', label: 'Model' },
      { key: 'serial_number', label: 'Serial number' }, { key: 'quantity', label: 'Quantity' }, { key: 'install_date', label: 'Installed', kind: 'date' },
      { key: 'warranty_expires', label: 'Warranty until', kind: 'date' }, { key: 'status', label: 'Status' }, { key: 'notes', label: 'Notes' },
    ],
  },
  {
    name: 'Incidents', table: 'incident_reports', order: 'created_at',
    people: [{ idKey: 'employee_id', label: 'Reported by' }],
    columns: [
      { key: 'title', label: 'Title' }, { key: 'category', label: 'Category' }, { key: 'severity', label: 'Severity' }, { key: 'status', label: 'Status' },
      { key: 'occurred_at', label: 'Happened', kind: 'datetime' }, { key: 'location_text', label: 'Where' }, { key: 'description', label: 'Description' },
      { key: 'resolution_notes', label: 'Resolution' }, { key: 'created_at', label: 'Reported', kind: 'datetime' },
    ],
  },
]

const dateFmt = new Intl.DateTimeFormat('en-CA', { timeZone: SA, year: 'numeric', month: '2-digit', day: '2-digit' })
const timeFmt = new Intl.DateTimeFormat('en-GB', { timeZone: SA, hour: '2-digit', minute: '2-digit', hour12: false })

function cell(v: unknown, kind?: Col['kind']): unknown {
  if (v === null || v === undefined || v === '') return ''
  switch (kind) {
    case 'date': {
      const s = String(v)
      return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : dateFmt.format(new Date(s))
    }
    case 'datetime': { const d = new Date(String(v)); return `${dateFmt.format(d)} ${timeFmt.format(d)}` }
    case 'time': return timeFmt.format(new Date(String(v)))
    case 'bool': return v === true || (typeof v === 'string' && v.length > 0 && v !== 'false') ? 'Yes' : 'No'
    case 'money': { const n = Number(v); return Number.isFinite(n) ? Math.round(n * 100) / 100 : v }
    case 'json': return typeof v === 'string' ? v : JSON.stringify(v)
    default: return typeof v === 'object' ? JSON.stringify(v) : v
  }
}

async function fetchAll(supabase: SupabaseClient, table: string, select: string, companyId: string, order?: string): Promise<{ rows: Row[]; error: string | null }> {
  const rows: Row[] = []
  for (let from = 0; from < 2_000_000; from += 1000) {
    // Up to 3 tries per page: a busy server sometimes fails one request.
    let data: unknown = null
    let error: { message: string } | null = null
    for (let attempt = 0; attempt < 3; attempt++) {
      let q = supabase.from(table).select(select).eq('company_id', companyId)
      q = order ? q.order(order, { ascending: true }).order('id', { ascending: true }) : q.order('id', { ascending: true })
      const res = await q.range(from, from + 999)
      data = res.data
      error = res.error
      if (!error) break
      await new Promise(r => setTimeout(r, 1000 * (attempt + 1)))
    }
    if (error) return { rows, error: error.message }
    const page = (data ?? []) as unknown as Row[]
    rows.push(...page)
    if (page.length < 1000) break
  }
  return { rows, error: null }
}

export type ExportProgress = (text: string) => void

/** Builds and downloads the workbook. Returns how many rows went in, and any areas that could not be read. */
export async function downloadCompanyData(supabase: SupabaseClient, companyId: string, companyName: string, onProgress?: ExportProgress) {
  const XLSX = await import('xlsx')
  const wb = XLSX.utils.book_new()

  onProgress?.('Reading employees…')
  const people = await fetchAll(supabase, 'employees', 'id, name, surname, employee_number', companyId, 'name')
  const personName = new Map(people.rows.map(p => [String(p.id), `${p.name ?? ''} ${p.surname ?? ''}`.trim()]))
  const personNo = new Map(people.rows.map(p => [String(p.id), String(p.employee_number ?? '')]))
  const clients = await fetchAll(supabase, 'clients', 'id, name', companyId)
  const clientName = new Map(clients.rows.map(c => [String(c.id), String(c.name ?? '')]))
  const partners = await fetchAll(supabase, 'contractors', 'id, name', companyId)
  const partnerName = new Map(partners.rows.map(c => [String(c.id), String(c.name ?? '')]))

  const summary: { sheet: string; rows: number; note: string }[] = []
  const built: { name: string; ws: unknown }[] = []
  let total = 0

  for (const s of SHEETS) {
    onProgress?.(`Reading ${s.name.toLowerCase()}…`)
    const keys = new Set<string>(['id'])
    s.columns.forEach(c => { if (!c.key.startsWith('__')) keys.add(c.key) })
    if (s.table === 'time_punches') keys.add('date_time')
    s.people?.forEach(p => keys.add(p.idKey))
    if (s.client) keys.add(s.client)
    if (s.contractor) keys.add(s.contractor)
    const { rows, error } = await fetchAll(supabase, s.table, [...keys].join(', '), companyId, s.order)
    if (error && !rows.length) { summary.push({ sheet: s.name, rows: 0, note: 'Could not be read' }); continue }

    const out = rows.map(r => {
      const o: Record<string, unknown> = {}
      for (const p of s.people ?? []) {
        const id = String(r[p.idKey] ?? '')
        o[p.label] = personName.get(id) ?? ''
        if (p.idKey === 'employee_id') o['Employee number'] = personNo.get(id) ?? ''
      }
      if (s.client) o['Client'] = clientName.get(String(r[s.client] ?? '')) ?? ''
      if (s.contractor) o['Supplier'] = partnerName.get(String(r[s.contractor] ?? '')) ?? ''
      for (const c of s.columns) {
        const raw = c.key === '__time' ? r.date_time : r[c.key]
        o[c.label] = c.key === 'type' && s.table === 'time_punches' ? (raw === 'in' ? 'In' : raw === 'out' ? 'Out' : raw ?? '') : cell(raw, c.kind)
      }
      return o
    })
    const headers = [
      ...(s.people ?? []).flatMap(p => p.idKey === 'employee_id' ? [p.label, 'Employee number'] : [p.label]),
      ...(s.client ? ['Client'] : []), ...(s.contractor ? ['Supplier'] : []), ...s.columns.map(c => c.label),
    ]
    const ws = XLSX.utils.json_to_sheet(out, { header: headers })
    ;(ws as { ['!cols']?: { wch: number }[] })['!cols'] = headers.map(h => ({ wch: Math.min(40, Math.max(10, h.length + 2)) }))
    built.push({ name: s.name, ws })
    summary.push({ sheet: s.name, rows: out.length, note: error ? 'Only partly read' : '' })
    total += out.length
  }

  const now = new Date()
  const about = [
    ['KaiSync Workforce: all company data'],
    ['Company', companyName],
    ['Downloaded', `${dateFmt.format(now)} ${timeFmt.format(now)} (South African time)`],
    [],
    ['Each tab below holds one area of your data. Passwords, PINs and login codes are never included.'],
    ['Documents, photos and PDFs are not in this file: open them from their pages in KaiSync to download them.'],
    [],
    ['Tab', 'Rows', 'Note'],
    ...summary.map(x => [x.sheet, x.rows, x.note]),
  ]
  const aboutWs = XLSX.utils.aoa_to_sheet(about)
  ;(aboutWs as { ['!cols']?: { wch: number }[] })['!cols'] = [{ wch: 28 }, { wch: 60 }, { wch: 20 }]
  XLSX.utils.book_append_sheet(wb, aboutWs, 'About this file')
  for (const b of built) XLSX.utils.book_append_sheet(wb, b.ws as never, b.name)

  onProgress?.('Saving the file…')
  const safe = companyName.replace(/[^\w\- ]+/g, '').trim().replace(/\s+/g, ' ') || 'Company'
  XLSX.writeFile(wb, `KaiSync data - ${safe} - ${dateFmt.format(now)}.xlsx`, { compression: true })
  return { total, summary }
}
