export type AccessLevel = 'owner' | 'admin' | 'manager' | 'hr' | 'employee'

export interface Employee {
  id: string
  company_id: string
  user_id: string | null
  name: string
  surname: string
  /** Private sign-in code (company code + this code). Not shown on payslips or reports. */
  employee_code: string | null
  /** Staff number shown on profiles, payslips and reports, e.g. IV-0001. */
  employee_number?: string | null
  access_level: AccessLevel
  is_active: boolean
  department: string | null
  /** Dual-write mirror of department for payroll readers */
  cost_center?: string | null
  /** @deprecated not a live column — use position */
  job_title?: string | null
  position: string | null
  email: string | null
  phone: string | null
  /** Home or postal address shown on the payslip. */
  address?: string | null
  id_number: string | null
  /** SARS income tax reference shown on the payslip. */
  tax_number?: string | null
  start_date: string | null
  employment_date: string | null
  employment_type: string | null
  worker_type: string | null
  hourly_rate: number | null
  /** Overtime multiple. 0 means the company multiple, which is 1.5 unless payroll settings say otherwise. */
  overtime_rate?: number | null
  /** Rand amount per overtime hour on the payslip. Null uses hourly times the overtime multiple. */
  overtime_hourly_rate?: number | null
  /** Typed paid time off days. Null uses the calculated annual balance. */
  paid_leave_balance?: number | null
  /** Typed sick time off days. Null uses the calculated sick balance. */
  sick_leave_balance?: number | null
  /** Date the annual leave days left expire (set by HR). */
  paid_leave_expires_on?: string | null
  /** When HR last set the annual days left; approved leave after this is taken off. */
  paid_leave_set_at?: string | null
  /** When HR last set the sick days left. */
  sick_leave_set_at?: string | null
  monthly_salary: number | null
  daily_rate: number | null
  /** @deprecated live column is paye_rate_percent */
  paye_rate?: number | null
  paye_rate_percent?: number | null
  /** @deprecated live column is uif_exempt */
  exempt_from_uif?: boolean
  uif_exempt?: boolean
  /** Whether VAT applies to this person. Does not change PAYE or UIF. */
  vat_applies?: boolean | null
  /** People on the medical aid besides the employee (PAYE medical credit). */
  medical_aid_dependants?: number | null
  medical_aid_deduction: number | null
  pension_deduction: number | null
  union_deduction: number | null
  /** @deprecated live column is work_days_weekly */
  work_days_per_week?: number | null
  work_days_weekly?: number | null
  daily_hours: number | null
  pay_by_hour: boolean
  /** True: this person is not expected to clock in, and payroll pays the full monthly salary. */
  pay_full_monthly_salary?: boolean | null
  pay_basis: string | null
  /** Canonical reports-to: employees.id */
  manager_id: string | null
  /** Legacy scope: manager's auth.users id */
  manager_user_id?: string | null
  /** Canonical branch FK → branches.id */
  branch_id: string | null
  /** False: clock-in is not limited to a branch. The punch still stores location. */
  enforce_branch_geofence?: boolean
  /** Dual-write mirror of branches.name */
  branch?: string | null
  shift_template_id: string | null
  bank_name: string | null
  bank_account: string | null
  bank_branch_code: string | null
  account_type: string | null
  profile_photo_url: string | null
  bank_details_updated_at: string | null
  bank_details_updated_by: string | null
  date_of_birth: string | null
  created_at: string
}

export interface Company {
  id: string
  name: string
  owner_user_id: string
  /** Live column on `companies` (e.g. "28"). */
  code: string | null
  /** @deprecated Alias — use `code`. Some RPCs still return this name. */
  company_code?: string | null
  industry: string | null
  size_range: string | null
  address: string | null
  /** Storage path in workforce-media, shown on the payslip PDF. */
  logo_url?: string | null
  /** Logo path in the public company-branding bucket (shown everywhere). */
  brand_logo_path?: string | null
  legal_name?: string | null
  registration_number?: string | null
  website?: string | null
  postal_address?: string | null
  contact_email?: string | null
  contact_phone?: string | null
  is_vat_registered?: boolean | null
  vat_number?: string | null
  bank_account_holder?: string | null
  bank_name?: string | null
  bank_account_number?: string | null
  bank_branch_code?: string | null
  bank_account_type?: string | null
  bank_swift_code?: string | null
  show_bank_on_invoices?: boolean | null
  show_bank_on_quotes?: boolean | null
  document_footer?: string | null
  enabled_modules?: Record<string, boolean> | null
  created_at: string
}

