import { beforeEach, describe, expect, it, vi } from 'vitest';
import { login, register, requestPasswordReset, updatePassword } from '@/actions/auth';

const mocks = vi.hoisted(() => ({ client: vi.fn(), signUp: vi.fn(), signIn: vi.fn(), reset: vi.fn(), getUser: vi.fn(), update: vi.fn(), revalidate: vi.fn() }));
vi.mock('@/lib/supabase/server', () => ({ createClient: mocks.client }));
vi.mock('@/lib/supabase/config', () => ({ getAppUrl: () => 'https://app.example.invalid' }));
vi.mock('next/cache', () => ({ revalidatePath: mocks.revalidate }));
vi.mock('next/navigation', () => ({ redirect: (path: string) => { throw new Error(`NEXT_REDIRECT:${path}`); } }));

function form(next: string) {
  const data = new FormData();
  data.set('email', 'invitee@example.invalid');
  data.set('password', 'safe-pass-123');
  data.set('next', next);
  return data;
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.client.mockResolvedValue({ auth: { signUp: mocks.signUp, signInWithPassword: mocks.signIn, resetPasswordForEmail: mocks.reset, getUser: mocks.getUser, updateUser: mocks.update } });
  mocks.signUp.mockResolvedValue({ data: { session: null }, error: null });
  mocks.signIn.mockResolvedValue({ error: null });
  mocks.reset.mockResolvedValue({ error: null });
  mocks.getUser.mockResolvedValue({ data: { user: { id: 'user' } }, error: null });
  mocks.update.mockResolvedValue({ error: null });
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
  });
});

describe('Auth errors returned by supabase-js', () => {
  const transport = { name: 'AuthRetryableFetchError', status: 0 };
  const apiError = { name: 'AuthApiError', status: 400 };
  it('login returns the network message for a transport error', async () => {
    mocks.signIn.mockResolvedValue({ error: transport });
    expect(await login({}, form('/projects'))).toEqual({ error: 'msg.auth.loginNetworkFailed' });
  });
  it('login returns invalidCredentials for an API error', async () => {
    mocks.signIn.mockResolvedValue({ error: apiError });
    expect(await login({}, form('/projects'))).toEqual({ error: 'msg.auth.invalidCredentials' });
  });
  it('register returns the network message for a transport error', async () => {
    mocks.signUp.mockResolvedValue({ data: { session: null }, error: transport });
    expect(await register({}, form('/projects'))).toEqual({ error: 'msg.auth.registerNetworkFailed' });
  });
  it('register returns registerFailed for an API error', async () => {
    mocks.signUp.mockResolvedValue({ data: { session: null }, error: apiError });
    expect(await register({}, form('/projects'))).toEqual({ error: 'msg.auth.registerFailed' });
  });
  it('updatePassword maps transport and API errors', async () => {
    mocks.update.mockResolvedValue({ error: transport });
    expect(await updatePassword({}, form('/projects'))).toEqual({ error: 'msg.auth.passwordNetworkFailed' });
    mocks.update.mockResolvedValue({ error: apiError });
    expect(await updatePassword({}, form('/projects'))).toEqual({ error: 'msg.auth.passwordFailed' });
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
  });
});
