import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  rpc: vi.fn(), upload: vi.fn(), remove: vi.fn(), getUser: vi.fn(), revalidatePath: vi.fn(),
}));
vi.mock('server-only', () => ({}));
vi.mock('next/cache', () => ({ revalidatePath: mocks.revalidatePath }));
vi.mock('@/lib/supabase/admin', () => ({
  createAdminClient: () => ({ rpc: mocks.rpc, storage: { from: () => ({ upload: mocks.upload, remove: mocks.remove }) } }),
}));
vi.mock('@/lib/supabase/server', () => ({ createClient: async () => ({ auth: { getUser: mocks.getUser } }) }));

import { uploadKaspiReceipt } from '@/actions/billing-receipts';

const userId = '3f1c2b4e-5a6d-4e7f-8a9b-0c1d2e3f4a5b';
const requestId = '9d8c7b6a-5e4f-4a3b-8c2d-1e0f9a8b7c6d';
const png = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3];

function form(options: { file?: File | string | null; comment?: string; id?: string; plan?: string; amountKzt?: string } = {}) {
  const data = new FormData();
  data.set('requestId', options.id ?? requestId);
  if (options.plan !== undefined) data.set('plan', options.plan);
  if (options.amountKzt !== undefined) data.set('amountKzt', options.amountKzt);
  const file = options.file === undefined ? new File([new Uint8Array(png)], 'receipt.png', { type: 'image/png' }) : options.file;
  if (file !== null) data.set('file', file);
  if (options.comment !== undefined) data.set('comment', options.comment);
  return data;
}