export interface Branch {
  id: string
  company_id: string
  name: string
  address: string | null
  latitude?: number | null
  longitude?: number | null
  radius_meters?: number | null
  is_active?: boolean | null
}

export interface BreakSlot {
  id: string
  label: string
  minutes: number
}

/** Maps to public.employee_shift_templates (UUID). Not the legacy bigint shift_templates table. */
export interface ShiftTemplate {
  id: string
  company_id: string
  name: string
  start_time: string | null
  end_time: string | null
  weekend_start_time?: string | null
  weekend_end_time?: string | null
  sunday_start_time?: string | null
  sunday_end_time?: string | null
  ot_start_time?: string | null
  weekend_ot_start_time?: string | null
  sunday_ot_start_time?: string | null
  early_ot_start_time?: string | null
  weekend_early_ot_start_time?: string | null
  sunday_early_ot_start_time?: string | null
  break_minutes?: number
  is_default: boolean
  breaks?: BreakSlot[]
  /** Optional UI label; not a live column */
  summary?: string | null
}

export interface Client {
  id: string
  company_id: string
  name: string
  /** Another KaiSync company this record stands for (also used by the platform billing link; for Linked companies use company_link_list). */
  linked_company_id?: string | null
  client_code: string | null
  portal_enabled?: boolean | null
  client_code_expires_at?: string | null
  email: string | null
  phone: string | null
  address: string | null
  contact_person: string | null
  type: string | null
  notes: string | null
  created_at: string
  billing_address?: string | null
  vat_number?: string | null
  payment_terms_days?: number | null
  credit_limit?: number | null
  tax_exempt?: boolean | null
  account_number?: string | null
  legal_name?: string | null
  company_number?: string | null
  website?: string | null
  mobile?: string | null
  direct_line?: string | null
  fax?: string | null
  /** Billing currency (ISO code); null = the company's own currency. */
  currency?: string | null
}

export interface ClientContact {
  id: string
  company_id: string
  client_id: string
  name: string
  email: string | null
  include_in_emails: boolean
  sort_order: number
  created_at: string
}

export interface ClientBankDetails {
  id: string
  company_id: string
  client_id: string
  account_holder: string | null
  bank_name: string | null
  account_number: string | null
  branch_code: string | null
  updated_at: string
}

export interface ClientDocument {
  id: string
  company_id: string
  client_id: string
  document_name: string
  document_type: string
  file_url: string
  storage_path: string | null
  file_size_bytes: number | null
  mime_type: string | null
  uploaded_by: string | null
  created_at: string
  updated_at?: string
}

export interface ClientNote {
  id: string
  company_id: string
  client_id: string
  body: string
  created_by: string | null
  created_at: string
  /** Joined display */
  author_name?: string | null
}

export type JobStatus = 'open' | 'scheduled' | 'in_progress' | 'completed' | 'cancelled'
export type JobPriority = 'low' | 'medium' | 'high' | 'normal' | 'none'

export type PropertyKind =
  | 'residential'
  | 'commercial'
  | 'mixed'
  | 'student_accommodation'
  | 'guest_house'
  | 'other'

export type UnitType =
  | 'flat'
  | 'studio'
  | 'room'
  | 'bed'
  | 'cottage'
  | 'back_room'
  | 'house'
  | 'shop'
  | 'office'
  | 'warehouse'
  | 'parking'
  | 'single'
  | 'twin'
  | 'double'
  | 'family'
  | 'luxury'
  | 'suite'
  | 'other'

export interface Site {
  id: string
  company_id: string
  client_id: string | null
  name: string
  address: string | null
  radius_meters?: number
  has_coordinates?: boolean
  latitude?: number | null
  longitude?: number | null
  /** Active properties count toward billing seats. */
  is_active?: boolean
  notes?: string | null
  property_kind?: PropertyKind
  managed_by_employee_id?: string | null
  clients?: { id: string; name: string } | null
  managed_by?: { id: string; name: string; surname: string } | null
}

export interface Project {
  id: string
  company_id: string
  /** client_deals.title */
  title: string
  /** client_deals.project_code */
  project_code: string | null
  status: string | null
  client_id: string | null
  manager_employee_id: string | null
  offer_amount: number | null
  amount_paid: number | null
  progress_percent: number | null
  notes: string | null
  agreement_notes: string | null
  quotation_notes: string | null
  quotation_valid_until: string | null
  quotation_response?: 'pending' | 'accepted' | 'revision_requested' | null
  quotation_response_note?: string | null
  quotation_response_at?: string | null
  quotation_response_storage_path?: string | null
  site_start_date: string | null
  expected_completion_date: string | null
  next_visit_date: string | null
  expected_close_date: string | null
  created_at: string
  clients?: { id: string; name: string } | null
  /** manager embed via manager_employee_id */
  employees?: { id: string; name: string; surname: string } | null
}

