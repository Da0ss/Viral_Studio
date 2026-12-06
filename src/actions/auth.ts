'use server';

import { revalidatePath } from 'next/cache';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import type { Route } from 'next';
import { createClient } from '@/lib/supabase/server';
import { getAppUrl } from '@/lib/supabase/config';
import { safeInternalPath } from '@/lib/auth/redirect';
import { RECOVERY_COOKIE, verifyRecoveryMarker } from '@/lib/auth/recovery';
import type { AuthState } from '@/lib/auth/types';
import { queueAnalyticsEvent } from '@/lib/analytics-cookie';

const configurationMessage = 'msg.auth.notConfigured';

async function getAuthClient() {
  try {
    return await createClient();
  } catch {
    return null;
  }
}

function credentials(formData: FormData) {
  const email = String(formData.get('email') || '').trim().toLowerCase();
  const password = String(formData.get('password') || '');
  if (!/^\S+@\S+\.\S+$/.test(email)) return { error: 'msg.auth.invalidEmail' };
  if (password.length < 8) return { error: 'msg.auth.passwordTooShort' };
  return { email, password };
}

function nextPath(formData: FormData): Route {
  return safeInternalPath(formData.get('next')) as Route;
}

export async function login(_: AuthState, formData: FormData): Promise<AuthState> {
  const input = credentials(formData);
  if ('error' in input) return input;
  const supabase = await getAuthClient();
  if (!supabase) return { error: configurationMessage };
  try {
    const { error } = await supabase.auth.signInWithPassword(input);
    if (error) return { error: 'msg.auth.invalidCredentials' };
  } catch { return { error: 'msg.auth.loginNetworkFailed' }; }
  await queueAnalyticsEvent('login');
  revalidatePath('/', 'layout');
  redirect(nextPath(formData));
}

export async function register(_: AuthState, formData: FormData): Promise<AuthState> {
  const input = credentials(formData);
  if ('error' in input) return input;
  const next = nextPath(formData);
  const supabase = await getAuthClient();
  if (!supabase) return { error: configurationMessage };
  try {
    const callbackUrl = new URL('/auth/callback', getAppUrl());
    callbackUrl.searchParams.set('next', next);
    const { data, error } = await supabase.auth.signUp({
      ...input,
      options: { emailRedirectTo: callbackUrl.toString() },
    });
    if (error) return { error: 'msg.auth.registerFailed' };
    if (!data.session) return { success: 'msg.auth.confirmEmail' };
  } catch { return { error: 'msg.auth.registerNetworkFailed' }; }
  await queueAnalyticsEvent('sign_up');
  revalidatePath('/', 'layout');
  redirect(next);
}

export async function requestPasswordReset(_: AuthState, formData: FormData): Promise<AuthState> {
  const email = String(formData.get('email') || '').trim().toLowerCase();
  if (!/^\S+@\S+\.\S+$/.test(email)) return { error: 'msg.auth.invalidEmail' };
  const supabase = await getAuthClient();
  if (!supabase) return { error: configurationMessage };
  try {
    await supabase.auth.resetPasswordForEmail(email, { redirectTo: `${getAppUrl()}/auth/callback?next=/reset-password` });
  } catch { /* Preserve the same non-enumerating response for transport failures. */ }
  // Redirect (outside the try/catch) instead of returning state: the PKCE verifier cookie set by
  // resetPasswordForEmail makes Next treat this action as revalidating, which left useActionState pending.
  redirect('/forgot-password?sent=1' as Route);
}

/** Password reset: only a session created by a recovery link (marker set in /auth/callback) may skip the current password. */
export async function updatePassword(_: AuthState, formData: FormData): Promise<AuthState> {
  const password = String(formData.get('password') || '');
  if (password.length < 8) return { error: 'msg.auth.passwordTooShort' };
  const supabase = await getAuthClient();
  if (!supabase) return { error: configurationMessage };
  try {
    const store = await cookies();
    const { data: { user }, error: userError } = await supabase.auth.getUser();
    if (userError || !user) return { error: 'msg.auth.resetSessionExpired' };
    // The marker is an HMAC-signed, expiring token bound to this user id and session id (JWT claim); a forged, foreign or other-session cookie fails.
    const { data: claimsData } = await supabase.auth.getClaims();
    const sessionId = typeof claimsData?.claims?.session_id === 'string' ? claimsData.claims.session_id : undefined;
    if (!verifyRecoveryMarker(store.get(RECOVERY_COOKIE)?.value, user.id, sessionId)) return { error: 'msg.auth.resetSessionExpired' };
    const { error } = await supabase.auth.updateUser({ password });
    if (error) return { error: 'msg.auth.passwordFailed' };
    store.delete(RECOVERY_COOKIE);
    return { success: 'msg.auth.passwordUpdated' };
  } catch { return { error: 'msg.auth.passwordNetworkFailed' }; }
}

/** Profile password change: an ordinary session must prove knowledge of the current password. */
export async function changePassword(_: AuthState, formData: FormData): Promise<AuthState> {
  const password = String(formData.get('password') || '');
  const currentPassword = String(formData.get('currentPassword') || '');
  if (password.length < 8) return { error: 'msg.auth.passwordTooShort' };
  if (!currentPassword) return { error: 'msg.auth.currentPasswordWrong' };
  const supabase = await getAuthClient();
  if (!supabase) return { error: configurationMessage };
  try {
    const { data: { user }, error: userError } = await supabase.auth.getUser();
    if (userError || !user?.email) return { error: 'msg.auth.sessionExpired' };
    const { error: verifyError } = await supabase.auth.signInWithPassword({ email: user.email, password: currentPassword });
    if (verifyError) return { error: 'msg.auth.currentPasswordWrong' };
    const { error } = await supabase.auth.updateUser({ password });
    if (error) return { error: 'msg.auth.passwordFailed' };
    return { success: 'msg.auth.passwordUpdated' };
  } catch { return { error: 'msg.auth.passwordNetworkFailed' }; }
}

export async function logout() {
  const supabase = await getAuthClient();
  try { (await cookies()).delete(RECOVERY_COOKIE); } catch { /* cookie store unavailable: marker expires on its own */ }
  if (supabase) await supabase.auth.signOut();
  revalidatePath('/', 'layout');
  redirect('/login');
}
