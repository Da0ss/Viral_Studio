import { createServerClient } from '@supabase/ssr';
import { NextResponse, type NextRequest } from 'next/server';
import { getSupabasePublicConfig, hasSupabasePublicConfig } from './config';
import { MFA_NONE_COOKIE, MFA_PATH, createMfaNoneMarker, hasVerifiedTotp, mfaNoneCookieOptions, verifyMfaNoneMarker } from '@/lib/auth/mfa-gate';

// Only the app's own sections need a session. Every other path, including an unknown one, is public,
// so a mistyped address shows the 404 page and not the sign-in form. Pages still check the user themselves.
const protectedPrefixes = ['/admin', '/billing', '/cabinet', '/change-password', '/create', '/generations', '/media', '/notifications', '/onboarding', '/profile', '/projects', '/team'];

export function isPublicPath(pathname: string) {
  if (pathname === '/api' || pathname.startsWith('/api/')) return false;
  return !protectedPrefixes.some(prefix => pathname === prefix || pathname.startsWith(`${prefix}/`));
}

// Auth answers 401/403 or session_not_found when the session was revoked or has expired.
function isMissingSession(error: unknown) {
  if (!error || typeof error !== 'object') return false;
  const { status, code, name } = error as { status?: number; code?: string; name?: string };
  return status === 401 || status === 403 || code === 'session_not_found' || code === 'refresh_token_not_found'
    || name === 'AuthSessionMissingError';
}

function redirectWithSession(url: URL, response: NextResponse) {
  const redirect = NextResponse.redirect(url);
  response.cookies.getAll().forEach((cookie) => redirect.cookies.set(cookie));
  // Preserve Auth cache controls, but not Next's internal continuation/request
  // headers: carrying x-middleware-next into a redirect can continue routing.
  for (const key of ['cache-control', 'expires', 'pragma']) {
    const value = response.headers.get(key);
    if (value) redirect.headers.set(key, value);
  }
  return redirect;
}

// The admin's own code page keeps its flow: it asks for the code itself.
const mfaExemptPaths = ['/admin/mfa'];

/** A signed-in account with an authenticator app still owes the code: pages go to the code page, the API answers 401. */
function codeRequired(request: NextRequest, response: NextResponse, unavailable = false) {
  const pathname = request.nextUrl.pathname;
  if (pathname.startsWith('/api/')) {
    const denied = NextResponse.json(
      { error: unavailable ? 'msg.common.serviceUnavailable' : 'msg.auth.mfaRequired' },
      { status: unavailable ? 503 : 401, headers: { 'Cache-Control': 'no-store' } },
    );
    response.cookies.getAll().forEach(cookie => denied.cookies.set(cookie));
    return denied;
  }
  const codeUrl = request.nextUrl.clone();
  codeUrl.pathname = MFA_PATH;
  codeUrl.search = '';
  codeUrl.searchParams.set('next', `${pathname}${request.nextUrl.search}`);
  return redirectWithSession(codeUrl, response);
}

export async function updateSession(request: NextRequest) {
  const pathname = request.nextUrl.pathname;
  let response = NextResponse.next({ request });

  // Machine-to-machine auth is enforced by this exact handler, not user cookies.
  // Never expand this to a prefix covering other internal/API routes.
  if (pathname === '/api/internal/workers' || pathname === '/api/internal/worker-metrics' || pathname === '/api/billing/stripe-webhook') return response;

  if (!hasSupabasePublicConfig()) {
    if (pathname.startsWith('/api/')) return NextResponse.json({ error: 'msg.common.serviceUnavailable' }, { status: 503, headers: { 'Cache-Control': 'no-store' } });
    if (!isPublicPath(pathname)) {
      const loginUrl = request.nextUrl.clone();
      loginUrl.pathname = '/login';
      loginUrl.searchParams.set('error', 'configuration');
      return redirectWithSession(loginUrl, response);
    }
    return response;
  }

  const { url, anonKey } = getSupabasePublicConfig();
  const supabase = createServerClient(
    url,
    anonKey,
    {
      cookies: {
        getAll: () => request.cookies.getAll(),
        setAll(cookiesToSet, headers) {
          cookiesToSet.forEach(({ name, value }) => request.cookies.set(name, value));
          response = NextResponse.next({ request });
          cookiesToSet.forEach(({ name, value, options }) => response.cookies.set(name, value, options));
          Object.entries(headers).forEach(([name, value]) => response.headers.set(name, value));
        },
      },
    },
  );

  // Keep this immediately after client creation: it validates and refreshes the JWT.
  const { data } = await supabase.auth.getClaims();
  const user = data?.claims?.sub;

  if (!user && !isPublicPath(pathname)) {
    if (pathname.startsWith('/api/')) {
      const denied = NextResponse.json({ error: 'msg.auth.signInAgain' }, { status: 401, headers: { 'Cache-Control': 'no-store' } });
      response.cookies.getAll().forEach(cookie => denied.cookies.set(cookie));
      return denied;
    }
    const loginUrl = request.nextUrl.clone();
    loginUrl.pathname = '/login';
    loginUrl.searchParams.set('next', `${pathname}${request.nextUrl.search}`);
    return redirectWithSession(loginUrl, response);
  }

  if (user && (pathname === '/login' || pathname === '/register')) {
    // getClaims checks only the JWT signature. After a sign-out elsewhere the session is gone on
    // the server, but the JWT stays valid until it expires. Pages read the user with getUser and
    // send such a user to /login; sending them back into the app from here would loop.
    const { data: confirmed, error } = await supabase.auth.getUser();
    if (!confirmed.user) {
      // The session no longer exists: drop the stale cookies so the sign-in form works.
      if (isMissingSession(error)) await supabase.auth.signOut({ scope: 'local' });
      return response;
    }
    const appUrl = request.nextUrl.clone();
    appUrl.pathname = '/create';
    return redirectWithSession(appUrl, response);
  }

  // Two-factor sign-in: a session signed in with the password only (aal1) may not open the app
  // while the account has a verified authenticator app. The JWT does not say whether a factor exists,
  // so ask the Auth server, and remember a "no factor" answer for this session in a signed cookie.
  const claims = data?.claims;
  if (user && claims?.aal !== 'aal2' && !isPublicPath(pathname) && !mfaExemptPaths.includes(pathname)) {
    const sessionId = typeof claims?.session_id === 'string' ? claims.session_id : undefined;
    if (!verifyMfaNoneMarker(request.cookies.get(MFA_NONE_COOKIE)?.value, user, sessionId)) {
      const { data: confirmed, error } = await supabase.auth.getUser();
      if (confirmed.user) {
        if (hasVerifiedTotp(confirmed.user)) return codeRequired(request, response);
        const marker = sessionId ? createMfaNoneMarker(user, sessionId) : null;
        if (marker) response.cookies.set(MFA_NONE_COOKIE, marker, mfaNoneCookieOptions);
      } else if (!isMissingSession(error)) {
        // Auth could not answer: fail closed. The code page explains and lets the user retry.
        return codeRequired(request, response, true);
      }
      // A session that no longer exists: the page itself sends the user to sign in.
    }
  }

  return response;
}
