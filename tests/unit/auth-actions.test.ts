import { createHmac } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPasswordChangeMarker, createRecoveryMarker } from '@/lib/auth/recovery';
import { changePassword, login, logout, register, requestPasswordReset, resendConfirmation, sendPasswordChangeCode, updatePassword, verifyPasswordChangeCode, verifyPasswordResetCode, verifySignupCode } from '@/actions/auth';

const mocks = vi.hoisted(() => ({ client: vi.fn(), signUp: vi.fn(), resend: vi.fn(), signIn: vi.fn(), reset: vi.fn(), getUser: vi.fn(), getClaims: vi.fn(), signOut: vi.fn(), update: vi.fn(), cookieGet: vi.fn(), cookieSet: vi.fn(), cookieDelete: vi.fn(), revalidate: vi.fn(), queueEvent: vi.fn(), sendOtp: vi.fn(), verifyOtp: vi.fn(), sessionVerifyOtp: vi.fn(), verifierSignOut: vi.fn(), verifierSignIn: vi.fn(), listFactors: vi.fn(), challenge: vi.fn(), mfaVerify: vi.fn() }));
vi.mock('@/lib/supabase/server', () => ({ createClient: mocks.client }));
vi.mock('@/lib/supabase/config', () => ({ getAppUrl: () => 'https://app.example.invalid', getSupabasePublicConfig: () => ({ url: 'https://x.supabase.invalid', anonKey: 'anon' }) }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => ({ auth: { signInWithPassword: mocks.verifierSignIn, signInWithOtp: mocks.sendOtp, verifyOtp: mocks.verifyOtp, signOut: mocks.verifierSignOut } }) }));
vi.mock('next/headers', () => ({ cookies: async () => ({ get: mocks.cookieGet, set: mocks.cookieSet, delete: mocks.cookieDelete }) }));
vi.mock('next/cache', () => ({ revalidatePath: mocks.revalidate }));
vi.mock('@/lib/analytics-cookie', () => ({ queueAnalyticsEvent: mocks.queueEvent }));
vi.mock('next/navigation', () => ({ redirect: (path: string) => { throw new Error(`NEXT_REDIRECT:${path}`); } }));

function form(next: string) {
  const data = new FormData();
  data.set('email', 'invitee@example.invalid');
  data.set('password', 'safe-pass-123');
  data.set('next', next);
  return data;
}

afterEach(() => vi.unstubAllEnvs());

beforeEach(() => {
  vi.resetAllMocks();
  mocks.client.mockResolvedValue({ auth: { signUp: mocks.signUp, resend: mocks.resend, signInWithPassword: mocks.signIn, resetPasswordForEmail: mocks.reset, getUser: mocks.getUser, getClaims: mocks.getClaims, signOut: mocks.signOut, updateUser: mocks.update, verifyOtp: mocks.sessionVerifyOtp, mfa: { listFactors: mocks.listFactors, challenge: mocks.challenge, verify: mocks.mfaVerify } } });
  mocks.listFactors.mockResolvedValue({ data: { all: [] }, error: null });
  mocks.challenge.mockResolvedValue({ data: { id: 'chal-1' }, error: null });
  mocks.mfaVerify.mockResolvedValue({ data: {}, error: null });
  mocks.signUp.mockResolvedValue({ data: { session: null }, error: null });
  mocks.resend.mockResolvedValue({ data: {}, error: null });
  mocks.signIn.mockResolvedValue({ error: null });
  mocks.verifierSignIn.mockResolvedValue({ error: null });
  mocks.sendOtp.mockResolvedValue({ error: null });
  mocks.verifyOtp.mockResolvedValue({ data: { user: { id: 'user' } }, error: null });
  mocks.verifierSignOut.mockResolvedValue({ error: null });
  mocks.reset.mockResolvedValue({ error: null });
  mocks.getUser.mockResolvedValue({ data: { user: { id: 'user', email: 'owner@example.invalid' } }, error: null });
  mocks.update.mockResolvedValue({ error: null });
  mocks.getClaims.mockResolvedValue({ data: { claims: { sub: 'user', session_id: 'sess-a' } }, error: null });
  mocks.signOut.mockResolvedValue({ error: null });
  vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', 'test-service-role-key');
  mocks.cookieGet.mockReturnValue({ value: createRecoveryMarker('user', 'sess-a') });
});

