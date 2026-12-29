import { describe, expect, it } from 'vitest'
import { routeAfterCodeSignIn, routeAfterCompanySelected, usesEmployeeShell } from './employee-routing'

describe('which screens a person gets', () => {
  it('login code: always the employee screens, also for managers, admins and HR', () => {
    for (const level of ['employee', 'manager', 'admin', 'hr', 'owner', null]) {
      expect(usesEmployeeShell(level, true)).toBe(true)
    }
    expect(routeAfterCodeSignIn()).toBe('/dashboard/employee/overview')
  })
  it('email login: managers and up keep the company dashboard, employees the employee screens', () => {
    expect(usesEmployeeShell('manager', false)).toBe(false)
    expect(usesEmployeeShell('owner', false)).toBe(false)
    expect(usesEmployeeShell('hr', false)).toBe(false)
    expect(usesEmployeeShell('employee', false)).toBe(true)
    expect(routeAfterCompanySelected('manager')).toBe('/dashboard/overview')
    expect(routeAfterCompanySelected('employee')).toBe('/dashboard/employee/overview')
  })
})
