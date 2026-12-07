import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ admin: vi.fn(), send: vi.fn() }));
vi.mock('server-only', () => ({}));
vi.mock('@/lib/supabase/admin', () => ({ createAdminClient: mocks.admin }));
vi.mock('@/lib/billing-email', async importOriginal => ({ ...(await importOriginal<typeof import('@/lib/billing-email')>()), sendBillingEmail: mocks.send }));
import { runOneBillingEmail, sendRequestEmailNow } from '@/lib/billing-email-adapter';

const claimed = {
  id: '12121212-1212-4212-8212-121212121212', request_id: '3f1c2b4e-5a6d-4e7f-8a9b-0c1d2e3f4a5b', to_email: 'user@example.test',
  kind: 'approved', locale: 'ru', payload: { reference: 'VS-1A2B3C', plan: 'pro', amount_kzt: 5000, period_end: '2027-01-07T10:00:00Z' }, attempts: 1,
};
function setup(claim: unknown = { data: [claimed], error: null }, complete: unknown = { data: 'sent', error: null }) {
  const rpc = vi.fn().mockResolvedValueOnce(claim).mockResolvedValue(complete);
  mocks.admin.mockReturnValue({ rpc });
  return rpc;
}
beforeEach(() => { vi.resetAllMocks(); vi.spyOn(console, 'error').mockImplementation(() => {}); });
afterEach(() => vi.unstubAllEnvs());

it('claims, sends and completes ok', async () => {
  const rpc = setup(); mocks.send.mockResolvedValue({ ok: true });
  expect(await runOneBillingEmail(Date.now() + 60_000)).toBe('completed');
  expect(rpc.mock.calls).toEqual([
    ['billing_email_claim', { lease_seconds: 300 }],
    ['billing_email_complete', { email_id: claimed.id, ok: true, error: null }],
  ]);
});

it('records a failure code and reports a scheduled retry', async () => {
  const rpc = setup({ data: [claimed], error: null }, { data: 'pending', error: null }); mocks.send.mockResolvedValue({ ok: false, error: 'http_500' });
  expect(await runOneBillingEmail()).toBe('retry_scheduled');
  expect(rpc).toHaveBeenLastCalledWith('billing_email_complete', { email_id: claimed.id, ok: false, error: 'http_500' });
});

it('returns empty when nothing is due and throws when the claim fails', async () => {
  setup({ data: [], error: null });
  expect(await runOneBillingEmail()).toBe('empty');
  setup({ data: null, error: { code: '57014' } });
  await expect(runOneBillingEmail()).rejects.toThrow('Email claim failed');
});

it('throws when the result cannot be recorded, so the queue counts a failure', async () => {
  setup({ data: [claimed], error: null }, { data: null, error: { code: '57014' } }); mocks.send.mockResolvedValue({ ok: true });
  await expect(runOneBillingEmail()).rejects.toThrow('Email acknowledgement failed');
});

it('fails an unparsable claimed row with a code instead of sending it', async () => {
  const rpc = setup({ data: [{ ...claimed, kind: 'weird' }], error: null });
  expect(await runOneBillingEmail()).toBe('retry_scheduled');
  expect(mocks.send).not.toHaveBeenCalled();
  expect(rpc).toHaveBeenLastCalledWith('billing_email_complete', { email_id: claimed.id, ok: false, error: 'invalid_row' });
});

it('immediate send does nothing while the queue is disabled', async () => {
  vi.stubEnv('BILLING_EMAIL_ENABLED', 'false');
  await sendRequestEmailNow(claimed.request_id);
  expect(mocks.admin).not.toHaveBeenCalled();
});

it('immediate send claims by request with a short timeout and never throws', async () => {
  vi.stubEnv('BILLING_EMAIL_ENABLED', 'true'); vi.stubEnv('RESEND_API_KEY', 'k'); vi.stubEnv('BILLING_EMAIL_FROM', 'a <a@b.c>');
  const rpc = setup(); mocks.send.mockResolvedValue({ ok: true });
  await sendRequestEmailNow(claimed.request_id);
  expect(mocks.admin).toHaveBeenCalledWith({ requestTimeoutMs: 5_000 });
  expect(rpc.mock.calls[0]).toEqual(['billing_email_claim_by_request', { target_request: claimed.request_id, lease_seconds: 60 }]);
  expect(rpc).toHaveBeenLastCalledWith('billing_email_complete', { email_id: claimed.id, ok: true, error: null });
  mocks.admin.mockImplementation(() => { throw new Error('no service key'); });
  await expect(sendRequestEmailNow(claimed.request_id)).resolves.toBeUndefined();
});
