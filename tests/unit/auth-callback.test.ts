import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { NextRequest } from 'next/server';

const { createClient, exchange } = vi.hoisted(() => ({ createClient: vi.fn(), exchange: vi.fn() }));
vi.mock('@/lib/supabase/server', () => ({ createClient }));
import { verifyRecoveryMarker } from '@/lib/auth/recovery';
import { GET } from '@/app/auth/callback/route';

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv('NODE_ENV', 'production');
  vi.stubEnv('NEXT_PUBLIC_APP_URL', 'https://app.test');
  createClient.mockResolvedValue({ auth: { exchangeCodeForSession: exchange } });
  vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', 'test-service-role-key');
  exchange.mockResolvedValue({ data: { user: { id: 'user-1' }, session: { access_token: `h.${Buffer.from(JSON.stringify({ session_id: 'sess-1' })).toString('base64url')}.s` } }, error: null });
});
afterEach(() => vi.unstubAllEnvs());

test('callback keeps a safe internal destination', async () => {
  const result = await GET(new NextRequest('https://app.test/auth/callback?code=temporary&next=%2Fprojects%3Fstatus%3Dactive'));
  expect(result.headers.get('location')).toBe('https://app.test/projects?status=active');
});

test('callback preserves the team invitation token after email confirmation', async () => {
  const next = '/team/accept?token=abcdefghijklmnopqrstuvwxyzABCDEFG_0123456789';
  const result = await GET(new NextRequest(`https://app.test/auth/callback?code=temporary&${new URLSearchParams({ next })}`));
  expect(result.headers.get('location')).toBe(`https://app.test${next}`);
});

test('recovery callback redirects to the configured origin so its session cookie remains in scope', async () => {
  const result = await GET(new NextRequest('http://localhost:3001/auth/callback?code=temporary&next=%2Freset-password'));
  expect(result.headers.get('location')).toBe('https://app.test/reset-password');
});

test('callback rejects an external destination', async () => {
  const result = await GET(new NextRequest('https://app.test/auth/callback?code=temporary&next=https://evil.test'));
  expect(new URL(result.headers.get('location')!).origin).toBe('https://app.test');
});

test.each(['configuration', 'network'])('callback safely redirects after %s failure', async kind => {
  if (kind === 'configuration') createClient.mockRejectedValue(new Error('sensitive configuration'));
  else exchange.mockRejectedValue(new Error('sensitive provider response'));
  const result = await GET(new NextRequest('https://app.test/auth/callback?code=temporary'));
  expect(result.headers.get('location')).toBe('https://app.test/login?error=callback');
});

test('callback fails closed when the production public origin is missing', async () => {
  vi.stubEnv('NEXT_PUBLIC_APP_URL', undefined);
  const result = await GET(new NextRequest('http://attacker.test/auth/callback?code=temporary'));
  expect(result.status).toBe(503);
  expect(result.headers.get('location')).toBeNull();
});

test('recovery callback sets the short-lived httpOnly recovery marker', async () => {
  const result = await GET(new NextRequest('https://app.test/auth/callback?code=temporary&next=%2Freset-password'));
  const cookie = result.cookies.get('pw_recovery');
  expect(cookie?.value).toMatch(/^user-1\.sess-1\.\d+\.[0-9a-f]{64}$/);
  expect(verifyRecoveryMarker(cookie?.value, 'user-1', 'sess-1')).toBe(true);
  expect(verifyRecoveryMarker(cookie?.value, 'user-1', 'sess-2')).toBe(false);
  expect(verifyRecoveryMarker(cookie?.value, 'user-2', 'sess-1')).toBe(false);
  expect(result.headers.get('set-cookie')).toMatch(/HttpOnly/i);
});

test('ordinary callbacks and failed exchanges do not set the recovery marker', async () => {
  const ordinary = await GET(new NextRequest('https://app.test/auth/callback?code=temporary&next=%2Fprojects'));
  expect(ordinary.cookies.get('pw_recovery')).toBeUndefined();
  exchange.mockResolvedValue({ error: { message: 'bad' } });
  const failed = await GET(new NextRequest('https://app.test/auth/callback?code=temporary&next=%2Freset-password'));
  expect(failed.cookies.get('pw_recovery')).toBeUndefined();
});
