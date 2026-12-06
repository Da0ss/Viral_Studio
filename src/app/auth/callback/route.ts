import { type NextRequest, NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { getAppUrl } from '@/lib/supabase/config';
import { safeInternalPath } from '@/lib/auth/redirect';
import { RECOVERY_COOKIE, RECOVERY_MAX_AGE_SECONDS, RECOVERY_PATH, createRecoveryMarker, sessionIdFromAccessToken } from '@/lib/auth/recovery';

export async function GET(request: NextRequest) {
  const code = request.nextUrl.searchParams.get('code');
  const next = safeInternalPath(request.nextUrl.searchParams.get('next'));
  // Use the configured public origin rather than request.url. Next can
  // reconstruct request.url with an internal hostname that differs from the
  // browser's host; that would strand the host-only session cookie on redirect.
  let appUrl: string;
  try { appUrl = getAppUrl(); }
  catch { return NextResponse.json({ error: 'Authentication callback unavailable.' }, { status: 503 }); }
  if (code) {
    try {
      const supabase = await createClient();
      const { data, error } = await supabase.auth.exchangeCodeForSession(code);
      if (!error) {
        const response = NextResponse.redirect(new URL(next, appUrl));
        // Only a code exchanged for the password-reset destination proves a recovery link was used.
        const sessionId = sessionIdFromAccessToken(data?.session?.access_token);
        const marker = next === RECOVERY_PATH && data?.user?.id && sessionId ? createRecoveryMarker(data.user.id, sessionId) : null;
        if (marker) {
          response.cookies.set(RECOVERY_COOKIE, marker, { httpOnly: true, sameSite: 'lax', path: '/', maxAge: RECOVERY_MAX_AGE_SECONDS, secure: process.env.NODE_ENV === 'production' });
        }
        return response;
      }
    } catch {
      // Network/configuration failures must not disclose callback credentials.
    }
  }
  return NextResponse.redirect(new URL('/login?error=callback', appUrl));
}
