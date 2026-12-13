import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { updateSession } from '@/lib/supabase/proxy';
import { createMfaNoneMarker, hasVerifiedTotp, verifyMfaNoneMarker } from '@/lib/auth/mfa-gate';

const mocks = vi.hoisted(() => ({ create: vi.fn(), getClaims: vi.fn(), getUser: vi.fn() }));
vi.mock('@/lib/supabase/config', () => ({
  hasSupabasePublicConfig: () => true,
  getSupabasePublicConfig: () => ({ url: 'https://example.invalid', anonKey: 'test' }),
}));
vi.mock('@supabase/ssr', () => ({ createServerClient: mocks.create }));

const totp = (status: 'verified' | 'unverified') => ({ id: 'f-1', factor_type: 'totp', status });
const claims = (aal: 'aal1' | 'aal2') => ({ data: { claims: { sub: 'user-1', session_id: 'sess-1', aal } } });
const request = (path: string, cookie?: string) => new NextRequest(`http://localhost${path}`, cookie ? { headers: { cookie } } : undefined);

afterEach(() => vi.unstubAllEnvs());
beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', 'test-service-role-key');
  mocks.create.mockReturnValue({ auth: { getClaims: mocks.getClaims, getUser: mocks.getUser } });
  mocks.getClaims.mockResolvedValue(claims('aal1'));
  mocks.getUser.mockResolvedValue({ data: { user: { id: 'user-1', factors: [] } }, error: null });
});

describe('two-factor gate in the proxy', () => {
  it('sends a password-only session of an account with an authenticator app to the code page', async () => {
    mocks.getUser.mockResolvedValue({ data: { user: { id: 'user-1', factors: [totp('verified')] } }, error: null });
    const response = await updateSession(request('/projects?status=active'));
    expect(response.status).toBe(307);
    const location = new URL(response.headers.get('location')!);
    expect(location.pathname).toBe('/mfa');
    expect(location.searchParams.get('next')).toBe('/projects?status=active');
    expect(response.headers.has('x-middleware-next')).toBe(false);
  });

  it('answers 401 on the API for such a session', async () => {
    mocks.getUser.mockResolvedValue({ data: { user: { id: 'user-1', factors: [totp('verified')] } }, error: null });
    const response = await updateSession(request('/api/projects/x/media'));
    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({ error: 'msg.auth.mfaRequired' });
  });

  it('lets an aal2 session through without asking the Auth server', async () => {
    mocks.getClaims.mockResolvedValue(claims('aal2'));
    const response = await updateSession(request('/create'));
    expect(response.headers.get('x-middleware-next')).toBe('1');
    expect(mocks.getUser).not.toHaveBeenCalled();
  });

  it('lets an account without a verified factor through and remembers that for the session', async () => {
    mocks.getUser.mockResolvedValue({ data: { user: { id: 'user-1', factors: [totp('unverified')] } }, error: null });
    const response = await updateSession(request('/create'));
    expect(response.headers.get('x-middleware-next')).toBe('1');
    const marker = response.cookies.get('mfa_none')?.value;
    expect(verifyMfaNoneMarker(marker, 'user-1', 'sess-1')).toBe(true);
    expect(response.cookies.get('mfa_none')?.httpOnly).toBe(true);
  });

  it('skips the Auth call while the marker matches the user and the session', async () => {
    const marker = createMfaNoneMarker('user-1', 'sess-1')!;
    const response = await updateSession(request('/create', `mfa_none=${marker}`));
    expect(response.headers.get('x-middleware-next')).toBe('1');
    expect(mocks.getUser).not.toHaveBeenCalled();
  });

  it('does not accept a marker of another session or a forged one', async () => {
    mocks.getUser.mockResolvedValue({ data: { user: { id: 'user-1', factors: [totp('verified')] } }, error: null });
    for (const marker of [createMfaNoneMarker('user-1', 'sess-other')!, createMfaNoneMarker('user-2', 'sess-1')!, `user-1.sess-1.${Date.now() + 60_000}.00`]) {
      const response = await updateSession(request('/create', `mfa_none=${marker}`));
      expect(new URL(response.headers.get('location')!).pathname).toBe('/mfa');
    }
  });

  it('fails closed when Auth cannot answer', async () => {
    mocks.getUser.mockResolvedValue({ data: { user: null }, error: { status: 0, name: 'AuthRetryableFetchError' } });
    const page = await updateSession(request('/create'));
    expect(new URL(page.headers.get('location')!).pathname).toBe('/mfa');
    const api = await updateSession(request('/api/projects/x/media'));
    expect(api.status).toBe(503);
  });

  it('leaves public pages, the code page and the admin code page alone', async () => {
    mocks.getUser.mockResolvedValue({ data: { user: { id: 'user-1', factors: [totp('verified')] } }, error: null });
    for (const path of ['/', '/pricing', '/mfa', '/admin/mfa']) {
      const response = await updateSession(request(path));
      expect(response.headers.get('x-middleware-next')).toBe('1');
    }
  });
});

describe('mfa-gate helpers', () => {
  it('counts only verified TOTP factors', () => {
    expect(hasVerifiedTotp({ factors: [totp('verified')] })).toBe(true);
    expect(hasVerifiedTotp({ factors: [totp('unverified')] })).toBe(false);
    expect(hasVerifiedTotp({ factors: [{ factor_type: 'phone', status: 'verified' }] })).toBe(false);
    expect(hasVerifiedTotp(null)).toBe(false);
  });

  it('rejects an expired marker and works without a server secret', () => {
    const marker = createMfaNoneMarker('user-1', 'sess-1', 0)!;
    expect(verifyMfaNoneMarker(marker, 'user-1', 'sess-1', 16 * 60 * 1000)).toBe(false);
    vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', '');
    expect(createMfaNoneMarker('user-1', 'sess-1')).toBeNull();
    expect(verifyMfaNoneMarker(marker, 'user-1', 'sess-1', 1)).toBe(false);
  });
});
