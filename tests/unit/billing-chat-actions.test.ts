import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  rpc: vi.fn(), getUser: vi.fn(), access: vi.fn(), revalidatePath: vi.fn(),
  redirect: vi.fn((path: string) => { throw new Error(`REDIRECT ${path}`); }),
}));
vi.mock('server-only', () => ({}));
vi.mock('next/navigation', () => ({ redirect: mocks.redirect }));
vi.mock('next/cache', () => ({ revalidatePath: mocks.revalidatePath }));
vi.mock('@/lib/billing-admin-auth', () => ({ getBillingAdminAccess: mocks.access }));
vi.mock('@/lib/supabase/admin', () => ({ createAdminClient: () => ({ rpc: mocks.rpc }) }));
vi.mock('@/lib/supabase/server', () => ({ createClient: async () => ({ auth: { getUser: mocks.getUser } }) }));

import { sendOperatorMessage, sendUserMessage } from '@/actions/billing-chat';

const userId = '3f1c2b4e-5a6d-4e7f-8a9b-0c1d2e3f4a5b';
const requestId = '9d8c7b6a-5e4f-4a3b-8c2d-1e0f9a8b7c6d';
const form = (fields: Record<string, string>) => { const data = new FormData(); for (const [k, v] of Object.entries(fields)) data.set(k, v); return data; };
const redirectedTo = async (run: Promise<void>) => {
  try { await run; } catch (error) { return String((error as Error).message).replace('REDIRECT ', ''); }
  throw new Error('no redirect');
};

describe('sendOperatorMessage', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    mocks.redirect.mockImplementation((path: string) => { throw new Error(`REDIRECT ${path}`); });
    mocks.access.mockResolvedValue({ status: 'ok', user: { id: 'admin' }, operator: 'admin@example.test' });
    mocks.rpc.mockResolvedValue({ data: 'message-id', error: null });
  });

  it.each([{ status: 'denied' }, { status: 'needs_mfa', user: { id: 'admin' } }])('does not call the database for %j', async access => {
    mocks.access.mockResolvedValue(access);
    expect(await redirectedTo(sendOperatorMessage(form({ requestId, body: 'hi' })))).toBe('/admin/billing');
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it('does not call the database for a bad id or an empty or oversized body', async () => {
    expect(await redirectedTo(sendOperatorMessage(form({ requestId: 'nope', body: 'hi' })))).toBe('/admin/billing');
    expect(await redirectedTo(sendOperatorMessage(form({ requestId, body: '   ' })))).toBe(`/admin/billing/requests/${requestId}?msg=failed`);
    expect(await redirectedTo(sendOperatorMessage(form({ requestId, body: 'x'.repeat(2001) })))).toBe(`/admin/billing/requests/${requestId}?msg=failed`);
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it('sends the trimmed text as the signed-in operator, with the ask-info flag from the checkbox', async () => {
    expect(await redirectedTo(sendOperatorMessage(form({ requestId, body: ' Which bank? ', askInfo: 'on' })))).toBe(`/admin/billing/requests/${requestId}?msg=sent`);
    expect(mocks.rpc).toHaveBeenCalledWith('billing_add_operator_message', { target_request: requestId, operator: 'admin@example.test', body: 'Which bank?', ask_info: true });
    await redirectedTo(sendOperatorMessage(form({ requestId, body: 'ok' })));
    expect(mocks.rpc).toHaveBeenLastCalledWith('billing_add_operator_message', { target_request: requestId, operator: 'admin@example.test', body: 'ok', ask_info: false });
  });

  it('shows the rate limit notice for P0429 and a generic failure otherwise', async () => {
    mocks.rpc.mockResolvedValue({ data: null, error: { code: 'P0429' } });
    expect(await redirectedTo(sendOperatorMessage(form({ requestId, body: 'hi' })))).toBe(`/admin/billing/requests/${requestId}?msg=rateLimited`);
    mocks.rpc.mockResolvedValue({ data: null, error: { code: 'P0002' } });
    expect(await redirectedTo(sendOperatorMessage(form({ requestId, body: 'hi' })))).toBe(`/admin/billing/requests/${requestId}?msg=failed`);
    mocks.rpc.mockRejectedValue(new Error('network'));
    expect(await redirectedTo(sendOperatorMessage(form({ requestId, body: 'hi' })))).toBe(`/admin/billing/requests/${requestId}?msg=failed`);
  });
});

describe('sendUserMessage', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    mocks.getUser.mockResolvedValue({ data: { user: { id: userId } }, error: null });
    mocks.rpc.mockResolvedValue({ data: 'message-id', error: null });
  });

  it('rejects an invalid id, an empty or an oversized message without any call', async () => {
    for (const fields of [{ requestId: 'x', body: 'hi' }, { requestId, body: '  ' }, { requestId, body: 'x'.repeat(2001) }, { body: 'hi' }]) {
      expect(await sendUserMessage({}, form(fields))).toEqual({ error: 'msg.billing.messageBad' });
    }
    expect(mocks.getUser).not.toHaveBeenCalled();
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it('needs a signed-in user', async () => {
    mocks.getUser.mockResolvedValue({ data: { user: null }, error: null });
    expect(await sendUserMessage({}, form({ requestId, body: 'hi' }))).toEqual({ error: 'msg.auth.sessionExpired' });
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it('stores the trimmed message for the signed-in user only (the user id never comes from the form)', async () => {
    expect(await sendUserMessage({}, form({ requestId, body: ' hello ', userId: 'someone-else' }))).toEqual({ ok: true });
    expect(mocks.rpc).toHaveBeenCalledWith('billing_add_user_message', { target_user: userId, target_request: requestId, body: 'hello' });
    expect(mocks.revalidatePath).toHaveBeenCalledWith(`/billing/requests/${requestId}`);
  });

  it.each([
    ['P0002', 'msg.billing.receiptNotFound'], ['P0001', 'msg.billing.messageClosed'], ['P0429', 'msg.billing.receiptRateLimited'],
    ['22023', 'msg.billing.messageBad'], ['XX000', 'msg.billing.messageFailed'],
  ])('maps database error %s to %s', async (code, message) => {
    mocks.rpc.mockResolvedValue({ data: null, error: { code } });
    expect(await sendUserMessage({}, form({ requestId, body: 'hi' }))).toEqual({ error: message });
  });

  it('maps a thrown error to the generic failure', async () => {
    mocks.rpc.mockRejectedValue(new Error('network'));
    expect(await sendUserMessage({}, form({ requestId, body: 'hi' }))).toEqual({ error: 'msg.billing.messageFailed' });
  });
});
