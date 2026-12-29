/**
 * A person's SARS details for the IRP5 (29 Dec 2026, BRS v25.3.0): what their ID number is, and the home address
 * in the parts SARS asks for. Shared by the year-end checks and the SARS details card.
 */
import { validSaId } from '@/lib/pdf-import'
import { SARS_COUNTRIES } from '@/lib/sars-countries'

export type IdType = 'sa_id' | 'passport' | 'asylum' | 'refugee'
export const ID_TYPES: readonly (readonly [IdType, string])[] = [['sa_id', 'SA ID'], ['passport', 'Passport'], ['asylum', 'Asylum seeker permit'], ['refugee', 'Refugee ID']]

export type SarsPersonFields = {
  id_number?: string | null; id_type?: string | null; passport_country?: string | null; address?: string | null
  res_unit?: string | null; res_complex?: string | null; res_street_number?: string | null; res_street?: string | null
  res_suburb?: string | null; res_city?: string | null; res_postal_code?: string | null; res_country?: string | null
}
export type ResAddress = { res_unit: string; res_complex: string; res_street_number: string; res_street: string; res_suburb: string; res_city: string; res_postal_code: string; res_country: string }
export const RES_LIMITS: Record<keyof ResAddress, number> = { res_unit: 8, res_complex: 26, res_street_number: 8, res_street: 26, res_suburb: 33, res_city: 21, res_postal_code: 10, res_country: 2 }

const s = (v: unknown) => String(v ?? '').trim()

/** What the ID number is: as HR chose it, else an SA ID when it is a valid 13-digit SA ID number. */
export function effectiveIdType(p: SarsPersonFields): IdType | null {
  if (p.id_type && ID_TYPES.some(([t]) => t === p.id_type)) return p.id_type as IdType
  return validSaId(s(p.id_number).replace(/\s+/g, '')) ? 'sa_id' : null
}

/** First guess at the address parts from a one-line address, e.g. "12 Main Road, Claremont, Cape Town, 7708". HR checks it. */
export function suggestAddress(line: string | null | undefined): Partial<ResAddress> {
  let parts = s(line).split(/\s*[,;\n]\s*/).map(x => x.trim()).filter(Boolean)
  if (!parts.length) return {}
  const out: Partial<ResAddress> = { res_country: 'ZA' }
  const last = parts[parts.length - 1]
  const pc = last.match(/\b(\d{4})$/)
  if (pc) {
    out.res_postal_code = pc[1]
    const rest = last.slice(0, last.length - 4).trim()
    parts = rest ? [...parts.slice(0, -1), rest] : parts.slice(0, -1)
  }
  parts = parts.filter(p => !/^(south africa|rsa|za)$/i.test(p))
  const unit = parts[0]?.match(/^(?:unit|flat|apartment|apt|no\.?)\s*([\w-]{1,8})$/i)
  if (unit) { out.res_unit = unit[1]; parts = parts.slice(1) }
  const street = parts[0]?.match(/^(\d+[A-Za-z]?)\s+(.+)$/)
  if (street) { out.res_street_number = street[1]; out.res_street = street[2] } else if (parts[0]) out.res_street = parts[0]
  const rest = parts.slice(1)
  if (rest.length === 1) out.res_city = rest[0]
  else if (rest.length >= 2) { out.res_suburb = rest[0]; out.res_city = rest[rest.length - 1] }
  for (const [k, max] of Object.entries(RES_LIMITS) as [keyof ResAddress, number][]) if (out[k] && out[k]!.length > max) out[k] = out[k]!.slice(0, max)
  return out
}

/** What SARS would reject about the person's ID and home address. Empty = fine. */
export function sarsPersonIssues(p: SarsPersonFields): { level: 'bad' | 'warn'; text: string; fixable: true }[] {
  const out: { level: 'bad' | 'warn'; text: string; fixable: true }[] = []
  const id = s(p.id_number).replace(/\s+/g, '')
  const type = effectiveIdType(p)
  if (!id) out.push({ level: 'bad', text: 'No ID or passport number', fixable: true })
  else if (!type) out.push({ level: 'bad', text: /^\d{13}$/.test(id) ? `ID number ${id} is not a valid SA ID number` : `"${id}" is not an SA ID: choose the ID type (passport, asylum seeker or refugee)`, fixable: true })
  else if (type === 'sa_id' && !validSaId(id)) out.push({ level: 'bad', text: `ID number ${id} is not a valid SA ID number`, fixable: true })
  else if (type === 'passport') {
    if (id.length < 6) out.push({ level: 'bad', text: 'Passport number must be at least 6 characters', fixable: true })
    if (!SARS_COUNTRIES.some(c => c[2] === p.passport_country)) out.push({ level: 'bad', text: 'Passport country missing', fixable: true })
  }
  const country = s(p.res_country) || 'ZA'
  if (!s(p.res_street)) out.push({ level: 'bad', text: s(p.address) ? 'Home address not split into street, suburb / city and postal code' : 'No home address', fixable: true })
  else {
    if (!s(p.res_suburb) && !s(p.res_city)) out.push({ level: 'bad', text: 'Home address needs a suburb or city', fixable: true })
    if (country === 'ZA' && (!/^\d{4}$/.test(s(p.res_postal_code)) || s(p.res_postal_code) === '0000')) out.push({ level: 'bad', text: 'Home address needs a 4-digit postal code', fixable: true })
  }
  return out
}
