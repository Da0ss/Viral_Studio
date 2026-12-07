import { beforeEach, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ admin: vi.fn(), remove: vi.fn() }));
vi.mock('server-only', () => ({}));
vi.mock('@/lib/supabase/admin', () => ({ createAdminClient: mocks.admin }));
import { runOneBillingReceiptCleanup } from '@/lib/billing-receipt-cleanup-adapter';

const user = '0d0d0d0d-0d0d-4d0d-8d0d-0d0d0d0d0d01';
const request = '0c0c0c0c-0c0c-4c0c-8c0c-0c0c0c0c0c01';
const claim = (n: number) => ({ id: `0b0a0a0a-0a0a-4a0a-8a0a-0a0a0a0a0a0${n}`, lease_token: `0e0a0a0a-0a0a-4a0a-8a0a-0a0a0a0a0a0${n}`, attachment_path: `${user}/${request}/r${n}.png`, attempts: 1 });

function setup(options: { claimed?: unknown[]; orphans?: unknown[]; pruned?: number; finish?: unknown } = {}) {
  const rpc = vi.fn(async (name: string) => {
    if (name === 'billing_receipt_claim') return { data: options.claimed ?? [], error: null };
    if (name === 'billing_receipt_finish') return options.finish ?? { data: true, error: null };
    if (name === 'billing_email_prune') return { data: options.pruned ?? 0, error: null };
    if (name === 'billing_receipt_orphans') return { data: options.orphans ?? [], error: null };
    throw new Error(`unexpected ${name}`);
  });
  mocks.admin.mockReturnValue({ rpc, storage: { from: () => ({ remove: mocks.remove }) } });
  return rpc;
}
beforeEach(() => {
  vi.resetAllMocks();
  vi.spyOn(console, 'info').mockImplementation(() => {});
  mocks.remove.mockResolvedValue({ data: [], error: null });
});

it('returns empty when there is nothing to do', async () => {
  setup();
  expect(await runOneBillingReceiptCleanup()).toBe('empty');
  expect(mocks.remove).not.toHaveBeenCalled();
});

it('removes the objects, records success per message, and removes orphans', async () => {
  const rpc = setup({ claimed: [claim(1), claim(2)], orphans: [{ name: 'x/y/z.png' }], pruned: 3 });
  expect(await runOneBillingReceiptCleanup()).toEqual({ claimed: 6, advanced: 6, skipped: 0 });
  expect(mocks.remove).toHaveBeenNthCalledWith(1, [claim(1).attachment_path, claim(2).attachment_path]);
  expect(mocks.remove).toHaveBeenNthCalledWith(2, ['x/y/z.png']);
  expect(rpc).toHaveBeenCalledWith('billing_receipt_finish', { message_id: claim(1).id, token: claim(1).lease_token, failure: null });
  expect(rpc).toHaveBeenCalledWith('billing_receipt_finish', { message_id: claim(2).id, token: claim(2).lease_token, failure: null });
});

it('records a storage failure code for every claimed message and logs no path or id', async () => {
  const rpc = setup({ claimed: [claim(1)] });
  mocks.remove.mockResolvedValueOnce({ data: null, error: { message: 'boom' } });
  expect(await runOneBillingReceiptCleanup()).toEqual({ claimed: 1, advanced: 1, skipped: 0 });
  expect(rpc).toHaveBeenCalledWith('billing_receipt_finish', { message_id: claim(1).id, token: claim(1).lease_token, failure: 'storage_failed' });
  const logged = JSON.stringify(vi.mocked(console.info).mock.calls);
  expect(logged).not.toContain(user); expect(logged).not.toContain('.png'); expect(logged).toContain('storageFailed');
});

it('treats a thrown storage call as a failure and a missing object as success', async () => {
  const rpc = setup({ claimed: [claim(1)] });
  mocks.remove.mockRejectedValueOnce(new Error('network'));
  await runOneBillingReceiptCleanup();
  expect(rpc).toHaveBeenCalledWith('billing_receipt_finish', expect.objectContaining({ failure: 'storage_failed' }));
  rpc.mockClear();
  mocks.remove.mockResolvedValueOnce({ data: null, error: { statusCode: '404', message: 'Object not found' } });
  await runOneBillingReceiptCleanup();
  expect(rpc).toHaveBeenCalledWith('billing_receipt_finish', expect.objectContaining({ failure: null }));
});

it('counts a lost lease as skipped', async () => {
  setup({ claimed: [claim(1)], finish: { data: false, error: null } });
  expect(await runOneBillingReceiptCleanup()).toEqual({ claimed: 1, advanced: 0, skipped: 1 });
});

it('does not remove objects of an invalid claim row and records invalid_row', async () => {
  const rpc = setup({ claimed: [{ ...claim(1), attachment_path: '../escape' }] });
  await runOneBillingReceiptCleanup();
  expect(mocks.remove).not.toHaveBeenCalled();
  expect(rpc).toHaveBeenCalledWith('billing_receipt_finish', { message_id: claim(1).id, token: claim(1).lease_token, failure: 'invalid_row' });
});

it('throws when the result cannot be recorded or orphans cannot be removed', async () => {
  setup({ claimed: [claim(1)], finish: { data: null, error: { code: 'x' } } });
  await expect(runOneBillingReceiptCleanup()).rejects.toThrow('Receipt acknowledgement failed');
  setup({ orphans: [{ name: 'a/b/c.png' }] });
  mocks.remove.mockResolvedValueOnce({ data: null, error: { message: 'boom' } });
  await expect(runOneBillingReceiptCleanup()).rejects.toThrow('Orphan cleanup failed');
});

it('throws when the claim fails', async () => {
  mocks.admin.mockReturnValue({ rpc: vi.fn(async () => ({ data: null, error: { code: 'x' } })) });
  await expect(runOneBillingReceiptCleanup()).rejects.toThrow('Receipt claim failed');
});
