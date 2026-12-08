/** Office-side helpers for the digital forms: open one form, make its PDF. */
import type { SupabaseClient } from '@supabase/supabase-js'
import { companyLetterhead } from '@/lib/letterhead'
import { buildPpePdf, buildRegisterPdf } from '@/lib/forms-pdf'
import type { DailyCheckConfig, FormRecord, RegisterConfig } from '@/lib/digital-forms'

export type OfficeTemplate = { id: string; name: string; kind: 'form' | 'daily_check' | 'register'; config: DailyCheckConfig & RegisterConfig; created_at?: string }

export async function loadFormRecord(sb: SupabaseClient, id: string, templates: OfficeTemplate[]): Promise<FormRecord> {
  const { data, error } = await sb.from('workflow_form_submissions').select('*').eq('id', id).single()
  if (error || !data) throw error ?? new Error('Form not found.')
  const t = templates.find(x => x.id === (data as { template_id: string }).template_id)
  return { ...(data as object), kind: t?.kind ?? 'form', name: t?.name ?? 'Form', config: t?.config ?? {} } as FormRecord
}

/** Builds the PDF on the company letterhead and saves it. ID / phone numbers come from employee records. */
export async function saveFormPdf(sb: SupabaseClient, companyId: string, companyName: string, rec: FormRecord) {
  const lh = await companyLetterhead(sb, companyId, companyName)
  if (rec.kind === 'register') {
    const ids = (rec.data.attendees ?? []).map(a => a.employee_id).filter((x): x is string => !!x)
    const { data } = ids.length
      ? await sb.from('employees').select('id, id_number, phone, employee_number').in('id', ids)
      : { data: [] }
    const byId = new Map(((data as { id: string; id_number: string | null; phone: string | null; employee_number: string | null }[]) ?? []).map(e => [e.id, e]))
    buildRegisterPdf(lh, rec, eid => { const e = byId.get(eid); return e ? { id_number: e.id_number, phone: e.phone, number: e.employee_number } : null })
      .save(`Toolbox talk - ${rec.data.topic ?? ''} - ${rec.form_date}.pdf`)
  } else {
    buildPpePdf(lh, rec).save(`PPE check - ${rec.data.employee?.name ?? ''} - ${rec.form_date}.pdf`)
  }
}
