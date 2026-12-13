'use server';

import { revalidatePath } from 'next/cache';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import type { Route } from 'next';
import { createClient as createVerifierClient } from '@supabase/supabase-js';
import { createClient } from '@/lib/supabase/server';
import { getAppUrl, getSupabasePublicConfig } from '@/lib/supabase/config';
import { safeInternalPath } from '@/lib/auth/redirect';
import { PASSWORD_CHANGE_COOKIE, PASSWORD_CHANGE_MAX_AGE_SECONDS, PASSWORD_CHANGE_PATH, RECOVERY_COOKIE, RECOVERY_MAX_AGE_SECONDS, RECOVERY_PATH, createPasswordChangeMarker, createRecoveryMarker, sessionIdFromAccessToken, verifyPasswordChangeMarker, verifyRecoveryMarker } from '@/lib/auth/recovery';
import type { AuthState } from '@/lib/auth/types';
import { totpFactorRequiredForPasswordChange } from '@/lib/auth/password-mfa';
import { queueAnalyticsEvent } from '@/lib/analytics-cookie';
import { MFA_NONE_COOKIE, MFA_PATH, createMfaNoneMarker, hasVerifiedTotp, mfaNoneCookieOptions } from '@/lib/auth/mfa-gate';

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
  let needsCode = false;
  try {
    const { data, error } = await supabase.auth.signInWithPassword(input);
    if (error) return { error: 'msg.auth.invalidCredentials', code: 'invalid_credentials' };
    // The sign-in answer comes from the Auth server, so it says whether the account has an authenticator app.
    needsCode = hasVerifiedTotp(data?.user);
    const sessionId = sessionIdFromAccessToken(data?.session?.access_token);
    const marker = !needsCode && data?.user && sessionId ? createMfaNoneMarker(data.user.id, sessionId) : null;
    // Only saves the proxy one Auth call; without it the proxy asks the Auth server itself.
    if (marker) {
      try { (await cookies()).set(MFA_NONE_COOKIE, marker, mfaNoneCookieOptions); } catch { /* cookie store unavailable */ }
    }
  } catch { return { error: 'msg.auth.loginNetworkFailed' }; }
  await queueAnalyticsEvent('login');
  revalidatePath('/', 'layout');
  // Redirect outside try/catch: redirect() throws by design.
  if (needsCode) redirect(`${MFA_PATH}?${new URLSearchParams({ next: nextPath(formData) })}` as Route);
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
    if (error) {
      // With email confirmation off, GoTrue answers a repeated sign-up with user_already_exists.
      if (error.code === 'user_already_exists') return { error: 'msg.auth.accountExists', code: 'account_exists' };
      return { error: error.status === 429 ? 'msg.auth.emailRateLimited' : 'msg.auth.registerFailed' };
    }
    // With email confirmation on, GoTrue answers a repeated sign-up on a confirmed address with 200,
    // a placeholder user with no identities, and sends no email. Say so instead of "check your email".
    if (data.user && Array.isArray(data.user.identities) && data.user.identities.length === 0) return { error: 'msg.auth.accountExists', code: 'account_exists' };
    if (!data.session) return { success: 'msg.auth.confirmEmail', code: 'confirm_email', email: input.email };
  } catch { return { error: 'msg.auth.registerNetworkFailed' }; }
  await queueAnalyticsEvent('sign_up');
  revalidatePath('/', 'layout');
  redirect(next);
}

/**
 * Sign-up, step 2: verifies the code from the confirmation email (`{{ .Token }}` in the Confirm signup template)
 * on the user's own (cookie) client, which confirms the address and signs them in.
 * The confirmation link in the same email still works through /auth/callback.
 */
export async function verifySignupCode(_: AuthState, formData: FormData): Promise<AuthState> {
  const email = String(formData.get('email') || '').trim().toLowerCase();
  const code = String(formData.get('code') || '').replace(/\s+/g, '');
  if (!/^\S+@\S+\.\S+$/.test(email)) return { error: 'msg.auth.invalidEmail' };
  if (!code) return { error: 'msg.auth.codeRequired' };
  if (!/^\d{6,10}$/.test(code)) return { error: 'msg.auth.codeInvalid' };
  const supabase = await getAuthClient();
  if (!supabase) return { error: configurationMessage };
  try {
    const { data, error } = await supabase.auth.verifyOtp({ email, token: code, type: 'email' });
    if (error || !data?.session) return { error: error?.status === 429 ? 'msg.auth.rateLimited' : 'msg.auth.codeInvalid' };
  } catch { return { error: 'msg.auth.registerNetworkFailed' }; }
  await queueAnalyticsEvent('sign_up');
  revalidatePath('/', 'layout');
  // The dialog shows the verified code for a moment, then opens this path itself.
  return { success: 'msg.auth.codeVerified', redirectTo: nextPath(formData) };
}