describe('Auth transport failures', () => {
  it.each([
    [login, 'signIn'], [register, 'signUp'], [updatePassword, 'getUser'], [updatePassword, 'update'],
  ] as const)('returns a safe error from %s when %s rejects', async (action, method) => {
    mocks[method].mockRejectedValue(new Error('private provider credential'));
    const result = await action({}, form('/projects'));
    expect(result.error).toBeTruthy();
    expect(JSON.stringify(result)).not.toContain('private provider credential');
    expect(mocks.revalidate).not.toHaveBeenCalled();
  });
  it('rejects an invalid recovery email without calling the provider', async () => {
    const data = new FormData();
    data.set('email', 'not-an-email');
    expect(await requestPasswordReset({}, data)).toEqual({ error: 'msg.auth.invalidEmail' });
    expect(mocks.reset).not.toHaveBeenCalled();
  });
  it('emails a reset code on a throwaway client without creating users', async () => {
    expect(await requestPasswordReset({}, form('/projects'))).toEqual({ success: 'msg.auth.resetSent' });
    expect(mocks.sendOtp).toHaveBeenCalledWith({ email: 'invitee@example.invalid', options: { shouldCreateUser: false } });
    expect(mocks.reset).not.toHaveBeenCalled();
  });
  it.each([
    ['a provider error', () => mocks.sendOtp.mockResolvedValue({ error: { message: 'Signups not allowed for otp', status: 422 } })],
    ['rate limiting', () => mocks.sendOtp.mockResolvedValue({ error: { message: 'slow down', status: 429 } })],
    ['a network failure', () => mocks.sendOtp.mockRejectedValue(new Error('private transport detail'))],
  ])('answers identically (non-enumerating) on %s', async (_label, arrange) => {
    arrange();
    expect(await requestPasswordReset({}, form('/projects'))).toEqual({ success: 'msg.auth.resetSent' });
    expect(mocks.sendOtp).toHaveBeenCalledTimes(1);
  });
  it('returns the not-configured error without redirecting when the client is unavailable', async () => {
    mocks.client.mockRejectedValue(new Error('missing env'));
    expect(await requestPasswordReset({}, form('/projects'))).toEqual({ error: 'msg.auth.notConfigured' });
    expect(mocks.sendOtp).not.toHaveBeenCalled();
  });
  it('keeps successful login redirect outside error handling', async () => {
    await expect(login({}, form('/projects'))).rejects.toThrow('NEXT_REDIRECT:/projects');
    expect(mocks.revalidate).toHaveBeenCalledWith('/', 'layout');
    expect(mocks.queueEvent).toHaveBeenCalledWith('login');
  });
  it('does not queue a login event when the credentials are wrong', async () => {
    mocks.signIn.mockResolvedValue({ error: { message: 'invalid' } });
    expect(await login({}, form('/projects'))).toEqual({ error: 'msg.auth.invalidCredentials', code: 'invalid_credentials' });
    expect(mocks.queueEvent).not.toHaveBeenCalled();
  });
});

describe('forgot password: verify the emailed code', () => {
  function token(sessionId: string) {
    return `h.${Buffer.from(JSON.stringify({ session_id: sessionId })).toString('base64url')}.s`;
  }
  function resetForm(email: string, code?: string) {
    const data = new FormData();
    data.set('email', email);
    if (code !== undefined) data.set('code', code);
    return data;
  }
  beforeEach(() => {
    mocks.sessionVerifyOtp.mockResolvedValue({ data: { user: { id: 'user' }, session: { access_token: token('sess-r') } }, error: null });
  });

  it('refuses an invalid email or a blank code without calling the provider', async () => {
    expect(await verifyPasswordResetCode({}, resetForm('nope', '123456'))).toEqual({ error: 'msg.auth.invalidEmail' });
    expect(await verifyPasswordResetCode({}, resetForm('owner@example.invalid', '  '))).toEqual({ error: 'msg.auth.codeRequired' });
    expect(mocks.sessionVerifyOtp).not.toHaveBeenCalled();
  });

  it('verifies the code on the session client, sets a recovery marker for the new session and answers with the reset page', async () => {
    expect(await verifyPasswordResetCode({}, resetForm(' Owner@Example.invalid ', ' 123 456 '))).toEqual({ success: 'msg.auth.codeVerified', redirectTo: '/reset-password' });
    expect(mocks.sessionVerifyOtp).toHaveBeenCalledWith({ email: 'owner@example.invalid', token: '123456', type: 'email' });
    const [name, value, options] = mocks.cookieSet.mock.calls[0];
    expect(name).toBe('pw_recovery');
    expect(options).toMatchObject({ httpOnly: true, sameSite: 'lax', path: '/', maxAge: 900 });
    expect(String(value).startsWith('user.sess-r.')).toBe(true);
    // The marker opens updatePassword for that session only.
    mocks.cookieGet.mockReturnValue({ value });
    mocks.getClaims.mockResolvedValue({ data: { claims: { sub: 'user', session_id: 'sess-r' } }, error: null });
    await expect(updatePassword({}, (() => { const d = new FormData(); d.set('password', 'new-safe-pass'); return d; })())).rejects.toThrow('NEXT_REDIRECT:/login?password=updated');
  });

  it('refuses a wrong or expired code and maps rate limiting', async () => {
    mocks.sessionVerifyOtp.mockResolvedValue({ data: { user: null, session: null }, error: { code: 'otp_expired', message: 'expired', status: 403 } });
    expect(await verifyPasswordResetCode({}, resetForm('owner@example.invalid', '000000'))).toEqual({ error: 'msg.auth.codeInvalid' });
    mocks.sessionVerifyOtp.mockResolvedValue({ data: { user: null, session: null }, error: { message: 'slow down', status: 429 } });
    expect(await verifyPasswordResetCode({}, resetForm('owner@example.invalid', '000000'))).toEqual({ error: 'msg.auth.rateLimited' });
    expect(mocks.cookieSet).not.toHaveBeenCalled();
  });

  it('fails closed and signs out locally when the marker cannot be created', async () => {
    vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', '');
    expect(await verifyPasswordResetCode({}, resetForm('owner@example.invalid', '123456'))).toEqual({ error: 'msg.auth.notConfigured' });
    expect(mocks.signOut).toHaveBeenCalledWith({ scope: 'local' });
    expect(mocks.cookieSet).not.toHaveBeenCalled();
  });

  it('hides transport details', async () => {
    mocks.sessionVerifyOtp.mockRejectedValue(new Error('private provider credential'));
    expect(await verifyPasswordResetCode({}, resetForm('owner@example.invalid', '123456'))).toEqual({ error: 'msg.auth.passwordNetworkFailed' });
  });
});

