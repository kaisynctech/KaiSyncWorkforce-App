/**
 * Mirrors KaiFlow.Timesheets.Services.EmployeeAccountRouting
 * and Employee.UsesCompanyDashboard
 */

import { isCompanyDashboardAccess } from '@/lib/employee-taxonomy'

export const AUTH_ROUTES = {
  idEntry: '/auth/id-entry',
  companyPicker: '/auth/company-selector',
  mandatoryPassword: '/auth/mandatory-password',
  emailOtp: '/auth/email-otp',
  forgotPassword: '/auth/forgot-password',
  selfRegister: '/auth/employee-register',
  registerVerify: '/auth/employee-register-verify',
  linkCompany: '/auth/link-company',
  registrationStatus: '/auth/registration-status',
  inviteComplete: '/auth/invite-complete',
  hrSignIn: '/auth/hr-sign-in',
  employeeDashboard: '/dashboard/employee/overview',
  hrDashboard: '/dashboard/overview',
} as const

/** Owner, HR, or Manager — company (HR) dashboard. Legacy hr_admin/admin map to HR. */
export function usesCompanyDashboard(accessLevel: string | null | undefined): boolean {
  return isCompanyDashboardAccess(accessLevel)
}

/**
 * Which screens a signed-in person gets. The company dashboard needs an email login (it reads with the
 * person's own account), so anyone signed in with a company code + login code gets the employee screens,
 * whatever their access level: managers and admins with only a code could not clock in before (29 Dec 2026).
 */
export function usesEmployeeShell(accessLevel: string | null | undefined, signedInWithCode: boolean): boolean {
  return signedInWithCode || !usesCompanyDashboard(accessLevel)
}

/** Where a company-code sign-in goes: always the employee home (see usesEmployeeShell). */
export function routeAfterCodeSignIn(): string {
  return AUTH_ROUTES.employeeDashboard
}

export function routeAfterCompanySelected(accessLevel: string | null | undefined): string {
  return usesCompanyDashboard(accessLevel)
    ? AUTH_ROUTES.hrDashboard
    : AUTH_ROUTES.employeeDashboard
}

/**
 * After email/OTP sign-in when password is not ready → mandatory password.
 * When password is ready, prefer `resolvePostAuthRoute` (single membership
 * enters the dashboard; several open the company picker).
 */
export function routeAfterEmailSignIn(loginPasswordReady: boolean): string {
  if (!loginPasswordReady) return AUTH_ROUTES.mandatoryPassword
  return AUTH_ROUTES.companyPicker
}
