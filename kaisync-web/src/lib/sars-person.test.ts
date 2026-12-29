import { describe, expect, it } from 'vitest'
import { effectiveIdType, sarsPersonIssues, suggestAddress } from './sars-person'

const addr = { res_street_number: '12', res_street: 'Main Road', res_suburb: 'Claremont', res_city: 'Cape Town', res_postal_code: '7708' }

describe('suggestAddress', () => {
  it('splits a common one-line address', () => {
    expect(suggestAddress('12 Main Road, Claremont, Cape Town, 7708')).toEqual({ res_country: 'ZA', res_street_number: '12', res_street: 'Main Road', res_suburb: 'Claremont', res_city: 'Cape Town', res_postal_code: '7708' })
    expect(suggestAddress('Unit 5, 3 Oak Ave, Soweto 1804')).toEqual({ res_country: 'ZA', res_unit: '5', res_street_number: '3', res_street: 'Oak Ave', res_city: 'Soweto', res_postal_code: '1804' })
    expect(suggestAddress('Plot 7 Farm Road; Bronkhorstspruit; Gauteng; South Africa')).toMatchObject({ res_street: 'Plot 7 Farm Road', res_suburb: 'Bronkhorstspruit', res_city: 'Gauteng' })
    expect(suggestAddress('')).toEqual({})
  })
  it('keeps parts within SARS lengths', () => {
    expect(suggestAddress('1 A very very long street name that goes on, X')!.res_street!.length).toBeLessThanOrEqual(26)
  })
})

describe('effectiveIdType and sarsPersonIssues', () => {
  it('a valid SA ID with a full address is fine', () => {
    expect(effectiveIdType({ id_number: '8001015009087' })).toBe('sa_id')
    expect(sarsPersonIssues({ id_number: '8001015009087', ...addr })).toEqual([])
  })
  it('flags ID problems', () => {
    expect(sarsPersonIssues({ id_number: '', ...addr })[0].text).toBe('No ID or passport number')
    expect(sarsPersonIssues({ id_number: '8001015009088', ...addr })[0].text).toMatch(/not a valid SA ID/)
    expect(sarsPersonIssues({ id_number: 'FN123456', ...addr })[0].text).toMatch(/choose the ID type/)
    expect(sarsPersonIssues({ id_number: 'FN123456', id_type: 'passport', ...addr }).map(i => i.text)).toEqual(['Passport country missing'])
    expect(sarsPersonIssues({ id_number: 'FN123456', id_type: 'passport', passport_country: 'ZWE', ...addr })).toEqual([])
    expect(sarsPersonIssues({ id_number: 'FN12', id_type: 'passport', passport_country: 'ZWE', ...addr })[0].text).toMatch(/at least 6/)
  })
  it('flags address problems', () => {
    const id = { id_number: '8001015009087' }
    expect(sarsPersonIssues({ ...id })[0].text).toBe('No home address')
    expect(sarsPersonIssues({ ...id, address: '12 Main Road' })[0].text).toMatch(/not split/)
    expect(sarsPersonIssues({ ...id, ...addr, res_suburb: '', res_city: '' })[0].text).toMatch(/suburb or city/)
    expect(sarsPersonIssues({ ...id, ...addr, res_postal_code: '0000' })[0].text).toMatch(/4-digit postal code/)
    expect(sarsPersonIssues({ ...id, ...addr, res_postal_code: 'SW1A', res_country: 'GB' })).toEqual([])
  })
})