describe('registration destination', () => {
  it('preserves a safe invitation query through the email confirmation callback', async () => {
    const next = '/team/accept?token=abcdefghijklmnopqrstuvwxyzABCDEFG_0123456789';
    const result = await register({}, form(next));
    expect(result).toHaveProperty('success');
    const payload = mocks.signUp.mock.calls[0][0];
    const callback = new URL(payload.options.emailRedirectTo);
    expect(callback.pathname).toBe('/auth/callback');
    expect(callback.searchParams.get('next')).toBe(next);
  });

  it('uses the safe default when registration receives an external destination', async () => {
    await register({}, form('https://evil.example'));
    const callback = new URL(mocks.signUp.mock.calls[0][0].options.emailRedirectTo);
    expect(callback.searchParams.get('next')).toBe('/create');
  });

  it('redirects immediately to the preserved destination when signup returns a session', async () => {
    mocks.signUp.mockResolvedValue({ data: { session: { access_token: 'test' } }, error: null });
    await expect(register({}, form('/team/accept?token=abc'))).rejects.toThrow('NEXT_REDIRECT:/team/accept?token=abc');
    expect(mocks.queueEvent).toHaveBeenCalledWith('sign_up');
  });
});

describe('clear sign-up answers', () => {
  it('asks to confirm the email and echoes the address for a resend', async () => {
    mocks.signUp.mockResolvedValue({ data: { user: { id: 'u', identities: [{ id: 'i' }] }, session: null }, error: null });
    expect(await register({}, form('/projects'))).toEqual({ success: 'msg.auth.confirmEmail', code: 'confirm_email', email: 'invitee@example.invalid' });
  });
  it('says the account exists when GoTrue returns a placeholder user with no identities', async () => {
    mocks.signUp.mockResolvedValue({ data: { user: { id: 'fake', identities: [] }, session: null }, error: null });
    expect(await register({}, form('/projects'))).toEqual({ error: 'msg.auth.accountExists', code: 'account_exists' });
    expect(mocks.queueEvent).not.toHaveBeenCalled();
  });
  it('says the account exists on user_already_exists', async () => {
    mocks.signUp.mockResolvedValue({ data: { user: null, session: null }, error: { code: 'user_already_exists', status: 422, message: 'User already registered' } });
    expect(await register({}, form('/projects'))).toEqual({ error: 'msg.auth.accountExists', code: 'account_exists' });
  });
  it('explains the email rate limit', async () => {
    mocks.signUp.mockResolvedValue({ data: { user: null, session: null }, error: { code: 'over_email_send_rate_limit', status: 429, message: 'rate limit' } });
    expect(await register({}, form('/projects'))).toEqual({ error: 'msg.auth.emailRateLimited' });
  });
});

describe('resend the confirmation email', () => {
  function resendForm(email: string, next = '/projects') {
    const data = new FormData();
    data.set('email', email);
    data.set('next', next);
    return data;
  }
  it('resends the signup email with the safe callback destination', async () => {
    expect(await resendConfirmation({}, resendForm(' Invitee@Example.invalid ', 'https://evil.example'))).toEqual({ success: 'msg.auth.confirmResent' });
    const payload = mocks.resend.mock.calls[0][0];
    expect(payload).toMatchObject({ type: 'signup', email: 'invitee@example.invalid' });
    const callback = new URL(payload.options.emailRedirectTo);
    expect(callback.pathname).toBe('/auth/callback');
    expect(callback.searchParams.get('next')).toBe('/create');
  });
  it('refuses an invalid email without calling the provider', async () => {
    expect(await resendConfirmation({}, resendForm('nope'))).toEqual({ error: 'msg.auth.invalidEmail' });
    expect(mocks.resend).not.toHaveBeenCalled();
  });
  it('maps rate limiting, provider errors and transport failures', async () => {
    mocks.resend.mockResolvedValue({ data: {}, error: { code: 'over_email_send_rate_limit', status: 429, message: 'slow down' } });
    expect(await resendConfirmation({}, resendForm('owner@example.invalid'))).toEqual({ error: 'msg.auth.emailRateLimited' });
    mocks.resend.mockResolvedValue({ data: {}, error: { status: 500, message: 'smtp' } });
    expect(await resendConfirmation({}, resendForm('owner@example.invalid'))).toEqual({ error: 'msg.auth.resendFailed' });
    mocks.resend.mockRejectedValue(new Error('private transport detail'));
    const result = await resendConfirmation({}, resendForm('owner@example.invalid'));
    expect(result).toEqual({ error: 'msg.auth.resendFailed' });
  });
});