export interface ProjectDocument {
  id: string
  company_id: string
  deal_id: string
  document_name: string
  document_type: string | null
  file_url: string
  created_at: string
}

export interface ProjectQuotationLine {
  id: string
  company_id: string
  deal_id: string
  line_no: number
  description: string
  quantity: number
  unit_price: number
  created_at?: string
}

export interface Job {
  id: string
  company_id: string
  title: string
  description: string | null
  status: JobStatus
  priority: JobPriority
  job_code: string | null
  estimated_cost: number | null
  actual_cost: number | null
  labor_cost: number | null
  inventory_cost: number | null
  scheduled_start: string | null
  scheduled_end: string | null
  client_id: string | null
  site_id: string | null
  unit_id?: string | null
  /** Area inside the site (site_areas), e.g. Brewhouse › Service Room. */
  area_id?: string | null
  /** What is done (job_services), e.g. Minor service. */
  service_id?: string | null
  deal_id: string | null
  address: string | null
  assignee_employee_id: string | null
  assigned_employee_ids: string[] | null
  contractor_id?: string | null
  contractor_cost?: number | null
  created_by_employee_id?: string | null
  /** Set when a linked customer company created the job, e.g. "Thandi Mokoena (test company)". */
  created_by_label?: string | null
  first_response_at: string | null
  closed_at: string | null
  created_at: string
  clients?: { name: string; client_code?: string | null } | null
  sites?: Pick<Site, 'name' | 'address'> | null
  /** Embed via jobs.area_id → site_areas (with its parent area's name). */
  area?: { id: string; name: string; parent?: { name: string } | null } | null
  /** Embed via jobs.service_id → job_services */
  service?: { id: string; name: string } | null
  /** Embed via jobs.deal_id → client_deals */
  client_deals?: { id: string; title: string; project_code: string | null } | null
}

export interface LeaveRequest {
  id: string
  company_id: string
  employee_id: string
  leave_type: string
  start_date: string
  end_date: string
  /** Live column on leave_requests */
  total_days: number
  reason: string | null
  status: 'pending' | 'approved' | 'declined' | 'rejected' | 'cancelled'
  decision_note: string | null
  decided_at: string | null
  created_at: string
  employees?: Pick<Employee, 'name' | 'surname' | 'employee_code'>
}

export interface TimePunch {
  id: string
  company_id: string
  employee_id: string
  type: 'in' | 'out'
  date_time: string
  latitude: number | null
  longitude: number | null
  address: string | null
  job_id: string | null
  notes: string | null
  created_at: string
  punched_by_manager_id: string | null
}

export interface SecuritySettings {
  id: string
  company_id: string
  step_up_required: boolean
  session_timeout_minutes: number
  lockout_threshold: number
  require_portal_code_for_punch: boolean
}

export interface CompanySettings {
  id: string
  company_id: string
  allow_self_punch: boolean
  overtime_threshold_hours: number
  pay_period: 'weekly' | 'fortnightly' | 'monthly'
  timezone: string
}

export interface AuditEvent {
  id: string
  company_id: string
  actor_user_id: string
  event_type: string
  target_table: string | null
  target_id: string | null
  metadata: Record<string, unknown> | null
  created_at: string
}

export interface Contractor {
  id: string
  company_id: string
  name: string
  /** Another KaiSync company this record stands for (also used by the platform billing link; for Linked companies use company_link_list). */
  linked_company_id?: string | null
  contractor_code: string | null
  partner_kind?: string | null
  registration_number?: string | null
  contact_person: string | null
  phone: string | null
  email: string | null
  address: string | null
  tax_number: string | null
  is_vat_registered: boolean
  vat_number: string | null
  is_active: boolean
  /** Portal access + billable contractor seat when true (with is_active). */
  portal_enabled?: boolean
  /** light = trade contact; full = standard contractor with compliance path */
  profile_tier?: 'light' | 'full' | null
  rating: number
  notes: string | null
  contractor_code_expires_at: string | null
  compliance_pack_id: string | null
  bank_name: string | null
  bank_account: string | null
  account_holder_name: string | null
  bank_branch_code: string | null
  account_type: string | null
  swift_bic: string | null
  payment_terms: string | null
  preferred_payment_method: string | null
  banking_verified: boolean
  payment_hold: boolean
  compliance_hold: boolean
  created_at: string
  /** Billing currency (ISO code); null = the company's own currency. */
  currency?: string | null
}

