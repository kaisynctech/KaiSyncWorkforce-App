import { describe, expect, it } from 'vitest'
import { matchesPerson } from './overtime-days'

const p = { name: 'Bongani', surname: 'Khumalo', employee_number: 'IV-0303' }

describe('matchesPerson', () => {
  it('finds a person by name in either order, as the list shows it, or by number', () => {
    expect(matchesPerson(p, 'Bongani Khumalo')).toBe(true)
    expect(matchesPerson(p, 'Khumalo, Bongani')).toBe(true)
    expect(matchesPerson(p, 'khum')).toBe(true)
    expect(matchesPerson(p, 'iv-0303')).toBe(true)
    expect(matchesPerson(p, '')).toBe(true)
    expect(matchesPerson(p, 'Khumalo, Fatima')).toBe(false)
  })
})
