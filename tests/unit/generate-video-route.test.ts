import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ client: vi.fn(), getUser: vi.fn(), fetch: vi.fn() }));
vi.mock('@/lib/supabase/server', () => ({ createClient: mocks.client }));
import { POST } from '@/app/api/generate-video/route';

const make = (body: string = JSON.stringify({ prompt: 'a cat', model: 'ltx' }), origin: string | null = 'https://app.test') =>
  new Request('https://app.test/api/generate-video', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(origin ? { Origin: origin } : {}) },
    body,
  });
const json = (data: unknown, ok = true) => ({ ok, status: ok ? 200 : 500, json: async () => data });

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv('NEXT_PUBLIC_APP_URL', 'https://app.test');
  vi.stubEnv('GENERATION_ENABLED', 'true');
  vi.stubEnv('FAL_KEY', 'test-key');
  vi.stubGlobal('fetch', mocks.fetch);
  mocks.getUser.mockResolvedValue({ data: { user: { id: 'u1' } }, error: null });
  mocks.client.mockResolvedValue({ auth: { getUser: mocks.getUser } });
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.useRealTimers(); });

it('returns 503 and does not fetch when generation is disabled', async () => {
  vi.stubEnv('GENERATION_ENABLED', 'false');
  const res = await POST(make());
  expect(res.status).toBe(503);
  expect(await res.json()).toEqual({ error: 'msg.generation.disabled' });
  expect(mocks.fetch).not.toHaveBeenCalled();
});

it('returns 403 for a foreign origin', async () => {
  const res = await POST(make(undefined, 'https://attacker.test'));
  expect(res.status).toBe(403);
  expect(mocks.fetch).not.toHaveBeenCalled();
});

it('returns 401 without a user', async () => {
  mocks.getUser.mockResolvedValue({ data: { user: null }, error: null });
  const res = await POST(make());
  expect(res.status).toBe(401);
  expect(mocks.fetch).not.toHaveBeenCalled();
});

it('returns 400 for bad JSON', async () => {
  const res = await POST(make('{not json'));
  expect(res.status).toBe(400);
  expect(mocks.fetch).not.toHaveBeenCalled();
});

it('returns 502 immediately when COMPLETED has no video URL', async () => {
  vi.useFakeTimers();
  mocks.fetch
    .mockResolvedValueOnce(json({ request_id: 'r1' }))
    .mockResolvedValueOnce(json({ status: 'COMPLETED' }))
    .mockResolvedValueOnce(json({}));
  const pending = POST(make());
  await vi.advanceTimersByTimeAsync(4000);
  const res = await pending;
  expect(res.status).toBe(502);
  expect(mocks.fetch).toHaveBeenCalledTimes(3);
});

it('does not leak upstream text on non-OK submit', async () => {
  mocks.fetch.mockResolvedValueOnce(json({ detail: 'secret upstream' }, false));
  const res = await POST(make());
  expect(res.status).toBe(502);
  expect(JSON.stringify(await res.json())).not.toContain('secret');
});