export interface ContractorTeamMember {
  id: string
  company_id: string
  contractor_id: string
  employee_id: string
  role: string | null
  is_primary: boolean
  employees?: { name: string; surname: string } | null
}

export interface PendingBankingUpdate {
  id: string
  company_id: string
  contractor_id: string
  account_holder_name: string | null
  bank_name: string | null
  bank_account: string | null
  bank_branch_code: string | null
  account_type: string | null
  swift_bic: string | null
  submitted_at: string
  status: 'pending' | 'approved' | 'rejected'
}

export interface JobContractor {
  id: string
  job_id: string
  contractor_id: string
  role: string | null
  agreed_amount: number | null
  paid_amount: number | null
  approved_amount: number | null
  has_compliance_hold: boolean
  contractors?: Pick<Contractor, 'name' | 'contractor_code'>
}

export interface LaborEntry {
  id: string
  job_id: string
  employee_id: string
  work_date: string
  hours: number
  total_cost: number
  employees?: Pick<Employee, 'name' | 'surname'>
}

export interface JobInventoryItem {
  id: string
  job_id: string
  inventory_item_id?: string
  name: string
  supplier: string | null
  quantity: number
  unit_cost: number
  total_cost: number
}

export interface InventoryStockMovement {
  id: string
  company_id: string
  item_id: string
  movement_type: 'receive' | 'adjust' | 'return' | 'allocate' | string
  quantity: number
  quantity_before: number
  quantity_after: number
  actor_employee_id: string | null
  job_id: string | null
  note: string | null
  unit_cost: number | null
  created_at: string
  employees?: Pick<Employee, 'name' | 'surname'> | null
  jobs?: { id: string; title: string } | null
}

export interface InventoryItem {
  id: string
  company_id?: string
  name: string
  sku: string | null
  description: string | null
  unit_of_measure: string | null
  unit_cost: number
  selling_price: number | null
  quantity_on_hand: number
  reorder_level: number
  is_active: boolean
  /** FK to contractors row used as supplier (partner_kind supplier|both) */
  supplier_contractor_id: string | null
  /** Legacy free-text supplier name (optional) */
  supplier?: string | null
  /** Joined supplier partner when selected */
  supplier_partner?: { id: string; name: string } | null
}

export interface JobPhoto {
  id: string
  job_id: string
  url: string
  photo_type: 'before' | 'after'
  storage_path: string
  created_at: string
}

export interface JobMessage {
  id: string
  job_id: string
  body: string
  sender_id: string
  created_at: string
  employees?: Pick<Employee, 'name' | 'surname'>
}

export interface AppNotification {
  id: string
  company_id: string
  recipient_employee_id: string | null
  type: string | null
  title: string
  body: string
  is_read: boolean
  created_at: string
  ref_type?: string | null
  ref_id?: string | null
  data?: Record<string, unknown> | null
}

export interface IncidentReport {
  id: string
  company_id: string
  title: string | null
  description: string
  severity: string
  status: string
  category: string | null
  job_id: string | null
  site_id?: string | null
  deal_id: string | null
  occurred_at?: string | null
  location_text?: string | null
  contractor_id: string | null
  employee_id: string | null
  assignee_id: string | null
  is_closed: boolean | null
  resolution_notes: string | null
  photo_urls?: string[] | null
  created_at: string
  jobs?: { id?: string; title: string; job_code?: string | null } | null
  sites?: { name: string } | null
  reporter?: { name: string; surname: string } | null
  assignee?: { name: string; surname: string } | null
}

export interface IncidentComment {
  id: string
  company_id?: string
  incident_id: string
  body: string
  author_employee_id: string | null
  author_name?: string | null
  created_at: string
  employees?: { name: string; surname: string } | null
}

export interface IncidentStatusHistory {
  id: string
  company_id: string
  incident_id: string
  changed_by_employee_id: string | null
  old_status: string | null
  new_status: string
  notes: string | null
  created_at: string
}

export interface PaymentApproval {
  id: string
  company_id: string
  period_start: string
  period_end: string
  gross_pay: number
  status: string
  created_at: string
}