describe('password change requires reauthentication (B6)', () => {
  function pw(password: string, current?: string) {
    const data = new FormData();
    data.set('password', password);
    if (current !== undefined) data.set('currentPassword', current);
    return data;
  }

  it('updatePassword refuses an ordinary session that did not arrive through a recovery link', async () => {
    mocks.cookieGet.mockReturnValue(undefined);
    expect(await updatePassword({}, pw('new-safe-pass'))).toEqual({ error: 'msg.auth.resetSessionExpired' });
    expect(mocks.update).not.toHaveBeenCalled();
  });

  it('updatePassword refuses a forged constant cookie', async () => {
    mocks.cookieGet.mockReturnValue({ value: '1' });
    expect(await updatePassword({}, pw('new-safe-pass'))).toEqual({ error: 'msg.auth.resetSessionExpired' });
    expect(mocks.update).not.toHaveBeenCalled();
  });

  it('updatePassword refuses a marker issued for another user id', async () => {
    mocks.cookieGet.mockReturnValue({ value: createRecoveryMarker('someone-else', 'sess-a') });
    expect(await updatePassword({}, pw('new-safe-pass'))).toEqual({ error: 'msg.auth.resetSessionExpired' });
    expect(mocks.update).not.toHaveBeenCalled();
  });

  it('updatePassword refuses an expired marker', async () => {
    mocks.cookieGet.mockReturnValue({ value: createRecoveryMarker('user', 'sess-a', Date.now() - 16 * 60 * 1000) });
    expect(await updatePassword({}, pw('new-safe-pass'))).toEqual({ error: 'msg.auth.resetSessionExpired' });
    expect(mocks.update).not.toHaveBeenCalled();
  });

  it('updatePassword refuses a marker with a tampered signature or when the secret is missing', async () => {
    const good = createRecoveryMarker('user', 'sess-a')!;
    mocks.cookieGet.mockReturnValue({ value: `${good.slice(0, -1)}${good.endsWith('0') ? '1' : '0'}` });
    expect(await updatePassword({}, pw('new-safe-pass'))).toEqual({ error: 'msg.auth.resetSessionExpired' });
    mocks.cookieGet.mockReturnValue({ value: good });
    vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', '');
    expect(await updatePassword({}, pw('new-safe-pass'))).toEqual({ error: 'msg.auth.resetSessionExpired' });
    expect(mocks.update).not.toHaveBeenCalled();
  });

  it('updatePassword refuses a marker issued for another session of the same user', async () => {
    mocks.cookieGet.mockReturnValue({ value: createRecoveryMarker('user', 'sess-b') });
    expect(await updatePassword({}, pw('new-safe-pass'))).toEqual({ error: 'msg.auth.resetSessionExpired' });
    expect(mocks.update).not.toHaveBeenCalled();
  });

  it('updatePassword refuses when the current session id is unavailable', async () => {
    mocks.getClaims.mockResolvedValue({ data: { claims: { sub: 'user' } }, error: null });
    expect(await updatePassword({}, pw('new-safe-pass'))).toEqual({ error: 'msg.auth.resetSessionExpired' });
    expect(mocks.update).not.toHaveBeenCalled();
  });

  it('logout signs out and deletes the recovery marker cookie', async () => {
    await expect(logout()).rejects.toThrow('NEXT_REDIRECT:/login');
    expect(mocks.signOut).toHaveBeenCalled();
    expect(mocks.cookieDelete).toHaveBeenCalledWith('pw_recovery');
    expect(mocks.cookieDelete).toHaveBeenCalledWith('pw_change');
  });

  it('logout still deletes the recovery marker cookie when signOut throws', async () => {
    mocks.signOut.mockRejectedValue(new Error('network'));
    await expect(logout()).rejects.toThrow('network');
    expect(mocks.cookieDelete).toHaveBeenCalledWith('pw_recovery');
  });

  it('updatePassword refuses a legacy 3-part marker without a session id', async () => {
    const key = createHmac('sha256', 'test-service-role-key').update('pw-recovery-v1').digest();
    const exp = Date.now() + 60_000;
    const mac = createHmac('sha256', key).update(`user|${exp}`).digest('hex');
    mocks.cookieGet.mockReturnValue({ value: `user.${exp}.${mac}` });
    expect(await updatePassword({}, pw('new-safe-pass'))).toEqual({ error: 'msg.auth.resetSessionExpired' });
    expect(mocks.update).not.toHaveBeenCalled();
  });

  it('updatePassword accepts a recovery session and consumes the recovery marker', async () => {
    await expect(updatePassword({}, pw('new-safe-pass'))).rejects.toThrow('NEXT_REDIRECT:/login?password=updated');
    expect(mocks.update).toHaveBeenCalledWith({ password: 'new-safe-pass' });
    expect(mocks.cookieDelete).toHaveBeenCalledWith('pw_recovery');
    // Ends every session of the user (all devices), so /login is not bounced back into the app.
    expect(mocks.signOut).toHaveBeenCalledWith({ scope: 'global' });
    expect(mocks.signOut).toHaveBeenCalledTimes(1);
    expect(mocks.revalidate).toHaveBeenCalledWith('/', 'layout');
  });

  function codeForm(code?: string) {
    const data = new FormData();
    if (code !== undefined) data.set('code', code);
    return data;
  }

  it('verifyPasswordChangeCode refuses a missing or blank code without calling the provider', async () => {
    expect(await verifyPasswordChangeCode({}, codeForm())).toEqual({ error: 'msg.auth.codeRequired' });
    expect(await verifyPasswordChangeCode({}, codeForm('   '))).toEqual({ error: 'msg.auth.codeRequired' });
    expect(mocks.verifyOtp).not.toHaveBeenCalled();
    expect(mocks.cookieSet).not.toHaveBeenCalled();
  });

  it('verifyPasswordChangeCode checks the OTP on a throwaway client, sets a session-bound marker and redirects to the change page', async () => {
    await expect(verifyPasswordChangeCode({}, codeForm(' 123456 '))).rejects.toThrow('NEXT_REDIRECT:/change-password');
    expect(mocks.verifyOtp).toHaveBeenCalledWith({ email: 'owner@example.invalid', token: '123456', type: 'email' });
    expect(mocks.signIn).not.toHaveBeenCalled();
    expect(mocks.update).not.toHaveBeenCalled();
    expect(mocks.verifierSignOut).toHaveBeenCalledWith({ scope: 'local' });
    const [name, value, options] = mocks.cookieSet.mock.calls[0];
    expect(name).toBe('pw_change');
    expect(options).toMatchObject({ httpOnly: true, sameSite: 'lax', path: '/', maxAge: 600 });
    expect(String(value).startsWith('user.sess-a.')).toBe(true);
  });

  it('verifyPasswordChangeCode refuses a wrong or expired OTP and an OTP of another user', async () => {
    mocks.verifyOtp.mockResolvedValue({ data: { user: null }, error: { code: 'otp_expired', message: 'expired' } });
    expect(await verifyPasswordChangeCode({}, codeForm('000000'))).toEqual({ error: 'msg.auth.codeInvalid' });
    mocks.verifyOtp.mockResolvedValue({ data: { user: { id: 'someone-else' } }, error: null });
    expect(await verifyPasswordChangeCode({}, codeForm('123456'))).toEqual({ error: 'msg.auth.codeInvalid' });
    mocks.verifyOtp.mockResolvedValue({ data: { user: null }, error: { message: 'slow down', status: 429 } });
    expect(await verifyPasswordChangeCode({}, codeForm('123456'))).toEqual({ error: 'msg.auth.rateLimited' });
    expect(mocks.cookieSet).not.toHaveBeenCalled();
    expect(mocks.verifierSignOut).toHaveBeenCalledTimes(3);
  });

  it('verifyPasswordChangeCode refuses without a session or session id and fails closed without the signing secret', async () => {
    mocks.getClaims.mockResolvedValue({ data: { claims: { sub: 'user' } }, error: null });
    expect(await verifyPasswordChangeCode({}, codeForm('123456'))).toEqual({ error: 'msg.auth.sessionExpired' });
    mocks.getClaims.mockResolvedValue({ data: { claims: { sub: 'user', session_id: 'sess-a' } }, error: null });
    mocks.getUser.mockResolvedValue({ data: { user: null }, error: { message: 'no session' } });
    expect(await verifyPasswordChangeCode({}, codeForm('123456'))).toEqual({ error: 'msg.auth.sessionExpired' });
    expect(mocks.verifyOtp).not.toHaveBeenCalled();
    mocks.getUser.mockResolvedValue({ data: { user: { id: 'user', email: 'owner@example.invalid' } }, error: null });
    vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', '');
    expect(await verifyPasswordChangeCode({}, codeForm('123456'))).toEqual({ error: 'msg.auth.notConfigured' });
    expect(mocks.cookieSet).not.toHaveBeenCalled();
  });

  it('verifyPasswordChangeCode hides transport details and still ends the throwaway session', async () => {
    mocks.verifyOtp.mockRejectedValue(new Error('private provider credential'));
    const result = await verifyPasswordChangeCode({}, codeForm('123456'));
    expect(result).toEqual({ error: 'msg.auth.passwordNetworkFailed' });
    expect(mocks.verifierSignOut).toHaveBeenCalledWith({ scope: 'local' });
  });

  function change(password: string, current?: string) {
    return pw(password, current);
  }

  describe('changePassword', () => {
    beforeEach(() => { mocks.cookieGet.mockReturnValue({ value: createPasswordChangeMarker('user', 'sess-a') }); });

    it('refuses without a verified-code marker, with a recovery marker, or with a marker of another user or session', async () => {
      for (const value of [undefined, { value: '1' }, { value: createRecoveryMarker('user', 'sess-a') }, { value: createPasswordChangeMarker('someone-else', 'sess-a') }, { value: createPasswordChangeMarker('user', 'sess-b') }, { value: createPasswordChangeMarker('user', 'sess-a', Date.now() - 11 * 60 * 1000) }]) {
        mocks.cookieGet.mockReturnValue(value);
        expect(await changePassword({}, change('new-safe-pass', 'old-safe-pass'))).toEqual({ error: 'msg.auth.changeSessionExpired' });
      }
      expect(mocks.verifierSignIn).not.toHaveBeenCalled();
      expect(mocks.update).not.toHaveBeenCalled();
    });

    it('a password-change marker never opens the recovery reset', async () => {
      expect(await updatePassword({}, pw('new-safe-pass'))).toEqual({ error: 'msg.auth.resetSessionExpired' });
      expect(mocks.update).not.toHaveBeenCalled();
    });

    it('rejects a short new password or a missing or wrong current password without updating', async () => {
      expect(await changePassword({}, change('short', 'old-safe-pass'))).toEqual({ error: 'msg.auth.passwordTooShort' });
      expect(await changePassword({}, change('new-safe-pass'))).toEqual({ error: 'msg.auth.currentPasswordWrong' });
      mocks.verifierSignIn.mockResolvedValue({ error: { message: 'invalid', status: 400 } });
      expect(await changePassword({}, change('new-safe-pass', 'wrong-pass-1'))).toEqual({ error: 'msg.auth.currentPasswordWrong' });
      mocks.verifierSignIn.mockResolvedValue({ error: { message: 'slow down', status: 429 } });
      expect(await changePassword({}, change('new-safe-pass', 'wrong-pass-1'))).toEqual({ error: 'msg.auth.rateLimited' });
      expect(mocks.update).not.toHaveBeenCalled();
      expect(mocks.cookieDelete).not.toHaveBeenCalled();
    });

    it('verifies the current password on a throwaway client, updates the user session and consumes the marker', async () => {
      await expect(changePassword({}, change('new-safe-pass', 'old-safe-pass'))).rejects.toThrow('NEXT_REDIRECT:/login?password=updated');
      expect(mocks.signOut).toHaveBeenCalledWith({ scope: 'global' });
      expect(mocks.signOut).toHaveBeenCalledTimes(1);
      expect(mocks.verifierSignIn).toHaveBeenCalledWith({ email: 'owner@example.invalid', password: 'old-safe-pass' });
      expect(mocks.signIn).not.toHaveBeenCalled(); // never sign in through the session client
      expect(mocks.update).toHaveBeenCalledWith({ password: 'new-safe-pass' });
      expect(mocks.cookieDelete).toHaveBeenCalledWith('pw_change');
      expect(mocks.verifierSignOut).toHaveBeenCalledWith({ scope: 'local' });
    });

    it.each([
      ['returns an error', () => mocks.signOut.mockResolvedValueOnce({ error: { message: 'x', status: 500 } })],
      ['throws', () => mocks.signOut.mockRejectedValueOnce(new Error('network'))],
    ])('still ends this session and redirects when the global sign-out %s', async (_label, arrange) => {
      arrange();
      await expect(changePassword({}, change('new-safe-pass', 'old-safe-pass'))).rejects.toThrow('NEXT_REDIRECT:/login?password=updated');
      expect(mocks.signOut.mock.calls).toEqual([[{ scope: 'global' }], [{ scope: 'local' }]]);
    });

    it('signs out locally and keeps the marker when updateUser fails, and hides transport details', async () => {
      mocks.update.mockResolvedValue({ error: { message: 'boom', code: 'unexpected_failure' } });
      expect(await changePassword({}, change('new-safe-pass', 'old-safe-pass'))).toEqual({ error: 'msg.auth.passwordFailed' });
      expect(mocks.cookieDelete).not.toHaveBeenCalled();
      expect(mocks.signOut).not.toHaveBeenCalled();
      expect(mocks.verifierSignOut).toHaveBeenCalledWith({ scope: 'local' });
      mocks.verifierSignOut.mockRejectedValue(new Error('network'));
      mocks.verifierSignIn.mockRejectedValue(new Error('private provider credential'));
      const result = await changePassword({}, change('new-safe-pass', 'old-safe-pass'));
      expect(result).toEqual({ error: 'msg.auth.passwordNetworkFailed' });
      expect(mocks.verifierSignOut).toHaveBeenCalledTimes(2);
    });
  });

  it('sendPasswordChangeCode emails an OTP via a throwaway client without creating users', async () => {
    expect(await sendPasswordChangeCode()).toEqual({ success: 'msg.auth.codeSent' });
    expect(mocks.sendOtp).toHaveBeenCalledWith({ email: 'owner@example.invalid', options: { shouldCreateUser: false } });
  });

  it('sendPasswordChangeCode refuses without a session and reports provider failure and rate limit', async () => {
    mocks.getUser.mockResolvedValue({ data: { user: null }, error: { message: 'no session' } });
    expect(await sendPasswordChangeCode()).toEqual({ error: 'msg.auth.sessionExpired' });
    expect(mocks.sendOtp).not.toHaveBeenCalled();
    mocks.getUser.mockResolvedValue({ data: { user: { id: 'user', email: 'owner@example.invalid' } }, error: null });
    mocks.sendOtp.mockResolvedValue({ error: { message: 'x', status: 500 } });
    expect(await sendPasswordChangeCode()).toEqual({ error: 'msg.auth.codeSendFailed' });
    mocks.sendOtp.mockResolvedValue({ error: { message: 'x', status: 429 } });
    expect(await sendPasswordChangeCode()).toEqual({ error: 'msg.auth.rateLimited' });
  });
});

