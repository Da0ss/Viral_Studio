import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ access: vi.fn(), rpc: vi.fn() }));
vi.mock('server-only', () => ({}));
vi.mock('@/lib/billing-admin-auth', () => ({ getBillingAdminAccess: mocks.access }));
vi.mock('@/lib/supabase/admin', () => ({ createAdminClient: () => ({ rpc: mocks.rpc }) }));

import { GET } from '@/app/admin/billing/unread/route';

describe('admin unread route', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    mocks.access.mockResolvedValue({ status: 'ok', user: { id: 'admin' }, operator: 'admin@example.test' });
    mocks.rpc.mockResolvedValue({ data: 4, error: null });
  });

  it.each([{ status: 'denied' }, { status: 'needs_mfa', user: { id: 'admin' } }])('answers an empty 404 without a lookup for %j', async access => {
    mocks.access.mockResolvedValue(access);
    const response = await GET();
    expect(response.status).toBe(404);
    expect(await response.text()).toBe('');
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it('returns the count uncached for an admin', async () => {
    const response = await GET();
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ count: 4 });
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(mocks.rpc).toHaveBeenCalledWith('billing_unread_count');
  });

  it('answers 503 without a count when the database fails', async () => {
    mocks.rpc.mockResolvedValue({ data: null, error: { code: 'PGRST500' } });
    const response = await GET();
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ error: 'unavailable' });
  });
});