export interface ComplianceDocument {
  id: string
  company_id: string
  contractor_id: string
  document_type: string
  document_name: string
  file_url: string
  storage_path: string | null
  issue_date: string | null
  expiry_date: string | null
  approval_status: 'pending' | 'approved' | 'rejected'
  rejected_reason: string | null
  is_required: boolean
  is_current: boolean
  uploaded_by_role: string
  created_at: string
}

export interface ContractorCompliancePack {
  id: string
  company_id: string
  name: string
  pack_code: string
  description: string | null
  is_default: boolean
  is_archived: boolean
}

/** Row shape from hr_get_contractor_action_items */
export interface ContractorActionItem {
  ref_id: string
  contractor_id: string
  contractor_name: string
  contractor_code: string
  action_type: string
  summary: string
  amount: number | null
  status: string
  created_at: string
  priority: number
}

/** Row shape from hr_get_client_action_items */
export type ClientActionItem = {
  ref_id: string
  client_id: string
  client_name: string
  client_code?: string
  action_type: string
  summary: string
  amount?: number | null
  status?: string
  created_at: string
  priority?: number
}

/** Row shape from hr_get_project_action_items */
export type ProjectActionItem = {
  ref_id: string
  project_id: string
  project_title: string
  project_code?: string
  action_type: string
  summary: string
  amount?: number | null
  status?: string
  created_at: string
  priority?: number
}

// ── Payroll ──────────────────────────────────────────────────────────────────
export interface EmployeePayment {
  id: string
  employee_id: string
  company_id: string
  period_start?: string
  period_end?: string
  /** @deprecated not a live column — derive from period_start/period_end */
  period_label?: string
  gross_pay: number
  deductions: number
  net_pay: number
  hours?: number
  status: 'pending' | 'approved' | 'paid' | 'rejected' | string
  shared_with_employee?: boolean
  /** @deprecated use shared_with_employee */
  is_visible_to_employee?: boolean
  can_release_to_employee?: boolean
  is_period_locked?: boolean
  can_edit_overrides?: boolean
  pay_full_base_salary: boolean
  waive_penalties: boolean
  manual_paye_override: number | null
  manual_adjustment: number | null
  adjustment_note: string | null
  bonus_amount: number | null
  bonus_note: string | null
  days_worked?: number
  approved_leave?: number
  absent_days: number
  regular_hours: number
  overtime_hours: number
  regular_pay: number
  overtime_pay: number
  has_earnings_lines?: boolean
  has_deduction_lines?: boolean
  has_ytd?: boolean
  has_policy_snapshot?: boolean
  has_audit_entries?: boolean
  policy_snapshot_summary?: string | null
  employee?: { name: string; surname: string }
  earnings_lines?: PayrollLineItem[]
  deduction_lines?: PayrollLineItem[]
  ytd_totals?: YtdTotals | null
  audit_entries?: PayrollAuditEntry[]
}

export interface PayrollLineItem {
  label: string
  amount: number
}

export interface YtdTotals {
  gross_pay: number
  paye: number
  uif: number
  net_pay: number
}

export interface PayrollAuditEntry {
  action: string
  detail: string | null
  at: string
}

// ── Compliance Packs ──────────────────────────────────────────────────────────
export interface CompliancePack {
  id: string
  name: string
  description: string | null
  is_default: boolean
  required_count: number
  recommended_count: number
  items: CompliancePackItem[]
}

export interface CompliancePackItem {
  document_type: string
  requirement: 'required' | 'recommended' | string
  sort_order?: number
  /** @deprecated legacy nested shape — live rows use document_type */
  doc_type_id?: string
  doc_type?: { name: string }
}

// ── Work Teams ────────────────────────────────────────────────────────────────
/** Live public.work_teams — membership is member_ids[], not a join table. */
export interface WorkTeam {
  id: string
  company_id: string
  name: string
  description: string | null
  leader_employee_id: string | null
  member_ids: string[]
  is_active: boolean
  /** Computed client-side from member_ids.length */
  member_count: number
  created_at?: string
  members?: TeamMember[]
}

export interface TeamMember {
  id: string
  employee_id: string
  is_leader: boolean
  employee?: { name: string; surname: string; branch_id?: string | null; position?: string | null }
}

// ── Phase 6 ───────────────────────────────────────────────────────────────────
export interface PunchActivity {
  id: string
  employee_id: string
  employee_name: string
  date_time: string
  type_label: 'Clock In' | 'Clock Out'
  address: string | null
}

