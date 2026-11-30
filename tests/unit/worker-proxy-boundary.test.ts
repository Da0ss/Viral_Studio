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
it.each(['/api/internal/media-cleanup', '/api/internal/media-upload-reconcile', '/api/internal/workers', '/api/internal/worker-metrics'])('delegates the exact worker route %s to machine authentication', async path => {
  const response = await updateSession(new NextRequest(`http://localhost${path}`));
  expect(response.headers.get('x-middleware-next')).toBe('1');
  expect(mocks.create).not.toHaveBeenCalled(); expect(mocks.configured).not.toHaveBeenCalled();
});
it.each(['/api/internal/media-cleanup/other', '/api/internal/media-cleanup-extra', '/api/internal/workers/other', '/api/internal/workers-extra', '/api/internal/worker-metrics/other', '/api/internal/worker-metrics-extra', '/api/projects/test/media'])('retains guest API denial for %s', async path => {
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
  } } }));
  const response = await updateSession(new NextRequest('http://localhost/login'));
  expect(response.status).toBe(307);
  expect(response.cookies.get('session')?.value).toBe('fresh');
  expect(response.headers.get('cache-control')).toBe('private, no-store');
  expect(response.headers.get('pragma')).toBe('no-cache');
  expect(response.headers.has('x-middleware-next')).toBe(false);
});

it.each([
  ['/login?next=%2Fprojects%3Fstatus%3Dactive&x=1', 'http://localhost/projects?status=active'],
  ['/register?next=%2F%2Fevil.com', 'http://localhost/create'],
  ['/login?next=%2F.%2F%2Fevil.com', 'http://localhost/create'],
  ['/login', 'http://localhost/create'],
])('redirects authenticated user from %s to %s', async (path, expected) => {
  mocks.create.mockReturnValue({ auth: { getClaims: vi.fn().mockResolvedValue({ data: { claims: { sub: 'user' } } }) } });
  const response = await updateSession(new NextRequest(`http://localhost${path}`));
  expect(response.status).toBe(307);
  expect(response.headers.get('location')).toBe(expected);
});
