import { describe, expect, it } from 'vitest'
import {
  PAYROLL_SETTINGS_DEFAULTS,
  prefsToPayrollSettings,
  payrollSettingsToPrefs,
} from '@/lib/payroll-settings'

describe('prefsToPayrollSettings / payrollSettingsToPrefs', () => {
  it('merges defaults when prefs empty', () => {
    const s = prefsToPayrollSettings('co-1', {})
    expect(s.company_id).toBe('co-1')
    expect(s.overtime_multiplier).toBe(PAYROLL_SETTINGS_DEFAULTS.overtime_multiplier)
    expect(s.uif_enabled).toBe(true)
  })

  it('round-trips key preference fields', () => {
    const s = prefsToPayrollSettings('co-1', {
      overtime_multiplier: 2,
      uif_rate_percent: 1.5,
      default_paye_rate_percent: 20,
      use_sars_tax_tables: true,
    })
    expect(s.overtime_multiplier).toBe(2)
    expect(s.uif_rate_percent).toBe(1.5)
    expect(s.default_paye_rate_percent).toBe(20)
    expect(s.use_sars_tax_tables).toBe(true)

    const prefs = payrollSettingsToPrefs(s)
    expect(prefs.overtime_multiplier).toBe(2)
    expect(prefs.payroll_uif_rate_percent).toBe(1.5)
    expect(prefs.uif_rate_percent).toBe(1.5)
    expect(prefs.payroll_use_sars_tax_tables).toBe(true)
  })

  it('always pays public holidays not worked (BCEA s18): an old off value is ignored', () => {
    const s = prefsToPayrollSettings('co-1', { pay_salary_on_public_holidays: false, pay_hourly_on_public_holidays: false })
    expect(s.pay_salary_on_public_holidays).toBe(true)
    expect(s.pay_hourly_on_public_holidays).toBe(true)
    const prefs = payrollSettingsToPrefs({ ...s, pay_hourly_on_public_holidays: false })
    expect(prefs.pay_hourly_on_public_holidays).toBe(true)
    expect(prefs.payroll_pay_hourly_public_holidays).toBe(true)
  })
})