export interface ActiveSession {
  session_id: string
  employee_id: string
  employee_name: string
  login_method_display: string
  created_at: string
  expires_at: string
}

export interface Asset {
  id: string
  company_id: string
  site_id?: string | null
  unit_id?: string | null
  assigned_employee_id?: string | null
  label: string
  asset_type: string | null
  serial_number: string | null
  manufacturer: string | null
  model_number?: string | null
  install_date?: string | null
  warranty_expires: string | null
  status: 'active' | 'retired' | 'out_of_service' | string
  notes?: string | null
  photo_urls?: string[] | null
  created_at?: string
  sites?: { id: string; name: string } | null
  units?: { id: string; unit_number?: string | null; label?: string | null } | null
  assigned_employee?: { id: string; name: string; surname: string } | null
}

export interface CalendarEvent {
  id: string
  company_id: string
  title: string
  start_time: string
  end_time: string | null
  description: string | null
  event_type?: string | null
  attendee_ids?: string[] | null
  created_by?: string | null
  /** @deprecated use start_time date portion */
  date?: string
}

export interface Resident {
  id: string
  company_id: string
  site_id: string
  unit_id?: string | null
  name: string
  surname: string
  phone: string | null
  email?: string | null
  id_number?: string | null
  passport_number?: string | null
  emergency_contact_name?: string | null
  emergency_contact_phone?: string | null
  emergency_contact_relationship?: string | null
  move_in_date: string | null
  move_out_date?: string | null
  notes?: string | null
  resident_code?: string | null
  portal_enabled?: boolean
  resident_code_rotated_at?: string | null
  /** Derived client-side */
  full_name?: string
  is_current_resident?: boolean
}

export type HousekeepingStatus = 'clean' | 'dirty' | 'inspected' | 'out_of_order'
export type StayStatus = 'reserved' | 'checked_in' | 'checked_out' | 'cancelled' | 'no_show'
export type StayDepositStatus = 'none' | 'due' | 'paid' | 'held' | 'refunded'
export type StayBookingSource =
  | 'manual'
  | 'phone'
  | 'walk_in'
  | 'ical'
  | 'booking_com'
  | 'airbnb'
  | 'expedia'
  | 'channel_manager'
  | 'other'
export type StaySyncStatus = 'local' | 'pending' | 'synced' | 'error' | 'ignored'
export type ChannelProvider = 'manual' | 'ical' | 'channex' | 'siteminder' | 'cloudbeds' | 'other'
export type ChannelConnectionSyncStatus = 'idle' | 'pending' | 'syncing' | 'ok' | 'error'

export interface Unit {
  id: string
  company_id: string
  site_id: string
  unit_number: string
  unit_type: string | null
  address?: string | null
  floor?: string | null
  is_occupied?: boolean | null
  notes?: string | null
  default_rent_amount?: number | null
  default_rent_currency?: string | null
  housekeeping_status?: HousekeepingStatus | null
  /** Derived / legacy alias */
  display_name?: string
}

export interface PropertyStay {
  id: string
  company_id: string
  site_id: string
  unit_id: string
  guest_name: string
  guest_surname: string
  guest_phone: string | null
  guest_email: string | null
  id_number: string | null
  passport_number: string | null
  check_in_date: string
  check_out_date: string
  check_in_at: string | null
  check_out_at: string | null
  status: StayStatus
  adults: number
  children: number
  nightly_rate: number | null
  total_amount: number | null
  deposit_amount: number | null
  deposit_status: StayDepositStatus
  currency: string
  notes: string | null
  booking_source?: StayBookingSource
  channel_connection_id?: string | null
  external_booking_id?: string | null
  external_status?: string | null
  sync_status?: StaySyncStatus
  last_synced_at?: string | null
  external_payload?: Record<string, unknown> | null
  created_by: string | null
  created_at: string
  updated_at: string
  units?: { id: string; unit_number: string; unit_type?: string | null } | null
}

export interface PropertyChannelConnection {
  id: string
  company_id: string
  site_id: string
  provider: ChannelProvider
  display_name: string
  is_active: boolean
  ical_import_url: string | null
  ical_export_token: string | null
  external_property_id: string | null
  config: Record<string, unknown>
  credentials_configured: boolean
  sync_status: ChannelConnectionSyncStatus
  last_sync_at: string | null
  last_sync_error: string | null
  created_by: string | null
  created_at: string
  updated_at: string
}

