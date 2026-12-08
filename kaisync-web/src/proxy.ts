import { createServerClient } from '@supabase/ssr'
import { NextResponse, type NextRequest } from 'next/server'

export async function proxy(request: NextRequest) {
  const pathname = request.nextUrl.pathname

  // Client / contractor / tenant portals use code-auth (localStorage), not Supabase JWT,
  // and never read the user below — skip the Supabase round trips for them.
  if (
    pathname.startsWith('/client-portal')
    || pathname.startsWith('/contractor-portal')
    || pathname.startsWith('/tenant-portal')
    || pathname.startsWith('/d/')
  ) {
    return NextResponse.next({ request })
  }

  let supabaseResponse = NextResponse.next({ request })

  const supabase = createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      cookies: {
        getAll() {
          return request.cookies.getAll()
        },
        setAll(cookiesToSet) {
          cookiesToSet.forEach(({ name, value }) => request.cookies.set(name, value))
          supabaseResponse = NextResponse.next({ request })
          cookiesToSet.forEach(({ name, value, options }) =>
            supabaseResponse.cookies.set(name, value, options)
          )
        },
      },
    }
  )

  let user = null
  try {
    const { data } = await supabase.auth.getUser()
    user = data.user
  } catch {
    // Network error or invalid token — treat as unauthenticated and let
    // client-side auth handle it rather than crashing the middleware.
  }
  if (!user && pathname.startsWith('/dashboard')) {
    // Code-auth sessions live in localStorage (kf_cs) and are invisible to middleware.
    // Allow dashboard through; dashboard/layout.tsx enforces JWT or valid code session.
    return supabaseResponse
  }

  // Access-level routing guard
  if (user && pathname.startsWith('/dashboard')) {
    const { data: emp } = await supabase
      .from('employees')
      .select('access_level, is_active, registration_status')
      .eq('user_id', user.id)
      .maybeSingle()

    const isEmployee = emp?.access_level === 'employee'
    const isHR = emp?.access_level &&
      ['owner', 'hr_admin', 'admin', 'hr', 'manager'].includes(emp.access_level)

    // Must not match `/dashboard/employees` (HR list) — only the employee portal.
    const isEmployeePortalPath =
      pathname === '/dashboard/employee' || pathname.startsWith('/dashboard/employee/')

    // Pure employees can only access employee portal + shared pages
    if (isEmployee &&
        !isEmployeePortalPath &&
        !pathname.startsWith('/dashboard/profile') &&
        !pathname.startsWith('/dashboard/messages')) {
      return NextResponse.redirect(new URL('/dashboard/employee/overview', request.url))
    }
    // HR/managers cannot access employee portal routes, except the forms screens
    // (office staff also do their PPE check, run toolbox talks and sign registers).
    const isSharedFormsPath = pathname === '/dashboard/employee/forms' || pathname.startsWith('/dashboard/employee/forms/')
    if (isHR && isEmployeePortalPath && !isSharedFormsPath) {
      return NextResponse.redirect(new URL('/dashboard/overview', request.url))
    }
  }

  return supabaseResponse
}

export const config = {
  // Public files carry no signed-in content: no Supabase work for them
  // (service worker, icons, manifest, marketing pages and their assets).
  matcher: [
    '/((?!_next/static|_next/image|favicon.ico|api/|sw\\.js|manifest\\.webmanifest|robots\\.txt|sitemap\\.xml|icons/|assets/|.*\\.(?:html|css|js|svg|png|jpg|jpeg|gif|webp|ico|txt|xml|json|webmanifest|map)$).*)',
  ],
}