/**
 * Sends the sign-up confirmation email again, from the "check your email" screen.
 * GoTrue limits how often it sends; a 429 (over_email_send_rate_limit) gets its own message.
 */
export async function resendConfirmation(_: AuthState, formData: FormData): Promise<AuthState> {
  const email = String(formData.get('email') || '').trim().toLowerCase();
  if (!/^\S+@\S+\.\S+$/.test(email)) return { error: 'msg.auth.invalidEmail' };
  const supabase = await getAuthClient();
  if (!supabase) return { error: configurationMessage };
  try {
    const callbackUrl = new URL('/auth/callback', getAppUrl());
    callbackUrl.searchParams.set('next', nextPath(formData));
    const { error } = await supabase.auth.resend({ type: 'signup', email, options: { emailRedirectTo: callbackUrl.toString() } });
    if (error) return { error: error.status === 429 ? 'msg.auth.emailRateLimited' : 'msg.auth.resendFailed' };
  } catch { return { error: 'msg.auth.resendFailed' }; }
  return { success: 'msg.auth.confirmResent' };
}

/**
 * Forgot password, step 1: emails a one-time code (email OTP, `{{ .Token }}` in the Magic Link template).
 * Sent on a throwaway client, so no PKCE verifier cookie is written and the form keeps its state.
 * The answer is the same whether or not the account exists, and on provider or transport failure (non-enumerating).
 */
export async function requestPasswordReset(_: AuthState, formData: FormData): Promise<AuthState> {
  const email = String(formData.get('email') || '').trim().toLowerCase();
  if (!/^\S+@\S+\.\S+$/.test(email)) return { error: 'msg.auth.invalidEmail' };
  const supabase = await getAuthClient();
  if (!supabase) return { error: configurationMessage };
  try {
    await createThrowawayClient().auth.signInWithOtp({ email, options: { shouldCreateUser: false } });
  } catch { /* Preserve the same non-enumerating response for transport failures. */ }
  return { success: 'msg.auth.resetSent' };
}

/**
 * Forgot password, step 2: verifies the emailed code on the user's own (cookie) client, which signs them in.
 * Then sets the recovery marker bound to that user and the new auth session, and answers with the reset page's path.
 */
export async function verifyPasswordResetCode(_: AuthState, formData: FormData): Promise<AuthState> {
  const email = String(formData.get('email') || '').trim().toLowerCase();
  const code = String(formData.get('code') || '').replace(/\s+/g, '');
  if (!/^\S+@\S+\.\S+$/.test(email)) return { error: 'msg.auth.invalidEmail' };
  if (!code) return { error: 'msg.auth.codeRequired' };
  const supabase = await getAuthClient();
  if (!supabase) return { error: configurationMessage };
  try {
    const { data, error } = await supabase.auth.verifyOtp({ email, token: code, type: 'email' });
    if (error || !data?.user || !data.session) return { error: error?.status === 429 ? 'msg.auth.rateLimited' : 'msg.auth.codeInvalid' };
    const sessionId = sessionIdFromAccessToken(data.session.access_token);
    const marker = sessionId ? createRecoveryMarker(data.user.id, sessionId) : null;
    if (!marker) {
      // Fail closed: do not leave a password-less sign-in behind when the reset page cannot open.
      await supabase.auth.signOut({ scope: 'local' });
      return { error: configurationMessage };
    }
    (await cookies()).set(RECOVERY_COOKIE, marker, { httpOnly: true, sameSite: 'lax', path: '/', maxAge: RECOVERY_MAX_AGE_SECONDS, secure: process.env.NODE_ENV === 'production' });
  } catch { return { error: 'msg.auth.passwordNetworkFailed' }; }
  revalidatePath('/', 'layout');
  // The dialog shows the verified code for a moment, then opens the new-password page itself.
  return { success: 'msg.auth.codeVerified', redirectTo: RECOVERY_PATH };
}

type SessionClient = NonNullable<Awaited<ReturnType<typeof getAuthClient>>>;

/** The auth session id (JWT `session_id` claim) of the signed-in user; markers are bound to it. */
async function currentSessionId(supabase: SessionClient): Promise<string | undefined> {
  const { data } = await supabase.auth.getClaims();
  return typeof data?.claims?.session_id === 'string' && data.claims.session_id ? data.claims.session_id : undefined;
}