describe('password update with TOTP MFA', () => {
  const factor = { id: 'factor-1', factor_type: 'totp', status: 'verified' };
  function pwForm(totp?: string, current?: string) {
    const data = new FormData();
    data.set('password', 'new-safe-pass');
    if (current !== undefined) data.set('currentPassword', current);
    if (totp !== undefined) data.set('totp', totp);
    return data;
  }
  const flows = [
    ['updatePassword', (totp?: string) => updatePassword({}, pwForm(totp)), 'pw_recovery', 'msg.auth.resetSessionExpired'],
    ['changePassword', (totp?: string) => changePassword({}, pwForm(totp, 'old-safe-pass')), 'pw_change', 'msg.auth.changeSessionExpired'],
  ] as const;
  beforeEach(() => {
    mocks.cookieGet.mockImplementation((name: string) => ({ value: name === 'pw_change' ? createPasswordChangeMarker('user', 'sess-a') : createRecoveryMarker('user', 'sess-a') }));
  });

  describe.each(flows)('%s', (_name, run, cookie, expiredKey) => {
    it('asks for the code for an aal1 MFA user and does not update', async () => {
      mocks.listFactors.mockResolvedValue({ data: { all: [factor] }, error: null });
      for (const totp of [undefined, '', '12345', '1234567', 'abcdef', '12 456']) {
        expect(await run(totp)).toEqual({ error: 'msg.auth.mfaCodeRequired' });
      }
      expect(mocks.challenge).not.toHaveBeenCalled();
      expect(mocks.update).not.toHaveBeenCalled();
      expect(mocks.cookieDelete).not.toHaveBeenCalled();
    });

    it('rejects a wrong code and does not update', async () => {
      mocks.listFactors.mockResolvedValue({ data: { all: [factor] }, error: null });
      mocks.mfaVerify.mockResolvedValue({ data: null, error: { code: 'mfa_verification_failed', status: 400 } });
      expect(await run('000000')).toEqual({ error: 'msg.auth.mfaCodeInvalid' });
      expect(mocks.update).not.toHaveBeenCalled();
    });

    it('maps challenge failure and rate limiting without updating', async () => {
      mocks.listFactors.mockResolvedValue({ data: { all: [factor] }, error: null });
      mocks.challenge.mockResolvedValue({ data: null, error: { status: 500 } });
      expect(await run('123456')).toEqual({ error: 'msg.auth.passwordFailed' });
      mocks.challenge.mockResolvedValue({ data: { id: 'chal-1' }, error: null });
      mocks.mfaVerify.mockResolvedValue({ data: null, error: { status: 429 } });
      expect(await run('123456')).toEqual({ error: 'msg.auth.rateLimited' });
      expect(mocks.update).not.toHaveBeenCalled();
    });

    it('challenges and verifies the factor, then updates the password', async () => {
      mocks.listFactors.mockResolvedValue({ data: { all: [{ id: 'phone', factor_type: 'phone', status: 'verified' }, { id: 'draft', factor_type: 'totp', status: 'unverified' }, factor] }, error: null });
      mocks.mfaVerify.mockImplementation(async () => { expect(mocks.update).not.toHaveBeenCalled(); return { data: {}, error: null }; });
      await expect(run(' 123456 ')).rejects.toThrow('NEXT_REDIRECT:/login?password=updated');
      expect(mocks.challenge).toHaveBeenCalledWith({ factorId: 'factor-1' });
      expect(mocks.mfaVerify).toHaveBeenCalledWith({ factorId: 'factor-1', challengeId: 'chal-1', code: '123456' });
      expect(mocks.update).toHaveBeenCalledWith({ password: 'new-safe-pass' });
      expect(mocks.cookieDelete).toHaveBeenCalledWith(cookie);
      expect(mocks.signOut).toHaveBeenCalledWith({ scope: 'global' });
    });

    it('needs no code without factors, with only unverified factors, or on an aal2 session', async () => {
      await expect(run()).rejects.toThrow('NEXT_REDIRECT:/login?password=updated');
      mocks.listFactors.mockResolvedValue({ data: { all: [{ ...factor, status: 'unverified' }] }, error: null });
      await expect(run()).rejects.toThrow('NEXT_REDIRECT:/login?password=updated');
      mocks.listFactors.mockResolvedValue({ data: { all: [factor] }, error: null });
      mocks.getClaims.mockResolvedValue({ data: { claims: { sub: 'user', session_id: 'sess-a', aal: 'aal2' } }, error: null });
      await expect(run()).rejects.toThrow('NEXT_REDIRECT:/login?password=updated');
      expect(mocks.challenge).not.toHaveBeenCalled();
      expect(mocks.update).toHaveBeenCalledTimes(3);
    });

    it('does not trust a code sent by a user who has no factor, and fails closed when factors cannot be listed', async () => {
      await expect(run('123456')).rejects.toThrow('NEXT_REDIRECT:/login?password=updated');
      expect(mocks.challenge).not.toHaveBeenCalled();
      mocks.update.mockClear();
      mocks.listFactors.mockResolvedValue({ data: null, error: { status: 500 } });
      expect(await run('123456')).toEqual({ error: 'msg.auth.passwordNetworkFailed' });
      expect(mocks.update).not.toHaveBeenCalled();
    });

    it.each([
      ['same_password', 'msg.auth.samePassword'],
      ['weak_password', 'msg.auth.weakPassword'],
      ['insufficient_aal', 'msg.auth.mfaCodeRequired'],
      ['reauthentication_needed', expiredKey],
      ['unexpected_failure', 'msg.auth.passwordFailed'],
      [undefined, 'msg.auth.passwordFailed'],
    ])('maps updateUser error code %s to %s', async (code, key) => {
      mocks.update.mockResolvedValue({ error: { message: 'x', code } });
      expect(await run()).toEqual({ error: key });
      expect(mocks.cookieDelete).not.toHaveBeenCalled();
      expect(mocks.signOut).not.toHaveBeenCalled();
    });
  });

  it('changePassword checks the current password before the authenticator code', async () => {
    mocks.listFactors.mockResolvedValue({ data: { all: [factor] }, error: null });
    mocks.verifierSignIn.mockResolvedValue({ error: { message: 'invalid', status: 400 } });
    expect(await changePassword({}, pwForm('123456', 'wrong-pass-1'))).toEqual({ error: 'msg.auth.currentPasswordWrong' });
    expect(mocks.challenge).not.toHaveBeenCalled();
  });

  it('updatePassword checks the recovery marker before touching MFA', async () => {
    mocks.listFactors.mockResolvedValue({ data: { all: [factor] }, error: null });
    mocks.cookieGet.mockReturnValue(undefined);
    expect(await updatePassword({}, pwForm('123456'))).toEqual({ error: 'msg.auth.resetSessionExpired' });
    expect(mocks.listFactors).not.toHaveBeenCalled();
  });
});

