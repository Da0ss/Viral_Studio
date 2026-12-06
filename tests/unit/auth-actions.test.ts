import { createHmac } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRecoveryMarker } from '@/lib/auth/recovery';
import { changePassword, login, logout, register, requestPasswordReset, updatePassword } from '@/actions/auth';

const mocks = vi.hoisted(() => ({ client: vi.fn(), signUp: vi.fn(), signIn: vi.fn(), reset: vi.fn(), getUser: vi.fn(), getClaims: vi.fn(), signOut: vi.fn(), update: vi.fn(), cookieGet: vi.fn(), cookieDelete: vi.fn(), revalidate: vi.fn(), queueEvent: vi.fn() }));
vi.mock('@/lib/supabase/server', () => ({ createClient: mocks.client }));
vi.mock('@/lib/supabase/config', () => ({ getAppUrl: () => 'https://app.example.invalid' }));
vi.mock('next/headers', () => ({ cookies: async () => ({ get: mocks.cookieGet, delete: mocks.cookieDelete }) }));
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
  mocks.client.mockResolvedValue({ auth: { signUp: mocks.signUp, signInWithPassword: mocks.signIn, resetPasswordForEmail: mocks.reset, getUser: mocks.getUser, getClaims: mocks.getClaims, signOut: mocks.signOut, updateUser: mocks.update } });
  mocks.signUp.mockResolvedValue({ data: { session: null }, error: null });
  mocks.signIn.mockResolvedValue({ error: null });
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
  it('redirects to the sent confirmation after a successful recovery request', async () => {
    await expect(requestPasswordReset({}, form('/projects'))).rejects.toThrow('NEXT_REDIRECT:/forgot-password?sent=1');
    expect(mocks.reset).toHaveBeenCalledTimes(1);
  });
  it.each([
    ['a provider error', () => mocks.reset.mockResolvedValue({ error: { message: 'User not found' } })],
    ['a network failure', () => mocks.reset.mockRejectedValue(new Error('private transport detail'))],
  ])('redirects identically (non-enumerating) on %s', async (_label, arrange) => {
    arrange();
    await expect(requestPasswordReset({}, form('/projects'))).rejects.toThrow('NEXT_REDIRECT:/forgot-password?sent=1');
    expect(mocks.reset).toHaveBeenCalledTimes(1);
  });
  it('returns the not-configured error without redirecting when the client is unavailable', async () => {
    mocks.client.mockRejectedValue(new Error('missing env'));
    expect(await requestPasswordReset({}, form('/projects'))).toEqual({ error: 'msg.auth.notConfigured' });
    expect(mocks.reset).not.toHaveBeenCalled();
  });
  it('keeps successful login redirect outside error handling', async () => {
    await expect(login({}, form('/projects'))).rejects.toThrow('NEXT_REDIRECT:/projects');
    expect(mocks.revalidate).toHaveBeenCalledWith('/', 'layout');
    expect(mocks.queueEvent).toHaveBeenCalledWith('login');
  });
  it('does not queue a login event when the credentials are wrong', async () => {
    mocks.signIn.mockResolvedValue({ error: { message: 'invalid' } });
    expect(await login({}, form('/projects'))).toEqual({ error: 'msg.auth.invalidCredentials' });
    expect(mocks.queueEvent).not.toHaveBeenCalled();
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
    expect(await updatePassword({}, pw('new-safe-pass'))).toEqual({ success: 'msg.auth.passwordUpdated' });
    expect(mocks.update).toHaveBeenCalledWith({ password: 'new-safe-pass' });
    expect(mocks.cookieDelete).toHaveBeenCalledWith('pw_recovery');
  });

  it('changePassword rejects a missing or wrong current password without updating', async () => {
    expect(await changePassword({}, pw('new-safe-pass'))).toEqual({ error: 'msg.auth.currentPasswordWrong' });
    mocks.signIn.mockResolvedValue({ error: { message: 'invalid' } });
    expect(await changePassword({}, pw('new-safe-pass', 'wrong-pass-1'))).toEqual({ error: 'msg.auth.currentPasswordWrong' });
    expect(mocks.update).not.toHaveBeenCalled();
  });

  it('changePassword verifies the current password for the session user and then updates', async () => {
    expect(await changePassword({}, pw('new-safe-pass', 'old-safe-pass'))).toEqual({ success: 'msg.auth.passwordUpdated' });
    expect(mocks.signIn).toHaveBeenCalledWith({ email: 'owner@example.invalid', password: 'old-safe-pass' });
    expect(mocks.update).toHaveBeenCalledWith({ password: 'new-safe-pass' });
  });

  it('changePassword does not leak provider errors on transport failure', async () => {
    mocks.signIn.mockRejectedValue(new Error('private provider credential'));
    const result = await changePassword({}, pw('new-safe-pass', 'old-safe-pass'));
    expect(result.error).toBeTruthy();
    expect(JSON.stringify(result)).not.toContain('private provider credential');
    expect(mocks.update).not.toHaveBeenCalled();
  });
});