export interface PropertyUnitChannelMapping {
  id: string
  company_id: string
  connection_id: string
  unit_id: string
  external_room_id: string
  external_room_name: string | null
  ical_import_url: string | null
  is_active: boolean
  created_at: string
  updated_at: string
  units?: { id: string; unit_number: string } | null
}

export interface SiteComplianceEntry {
  id: string
  company_id: string
  site_id: string | null
  compliance_type: string
  certificate_number?: string | null
  issued_date?: string | null
  expiry_date: string | null
  issued_by?: string | null
  notes?: string | null
  /** Derived client-side for UI */
  title?: string
  category?: string
  status?: string
}

export type LeaseStatus = 'draft' | 'active' | 'ended' | 'cancelled'
export type LeasePaymentFrequency = 'monthly' | 'weekly' | 'other'
export type LeaseDocumentType = 'lease' | 'id' | 'addendum' | 'other'
export type LeaseDepositStatus = 'none' | 'due' | 'paid' | 'partially_held' | 'refunded'
export type LeasePayerType = 'self' | 'bursary' | 'sponsor' | 'cash' | 'eft'

export interface PropertyLease {
  id: string
  company_id: string
  site_id: string
  unit_id: string | null
  resident_id: string | null
  tenant_client_id: string | null
  tenant_name: string | null
  start_date: string
  end_date: string | null
  rent_amount: number | null
  deposit_amount: number | null
  deposit_status?: LeaseDepositStatus
  deposit_paid_amount?: number | null
  deposit_paid_at?: string | null
  payer_type?: LeasePayerType
  sponsor_name?: string | null
  /** Bill-to Money client when payer is bursary/sponsor */
  payer_client_id?: string | null
  notice_days?: number
  /** Date notice was recorded (Wave F3) */
  notice_given_at?: string | null
  deposit_refunded_at?: string | null
  deposit_refund_amount?: number | null
  currency: string
  payment_frequency: LeasePaymentFrequency
  status: LeaseStatus
  notes: string | null
  created_by: string | null
  created_at: string
  updated_at: string
}

export interface PropertyLeaseDocument {
  id: string
  company_id: string
  lease_id: string
  document_name: string
  document_type: LeaseDocumentType
  storage_path: string
  file_url: string | null
  file_size_bytes: number | null
  mime_type: string | null
  uploaded_by: string | null
  created_at: string
}

export type MeterType = 'electricity' | 'water' | 'gas' | 'other'
export type InspectionType = 'move_in' | 'move_out' | 'routine' | 'general' | 'other'
export type InspectionResult = 'pass' | 'fail' | 'needs_attention' | 'pending'

export interface PropertyMeter {
  id: string
  company_id: string
  site_id: string
  unit_id: string | null
  meter_type: MeterType
  label: string
  serial_number: string | null
  unit_of_measure: string
  is_active: boolean
  notes: string | null
  created_at: string
  updated_at: string
}

export interface PropertyMeterReading {
  id: string
  company_id: string
  meter_id: string
  reading_value: number
  reading_date: string
  recorded_by: string | null
  notes: string | null
  created_at: string
}

export interface PropertyInspection {
  id: string
  company_id: string
  site_id: string
  unit_id: string | null
  inspection_type: InspectionType
  inspection_date: string
  result: InspectionResult
  inspector_name: string | null
  notes: string | null
  created_by: string | null
  created_at: string
}