describe('uploadKaspiReceipt', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    mocks.getUser.mockResolvedValue({ data: { user: { id: userId } }, error: null });
    mocks.upload.mockResolvedValue({ data: {}, error: null });
    mocks.remove.mockResolvedValue({ data: [], error: null });
    mocks.rpc.mockResolvedValue({ data: 'message-id', error: null });
  });

  it('uploads to the private bucket and records the receipt', async () => {
    expect(await uploadKaspiReceipt({}, form({ comment: '  paid  ' }))).toEqual({ ok: true });
    const [path, , options] = mocks.upload.mock.calls[0];
    expect(path).toMatch(new RegExp(`^${userId}/${requestId}/[0-9a-f-]{36}\\.png$`));
    expect(options).toEqual({ contentType: 'image/png', upsert: false });
    expect(mocks.rpc).toHaveBeenCalledWith('billing_add_receipt', {
      target_user: userId, target_request: requestId, comment: 'paid', path, mime: 'image/png', size: png.length,
    });
    expect(mocks.remove).not.toHaveBeenCalled();
    expect(mocks.revalidatePath).toHaveBeenCalledWith('/admin/billing');
  });

  it('refuses the receipt when the request moved to another plan after the page showed it', async () => {
    mocks.rpc.mockImplementation(async (name: string) => name === 'billing_get_thread'
      ? { data: [{ id: requestId, plan: 'studio', amount_kzt: 10000, status: 'pending' }], error: null }
      : { data: 'message-id', error: null });
    expect(await uploadKaspiReceipt({}, form({ plan: 'pro', amountKzt: '5000' }))).toEqual({ error: 'msg.billing.receiptPlanChanged' });
    expect(mocks.upload).not.toHaveBeenCalled();
    expect(mocks.rpc).not.toHaveBeenCalledWith('billing_add_receipt', expect.anything());
  });

  it('accepts the receipt when the plan and amount still match', async () => {
    mocks.rpc.mockImplementation(async (name: string) => name === 'billing_get_thread'
      ? { data: [{ id: requestId, plan: 'pro', amount_kzt: 5000, status: 'pending' }], error: null }
      : { data: 'message-id', error: null });
    expect(await uploadKaspiReceipt({}, form({ plan: 'pro', amountKzt: '5000' }))).toEqual({ ok: true });
    expect(mocks.upload).toHaveBeenCalledTimes(1);
  });

  it('sends a null comment when none was given', async () => {
    await uploadKaspiReceipt({}, form());
    expect(mocks.rpc.mock.calls[0][1].comment).toBeNull();
  });

  it('requires a signed-in user', async () => {
    mocks.getUser.mockResolvedValue({ data: { user: null }, error: null });
    expect(await uploadKaspiReceipt({}, form())).toEqual({ error: 'msg.auth.sessionExpired' });
    expect(mocks.upload).not.toHaveBeenCalled();
  });

  it.each([
    ['an unsupported type', new File([new Uint8Array(png)], 'a.gif', { type: 'image/gif' })],
    ['an empty file', new File([], 'a.png', { type: 'image/png' })],
    ['no file', null],
    ['text instead of a file', 'receipt.png'],
    ['a magic-byte mismatch', new File([new Uint8Array([0xff, 0xd8, 0xff, 0xe0])], 'a.png', { type: 'image/png' })],
    ['a script declared as a PDF', new File(['<script>alert(1)</script>'], 'a.pdf', { type: 'application/pdf' })],
  ])('rejects %s without touching storage', async (_name, file) => {
    expect(await uploadKaspiReceipt({}, form({ file }))).toEqual({ error: 'msg.billing.receiptBad' });
    expect(mocks.upload).not.toHaveBeenCalled();
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it('rejects files over 4 MiB', async () => {
    const big = new File([new Uint8Array(4 * 1024 * 1024 + 1)], 'a.png', { type: 'image/png' });
    expect(await uploadKaspiReceipt({}, form({ file: big }))).toEqual({ error: 'msg.billing.receiptTooLarge' });
    expect(mocks.upload).not.toHaveBeenCalled();
  });

  it('accepts a file of exactly 4 MiB', async () => {
    const bytes = new Uint8Array(4 * 1024 * 1024); bytes.set(png);
    expect(await uploadKaspiReceipt({}, form({ file: new File([bytes], 'a.png', { type: 'image/png' }) }))).toEqual({ ok: true });
  });

  it('rejects a bad request id and a long comment', async () => {
    expect(await uploadKaspiReceipt({}, form({ id: 'not-a-uuid' }))).toEqual({ error: 'msg.billing.receiptBad' });
    expect(await uploadKaspiReceipt({}, form({ comment: 'x'.repeat(501) }))).toEqual({ error: 'msg.billing.receiptBad' });
    expect(mocks.upload).not.toHaveBeenCalled();
  });

  it('reports a failed upload and does not call the database', async () => {
    mocks.upload.mockResolvedValue({ data: null, error: { message: 'boom' } });
    expect(await uploadKaspiReceipt({}, form())).toEqual({ error: 'msg.billing.receiptFailed' });
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it.each([
    ['P0002', 'msg.billing.receiptNotFound'],
    ['P0001', 'msg.billing.receiptNotPending'],
    ['P0430', 'msg.billing.receiptTooMany'],
    ['P0429', 'msg.billing.receiptRateLimited'],
    ['22023', 'msg.billing.receiptBad'],
    ['XX000', 'msg.billing.receiptFailed'],
  ])('deletes the uploaded object when the database answers %s', async (code, key) => {
    mocks.rpc.mockResolvedValue({ data: null, error: { code, message: 'detail with secret comment' } });
    expect(await uploadKaspiReceipt({}, form({ comment: 'secret comment' }))).toEqual({ error: key });
    const path = mocks.upload.mock.calls[0][0];
    expect(mocks.remove).toHaveBeenCalledWith([path]);
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
    const logged = JSON.stringify(vi.mocked(console.error).mock.calls);
    expect(logged).not.toContain('secret comment');
    expect(logged).not.toContain(path);
  });

  it('still reports the database error when deleting the object fails', async () => {
    mocks.rpc.mockResolvedValue({ data: null, error: { code: 'P0430', message: 'x' } });
    mocks.remove.mockRejectedValue(new Error('storage down'));
    expect(await uploadKaspiReceipt({}, form())).toEqual({ error: 'msg.billing.receiptTooMany' });
  });

  it('keeps the object when the database call throws, because the receipt may have been saved', async () => {
    mocks.rpc.mockRejectedValue(new Error('timeout'));
    expect(await uploadKaspiReceipt({}, form())).toEqual({ error: 'msg.billing.receiptFailed' });
    expect(mocks.remove).not.toHaveBeenCalled();
  });
});