/**
 * After a successful password update: end all sessions of the user on all devices and send them to the login page with a notice.
 * Without the sign-out, the proxy would send a signed-in user from /login back into the app.
 * Redirect outside any try/catch: redirect() throws by design.
 */
async function signInAgainWithNewPassword(supabase: SessionClient): Promise<never> {
  // scope 'global' ends every session of this user (other devices too). If that call fails, still end this one.
  let signedOutEverywhere = false;
  try { signedOutEverywhere = !(await supabase.auth.signOut({ scope: 'global' })).error; } catch { /* fall back below */ }
  if (!signedOutEverywhere) {
    try { await supabase.auth.signOut({ scope: 'local' }); } catch { /* best effort: the password is already changed */ }
  }
  revalidatePath('/', 'layout');
  redirect('/login?password=updated' as Route);
}

/**
 * GoTrue answers `insufficient_aal` when a user with a verified TOTP factor changes the password on an aal1 session.
 * The server decides whether a code is needed (never the form): it lists the factors itself, then challenges and verifies
 * on the user's own session client, which raises the session to aal2. Returns an error key, or null when updateUser may run. Never log the code.
 */
async function elevateWithTotp(supabase: SessionClient, formData: FormData): Promise<string | null> {
  const factor = await totpFactorRequiredForPasswordChange(supabase);
  if (!factor) return null;
  const code = String(formData.get('totp') || '').trim();
  if (!/^\d{6}$/.test(code)) return 'msg.auth.mfaCodeRequired';
  const challenge = await supabase.auth.mfa.challenge({ factorId: factor.id });
  if (challenge.error || !challenge.data) return challenge.error?.status === 429 ? 'msg.auth.rateLimited' : 'msg.auth.passwordFailed';
  const result = await supabase.auth.mfa.verify({ factorId: factor.id, challengeId: challenge.data.id, code });
  if (result.error) return result.error.status === 429 ? 'msg.auth.rateLimited' : 'msg.auth.mfaCodeInvalid';
  return null;
}

/** Maps a failed `updateUser({ password })` to a specific message; `sessionExpired` is the key for a stale session. */
function passwordUpdateError(code: string | undefined, sessionExpired: string): string {
  switch (code) {
    case 'same_password': return 'msg.auth.samePassword';
    case 'weak_password': return 'msg.auth.weakPassword';
    case 'insufficient_aal': return 'msg.auth.mfaCodeRequired';
    case 'reauthentication_needed': return sessionExpired;
    default: return 'msg.auth.passwordFailed';
  }
}

/** Password reset: only a session created by a verified reset code (or an older recovery link via /auth/callback) carries the marker and may skip the current password. */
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
    const sessionId = await currentSessionId(supabase);
    if (!verifyRecoveryMarker(store.get(RECOVERY_COOKIE)?.value, user.id, sessionId)) return { error: 'msg.auth.resetSessionExpired' };
    const mfaError = await elevateWithTotp(supabase, formData);
    if (mfaError) return { error: mfaError };
    const { error } = await supabase.auth.updateUser({ password });
    if (error) return { error: passwordUpdateError(error.code, 'msg.auth.resetSessionExpired') };
    store.delete(RECOVERY_COOKIE);
  } catch { return { error: 'msg.auth.passwordNetworkFailed' }; }
  return signInAgainWithNewPassword(supabase);
}

/** Throwaway public-key client: its sign-ins never touch the user's cookies/session. */
function createThrowawayClient() {
  const { url, anonKey } = getSupabasePublicConfig();
  return createVerifierClient(url, anonKey, { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } });
}

/** Throwaway sign-ins (password check, OTP check) create real server sessions; end them. scope 'local' only: 'global' would sign the user out everywhere. */
async function discard(verifier: ReturnType<typeof createThrowawayClient>) {
  try { await verifier.auth.signOut({ scope: 'local' }); } catch { /* best effort */ }
}

/** Step 1 of a profile password change: emails a one-time code (email OTP, `{{ .Token }}` in the Magic Link template) to the signed-in user. */
export async function sendPasswordChangeCode(): Promise<AuthState> {
  const supabase = await getAuthClient();
  if (!supabase) return { error: configurationMessage };
  try {
    const { data: { user }, error: userError } = await supabase.auth.getUser();
    if (userError || !user?.email) return { error: 'msg.auth.sessionExpired' };
    const { error } = await createThrowawayClient().auth.signInWithOtp({ email: user.email, options: { shouldCreateUser: false } });
    if (error) return { error: error.status === 429 ? 'msg.auth.rateLimited' : 'msg.auth.codeSendFailed' };
    return { success: 'msg.auth.codeSent' };
  } catch { return { error: 'msg.auth.passwordNetworkFailed' }; }
}

