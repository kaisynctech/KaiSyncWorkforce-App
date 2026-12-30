import { describe, expect, it } from 'vitest'
import { certificateRows, numberInWords, randInWords } from './certificate-of-service'

describe('certificate of service', () => {
  it('amounts in words', () => {
    expect(numberInWords(0)).toBe('zero')
    expect(numberInWords(15)).toBe('fifteen')
    expect(numberInWords(105)).toBe('one hundred and five')
    expect(numberInWords(1005)).toBe('one thousand and five')
    expect(numberInWords(34900)).toBe('thirty-four thousand nine hundred')
    expect(numberInWords(1250000)).toBe('one million two hundred and fifty thousand')
    expect(randInWords(34900.5)).toBe('Thirty-four thousand nine hundred rand and fifty cents')
    expect(randInWords(27.01)).toBe('Twenty-seven rand and one cent')
  })
  it('has everything section 42 asks for; the reason only when the employee asked', () => {
    const base = {
      employeeName: 'Ruth du Plessis', idNumber: '9001015009087', employerName: 'Ironvale Construction', employerAddress: '1 Test Street, Pretoria',
      sector: null, started: '2020-03-01', ended: '2026-12-29', job: 'Site administrator', pay: 22000, per: 'month' as const,
      reason: null, other: null, signedBy: 'Thandi Nkosi', designation: 'HR manager', issued: '2026-12-31',
    }
    const rows = certificateRows(base).map(r => r[0])
    expect(rows).toEqual(['Employee', 'Employer', 'Employer address', 'Bargaining council or sectoral determination', 'Employed from', 'Employed until', 'Job title / work done', 'Pay on the last day'])
    expect(certificateRows(base)[7][1]).toBe('R 22 000,00 a month (Twenty-two thousand rand)')
    expect(certificateRows({ ...base, reason: 'Resigned' }).map(r => r[0])).toContain('Reason for leaving (asked for by the employee)')
  })
})