export interface PayrollSettings {
  id: string
  company_id: string
  payroll_default_pay_basis: string
  default_hourly_rate: number
  overtime_multiplier: number
  overtime_threshold_hours: number
  allow_overtime_for_salary: boolean
  pay_full_salary_for_mid_month_joiners: boolean
  pay_salary_on_public_holidays: boolean
  pay_hourly_on_public_holidays: boolean
  late_threshold_minutes: number
  ot_start_after_minutes: number
  deduct_absent_from_pay: boolean
  salary_ignore_attendance_deductions: boolean
  absent_penalty_mode: string
  absent_penalty_threshold: number
  absent_penalty_deduct_days: number
  late_penalty_mode: string
  late_penalty_threshold: number
  late_penalty_deduct_hours: number
  early_penalty_mode: string
  early_penalty_threshold: number
  early_penalty_deduct_hours: number
  uif_enabled: boolean
  uif_rate_percent: number
  uif_ceiling_monthly: number
  paye_enabled: boolean
  default_paye_rate_percent: number
  use_sars_tax_tables: boolean
  payslip_release_day: number
  auto_release_payslips_on_release_day: boolean
  public_holidays_text: string
  /** IANA TZ from company_settings.timezone (not stored in payroll_preferences). */
  company_timezone: string
  /** SARS registration numbers and employer contributions (10 Dec 2026). */
  paye_reference: string
  uif_reference: string
  sdl_reference: string
  sdl_registered: boolean
  eti_registered: boolean
  /** Pay clocked overtime only as far as HR approved it (Attendance › Overtime), 31 Dec 2026. */
  overtime_needs_approval: boolean
  eti_sez: boolean
  /** Sunday / public holiday work (BCEA s16, s18), 23 Dec 2026. 'law' or 'more'. */
  sunday_holiday_mode: string
  /** How approved staff claims are paid: with the salary (payroll) or separately (23 Dec 2026). */
  claims_pay_mode: string
  sunday_ordinary_rate: number
  sunday_other_rate: number
  holiday_worked_rate: number
  sunday_holiday_above_threshold: boolean
  /** Company details for the SARS e@syFile employer record (29 Dec 2026). See lib/sars-codes.ts. */
  sars_details: import('@/lib/sars-codes').SarsDetails
  /** Which SARS code each payslip line goes under on the IRP5 (29 Dec 2026). See lib/sars-codes.ts. */
  sars_codes: import('@/lib/sars-codes').SarsCodeSettings
}

export interface JobContractorDocument {
  id: string
  job_id: string
  contractor_id: string
  document_name: string
  type_label: string
  type_icon: string
  storage_path: string
  created_display: string
}

export type QuoteCatalogueItem = {
  id: string
  company_id: string
  code: string | null
  name: string
  description: string | null
  unit: string
  item_type: 'material' | 'labour' | 'equipment' | 'subcontractor' | 'other'
  category: string | null
  cost_price: number
  markup_percent: number
  sell_price: number
  vat_rate: number
  is_active: boolean
  created_at: string
  updated_at: string
}

export type CommercialQuote = {
  id: string
  company_id: string
  quote_number: string | null
  version: number
  client_id: string | null
  deal_id: string | null
  job_id: string | null
  salesperson_id: string | null
  title: string
  description: string | null
  status: 'draft' | 'internal_review' | 'sent' | 'viewed' | 'accepted' | 'declined' | 'expired'
  currency: string
  subtotal: number
  discount_amount: number
  vat_amount: number
  total_amount: number
  cost_total: number
  gross_profit: number
  gross_margin_percent: number
  valid_until: string | null
  payment_terms_days: number
  deposit_required: number
  scope_notes: string | null
  exclusions: string | null
  assumptions: string | null
  terms_and_conditions: string | null
  internal_notes: string | null
  sent_at: string | null
  viewed_at: string | null
  accepted_at: string | null
  declined_at: string | null
  declined_reason: string | null
  created_by: string | null
  created_at: string
  updated_at: string
  // joined
  clients?: { name: string } | null
  client_deals?: { title: string } | null
}

export type CommercialQuoteLine = {
  id: string
  company_id: string
  quote_id: string
  sort_order: number
  section_heading: string | null
  item_type: 'material' | 'labour' | 'equipment' | 'subcontractor' | 'other' | 'heading'
  catalogue_item_id: string | null
  description: string
  unit: string
  quantity: number
  cost_price: number
  markup_percent: number
  unit_sell_price: number
  subtotal_cost: number
  subtotal_sell: number
  vat_rate: number
  vat_amount: number
  line_total: number
  is_optional: boolean
  is_excluded: boolean
}

export type CreditNote = {
  id: string
  company_id: string
  credit_note_number: string | null
  invoice_id: string | null
  client_id: string | null
  deal_id: string | null
  status: 'draft' | 'pending_approval' | 'approved' | 'applied' | 'voided'
  reason_code: string
  reason_notes: string | null
  currency: string
  subtotal: number
  vat_amount: number
  total_amount: number
  applied_amount: number
  refund_amount: number
  issue_date: string
  approved_by: string | null
  approved_at: string | null
  created_by: string | null
  created_at: string
  updated_at: string
  // joined
  finance_invoices?: { invoice_number: string | null } | null
  clients?: { name: string } | null
}

export type CustomerLedgerEntry = {
  id: string
  company_id: string
  client_id: string
  entry_type: 'invoice' | 'payment' | 'credit_note' | 'credit_applied' | 'refund' | 'adjustment'
  source_table: string | null
  source_id: string | null
  reference_number: string | null
  description: string | null
  debit: number
  credit: number
  entry_date: string
  created_at: string
}
