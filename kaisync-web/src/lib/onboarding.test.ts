import { describe, expect, it } from 'vitest'
import { automaticChecks, onboardingProgress } from './onboarding'

describe('onboarding checks', () => {
  it('works out each check from what is held', () => {
    const c = automaticChecks({ id_number: '8001015009087', tax_number: '', bank_account: '123', bank_branch_code: '250655', res_street: 'Main Road', res_city: 'Cape Town', hourly_rate: 50, branch_id: 'b', manager_id: null, user_id: null, employment_type: 'contract' }, ['contract', 'ID Document'])
    expect(Object.fromEntries(c.map(x => [x.key, x.done]))).toEqual({ id: true, tax: false, bank: true, address: true, pay: true, branch: true, manager: false, contract_doc: true, id_doc: true, contract_end: false, login: false })
  })
  it('no contract end check for permanent staff; progress counts company items', () => {
    const c = automaticChecks({ employment_type: 'permanent' }, [])
    expect(c.some(x => x.key === 'contract_end')).toBe(false)
    expect(onboardingProgress(c, ['a', 'b'], new Set(['a']))).toEqual({ done: 1, total: c.length + 2 })
  })
})