/**
 * Step 2: checks the emailed OTP on a throwaway client (verifyOtp), independent of session age.
 * On success it sets an HMAC-signed, expiring marker bound to this user and auth session, then redirects to the change page.
 * GoTrue's own reauthentication nonce is not relied on: it is skipped for sessions younger than 24h
 * and whenever "Secure password change" is off.
 */
export async function verifyPasswordChangeCode(_: AuthState, formData: FormData): Promise<AuthState> {
  const code = String(formData.get('code') || '').trim();
  if (!code) return { error: 'msg.auth.codeRequired' };
  const supabase = await getAuthClient();
  if (!supabase) return { error: configurationMessage };
  const otpClient = createThrowawayClient();
  try {
    const { data: { user }, error: userError } = await supabase.auth.getUser();
    if (userError || !user?.email) return { error: 'msg.auth.sessionExpired' };
    const sessionId = await currentSessionId(supabase);
    if (!sessionId) return { error: 'msg.auth.sessionExpired' };
    const { data: otp, error: otpError } = await otpClient.auth.verifyOtp({ email: user.email, token: code, type: 'email' });
    if (otpError || !otp?.user || otp.user.id !== user.id) return { error: otpError?.status === 429 ? 'msg.auth.rateLimited' : 'msg.auth.codeInvalid' };
    const marker = createPasswordChangeMarker(user.id, sessionId);
    if (!marker) return { error: configurationMessage };
    (await cookies()).set(PASSWORD_CHANGE_COOKIE, marker, { httpOnly: true, sameSite: 'lax', path: '/', maxAge: PASSWORD_CHANGE_MAX_AGE_SECONDS, secure: process.env.NODE_ENV === 'production' });
  } catch { return { error: 'msg.auth.passwordNetworkFailed' }; }
  // verifyOtp created a real server session on the throwaway client; end it.
  finally { await discard(otpClient); }
  // Redirect outside try/catch: redirect() throws by design.
  redirect(PASSWORD_CHANGE_PATH as Route);
}

/**
 * Step 3, on the change page: needs the marker from step 2 (proof of mailbox control for this session)
 * AND the current password, checked on a throwaway client. Only then is updateUser called on the user's own session.
 */
export async function changePassword(_: AuthState, formData: FormData): Promise<AuthState> {
  const password = String(formData.get('password') || '');
  const currentPassword = String(formData.get('currentPassword') || '');
  if (password.length < 8) return { error: 'msg.auth.passwordTooShort' };
  if (!currentPassword) return { error: 'msg.auth.currentPasswordWrong' };
  const supabase = await getAuthClient();
  if (!supabase) return { error: configurationMessage };
  const passwordClient = createThrowawayClient();
  try {
    const store = await cookies();
    const { data: { user }, error: userError } = await supabase.auth.getUser();
    if (userError || !user?.email) return { error: 'msg.auth.sessionExpired' };
    const sessionId = await currentSessionId(supabase);
    if (!verifyPasswordChangeMarker(store.get(PASSWORD_CHANGE_COOKIE)?.value, user.id, sessionId)) return { error: 'msg.auth.changeSessionExpired' };
    const { error: verifyError } = await passwordClient.auth.signInWithPassword({ email: user.email, password: currentPassword });
    if (verifyError) return { error: verifyError.status === 429 ? 'msg.auth.rateLimited' : 'msg.auth.currentPasswordWrong' };
    const mfaError = await elevateWithTotp(supabase, formData);
    if (mfaError) return { error: mfaError };
    const { error } = await supabase.auth.updateUser({ password });
    if (error) return { error: passwordUpdateError(error.code, 'msg.auth.changeSessionExpired') };
    store.delete(PASSWORD_CHANGE_COOKIE);
  } catch { return { error: 'msg.auth.passwordNetworkFailed' }; }
  finally { await discard(passwordClient); }
  return signInAgainWithNewPassword(supabase);
}

export async function logout() {
  const supabase = await getAuthClient();
  try { const store = await cookies(); store.delete(RECOVERY_COOKIE); store.delete(PASSWORD_CHANGE_COOKIE); store.delete(MFA_NONE_COOKIE); } catch { /* cookie store unavailable: marker expires on its own */ }
  if (supabase) await supabase.auth.signOut();
  revalidatePath('/', 'layout');
  redirect('/login');
}
