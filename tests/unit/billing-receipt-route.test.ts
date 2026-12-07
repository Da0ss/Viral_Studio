import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ access: vi.fn(), rpc: vi.fn(), sign: vi.fn(), from: vi.fn() }));
vi.mock('server-only', () => ({}));
vi.mock('@/lib/billing-admin-auth', () => ({ getBillingAdminAccess: mocks.access }));
vi.mock('@/lib/supabase/admin', () => ({
  createAdminClient: () => ({ rpc: mocks.rpc, storage: { from: mocks.from } }),
}));

import { GET } from '@/app/admin/billing/receipt/[messageId]/route';

const messageId = '9d8c7b6a-5e4f-4a3b-8c2d-1e0f9a8b7c6d';
const call = (id = messageId) => GET(new Request(`http://localhost/admin/billing/receipt/${id}`), { params: Promise.resolve({ messageId: id }) });

describe('admin receipt route', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    mocks.access.mockResolvedValue({ status: 'ok', user: { id: 'admin' }, operator: 'admin@example.test' });
    mocks.rpc.mockResolvedValue({ data: [{ path: 'u/r/f.png', mime: 'image/png' }], error: null });
    mocks.sign.mockResolvedValue({ data: { signedUrl: 'https://storage.example.test/sign?token=abc' }, error: null });
    mocks.from.mockReturnValue({ createSignedUrl: mocks.sign });
  });

  it.each([{ status: 'denied' }, { status: 'needs_mfa', user: { id: 'admin' } }])('answers 404 without any lookup for %j', async access => {
    mocks.access.mockResolvedValue(access);
    const response = await call();
    expect(response.status).toBe(404);
    expect(mocks.rpc).not.toHaveBeenCalled();
    expect(mocks.sign).not.toHaveBeenCalled();
  });

  it('answers 404 for an id that is not a uuid', async () => {
    expect((await call('../../x')).status).toBe(404);
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it('redirects an admin to a 300 second signed URL, uncached and without a referrer', async () => {
    const response = await call();
    expect(response.status).toBe(302);
    expect(response.headers.get('location')).toBe('https://storage.example.test/sign?token=abc');
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(response.headers.get('referrer-policy')).toBe('no-referrer');
    expect(mocks.rpc).toHaveBeenCalledWith('billing_get_receipt', { target_message: messageId });
    expect(mocks.from).toHaveBeenCalledWith('billing-receipts');
    expect(mocks.sign).toHaveBeenCalledWith('u/r/f.png', 300);
  });

  it('answers 404 when the message has no receipt or signing fails', async () => {
    mocks.rpc.mockResolvedValue({ data: [], error: null });
    expect((await call()).status).toBe(404);
    mocks.rpc.mockResolvedValue({ data: [{ path: 'u/r/f.png', mime: 'image/png' }], error: null });
    mocks.sign.mockResolvedValue({ data: null, error: { message: 'missing' } });
    const response = await call();
    expect(response.status).toBe(404);
    expect(response.headers.get('location')).toBeNull();
  });
});
