import { createServerClient } from '@supabase/ssr';
import { NextResponse, type NextRequest } from 'next/server';
import { getSupabasePublicConfig, hasSupabasePublicConfig } from './config';

// '/' is the public landing page; robots.txt and sitemap.xml are for crawlers.
// The offer, the privacy policy and the contacts must be readable before sign-up and payment.
const publicPaths = new Set(['/', '/pricing', '/oferta', '/privacy', '/contacts', '/login', '/register', '/forgot-password', '/reset-password', '/unsubscribe', '/robots.txt', '/sitemap.xml']);

// Google Search Console ownership file (public/google<token>.html). It must stay reachable.
const searchConsoleFile = /^\/google[0-9a-f]{8,32}\.html$/;

function isPublicPath(pathname: string) {
  return publicPaths.has(pathname) || pathname.startsWith('/auth/') || searchConsoleFile.test(pathname);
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

  return response;
}
