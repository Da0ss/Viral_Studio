import { beforeEach, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { updateSession } from '@/lib/supabase/proxy';
const mocks = vi.hoisted(() => ({ configured: vi.fn(), create: vi.fn() }));
vi.mock('@/lib/supabase/config', () => ({
  hasSupabasePublicConfig: mocks.configured,
  getSupabasePublicConfig: () => ({ url: 'https://example.invalid', anonKey: 'test' }),
}));
vi.mock('@supabase/ssr', () => ({ createServerClient: mocks.create }));
beforeEach(() => {
  vi.resetAllMocks(); mocks.configured.mockReturnValue(true);
  mocks.create.mockReturnValue({ auth: { getClaims: vi.fn().mockResolvedValue({ data: null }) } });
});
it.each(['/api/internal/workers', '/api/internal/worker-metrics'])('delegates the exact worker route %s to machine authentication', async path => {
  const response = await updateSession(new NextRequest(`http://localhost${path}`));
  expect(response.headers.get('x-middleware-next')).toBe('1');
  expect(mocks.create).not.toHaveBeenCalled(); expect(mocks.configured).not.toHaveBeenCalled();
});
it.each(['/api/internal/media-cleanup', '/api/internal/media-upload-reconcile', '/api/internal/workers/other', '/api/internal/workers-extra', '/api/internal/worker-metrics/other', '/api/internal/worker-metrics-extra', '/api/projects/test/media'])('retains guest API denial for %s', async path => {
  const response = await updateSession(new NextRequest(`http://localhost${path}`));
  expect(response.status).toBe(401); expect(mocks.create).toHaveBeenCalledTimes(1);
});

it('redirects guests without forwarding middleware continuation headers and preserves the requested filter', async () => {
  const response = await updateSession(new NextRequest('http://localhost/projects?status=active'));
  expect(response.status).toBe(307);
  expect(new URL(response.headers.get('location')!).searchParams.get('next')).toBe('/projects?status=active');
  expect(response.headers.has('x-middleware-next')).toBe(false);
});

it('preserves refreshed auth cookies and cache controls on login redirects', async () => {
  mocks.create.mockImplementation((_url, _key, options) => ({ auth: { getClaims: async () => {
    options.cookies.setAll([{ name: 'session', value: 'fresh', options: { httpOnly: true } }], { 'Cache-Control': 'private, no-store', Pragma: 'no-cache' });
    return { data: { claims: { sub: 'user' } } };
  }, getUser: async () => ({ data: { user: { id: 'user' } }, error: null }) } }));
  const response = await updateSession(new NextRequest('http://localhost/login'));
  expect(response.status).toBe(307);
  expect(response.cookies.get('session')?.value).toBe('fresh');
  expect(response.headers.get('cache-control')).toBe('private, no-store');
  expect(response.headers.get('pragma')).toBe('no-cache');
  expect(response.headers.has('x-middleware-next')).toBe(false);
});

it('shows the sign-in form and clears cookies when the session was revoked on the server', async () => {
  const signOut = vi.fn(async () => ({ error: null }));
  mocks.create.mockReturnValue({ auth: {
    getClaims: async () => ({ data: { claims: { sub: 'user' } } }),
    getUser: async () => ({ data: { user: null }, error: { status: 403, code: 'session_not_found', name: 'AuthApiError' } }),
    signOut,
  } });
  const response = await updateSession(new NextRequest('http://localhost/login?next=%2Fonboarding'));
  expect(response.status).toBe(200);
  expect(response.headers.get('x-middleware-next')).toBe('1');
  expect(signOut).toHaveBeenCalledWith({ scope: 'local' });
});

it('keeps the cookies but does not redirect when Auth cannot be reached', async () => {
  const signOut = vi.fn();
  mocks.create.mockReturnValue({ auth: {
    getClaims: async () => ({ data: { claims: { sub: 'user' } } }),
    getUser: async () => ({ data: { user: null }, error: { status: 0, name: 'AuthRetryableFetchError' } }),
    signOut,
  } });
  const response = await updateSession(new NextRequest('http://localhost/register'));
  expect(response.status).toBe(200);
  expect(signOut).not.toHaveBeenCalled();
});

it('lets a guest reach the 404 page for an unknown address instead of the sign-in form', async () => {
  const response = await updateSession(new NextRequest('http://localhost/nesuschestvuet'));
  expect(response.headers.get('x-middleware-next')).toBe('1');
  expect(response.headers.has('location')).toBe(false);
});

it.each(['/create', '/projects/abc', '/generations', '/media', '/team/accept', '/cabinet', '/admin/metrics', '/billing/requests', '/onboarding', '/profile', '/notifications', '/change-password'])('still sends a guest from %s to sign in', async path => {
  const response = await updateSession(new NextRequest(`http://localhost${path}`));
  expect(response.status).toBe(307);
  expect(new URL(response.headers.get('location')!).pathname).toBe('/login');
});