describe('sign-up: verify the emailed code', () => {
  function codeForm(email: string, code: string, next = '/projects') {
    const data = new FormData();
    data.set('email', email); data.set('code', code); data.set('next', next);
    return data;
  }

  it('checks the email and the code before calling the provider', async () => {
    expect(await verifySignupCode({}, codeForm('nope', '123456'))).toEqual({ error: 'msg.auth.invalidEmail' });
    expect(await verifySignupCode({}, codeForm('new@example.invalid', '  '))).toEqual({ error: 'msg.auth.codeRequired' });
    expect(await verifySignupCode({}, codeForm('new@example.invalid', 'abc'))).toEqual({ error: 'msg.auth.codeInvalid' });
    expect(mocks.sessionVerifyOtp).not.toHaveBeenCalled();
  });

  it('confirms on the cookie client, signs in and opens the next page', async () => {
    mocks.sessionVerifyOtp.mockResolvedValue({ data: { user: { id: 'user' }, session: { access_token: 'x' } }, error: null });
    expect(await verifySignupCode({}, codeForm(' New@Example.invalid ', ' 123 456 '))).toEqual({ success: 'msg.auth.codeVerified', redirectTo: '/projects' });
    expect(mocks.sessionVerifyOtp).toHaveBeenCalledWith({ email: 'new@example.invalid', token: '123456', type: 'email' });
    expect(mocks.queueEvent).toHaveBeenCalledWith('sign_up');
    expect(mocks.revalidate).toHaveBeenCalledWith('/', 'layout');
  });

  it('keeps the user on the page with a clear error for a wrong code, a rate limit or a network failure', async () => {
    mocks.sessionVerifyOtp.mockResolvedValueOnce({ data: { user: null, session: null }, error: { status: 403 } });
    expect(await verifySignupCode({}, codeForm('new@example.invalid', '000000'))).toEqual({ error: 'msg.auth.codeInvalid' });
    mocks.sessionVerifyOtp.mockResolvedValueOnce({ data: { user: null, session: null }, error: { status: 429 } });
    expect(await verifySignupCode({}, codeForm('new@example.invalid', '000000'))).toEqual({ error: 'msg.auth.rateLimited' });
    mocks.sessionVerifyOtp.mockRejectedValueOnce(new Error('private provider credential'));
    expect(await verifySignupCode({}, codeForm('new@example.invalid', '000000'))).toEqual({ error: 'msg.auth.registerNetworkFailed' });
    expect(mocks.revalidate).not.toHaveBeenCalled();
  });
});

describe('login with an authenticator app', () => {
  const token = (sessionId: string) => `h.${Buffer.from(JSON.stringify({ session_id: sessionId })).toString('base64url')}.s`;

  it('sends an account with a verified TOTP factor to the code page and keeps next', async () => {
    mocks.signIn.mockResolvedValue({ data: { user: { id: 'user', factors: [{ id: 'f', factor_type: 'totp', status: 'verified' }] }, session: { access_token: token('sess-a') } }, error: null });
    await expect(login({}, form('/projects?x=1'))).rejects.toThrow('NEXT_REDIRECT:/mfa?next=%2Fprojects%3Fx%3D1');
    expect(mocks.cookieSet).not.toHaveBeenCalledWith('mfa_none', expect.anything(), expect.anything());
  });

  it('remembers "no factor" for the new session so the proxy skips an Auth call', async () => {
    mocks.signIn.mockResolvedValue({ data: { user: { id: 'user', factors: [] }, session: { access_token: token('sess-a') } }, error: null });
    await expect(login({}, form('/projects'))).rejects.toThrow('NEXT_REDIRECT:/projects');
    expect(mocks.cookieSet).toHaveBeenCalledWith('mfa_none', expect.stringMatching(/^user\.sess-a\.\d+\.[0-9a-f]{64}$/), expect.objectContaining({ httpOnly: true, path: '/' }));
  });

  it('logout also deletes the no-factor marker', async () => {
    await expect(logout()).rejects.toThrow('NEXT_REDIRECT:/login');
    expect(mocks.cookieDelete).toHaveBeenCalledWith('mfa_none');
  });
});
