import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  rpc: vi.fn(), access: vi.fn(), user: vi.fn(),
  notFound: vi.fn(() => { throw new Error('NOT_FOUND'); }),
  redirect: vi.fn((path: string) => { throw new Error(`REDIRECT ${path}`); }),
}));
vi.mock('server-only', () => ({}));
vi.mock('next/navigation', () => ({ notFound: mocks.notFound, redirect: mocks.redirect }));
vi.mock('@/lib/billing-admin-auth', () => ({ getBillingAdminAccess: mocks.access }));
vi.mock('@/lib/supabase/admin', () => ({ createAdminClient: () => ({ rpc: mocks.rpc }) }));
vi.mock('@/lib/supabase/server', () => ({ getCurrentUser: mocks.user }));
vi.mock('@/lib/i18n/server', () => ({ getServerTranslator: async () => ({ locale: 'en', t: (key: string) => key }) }));
vi.mock('@/actions/billing', () => ({ approveKaspiRequest: vi.fn(), rejectKaspiRequest: vi.fn(), undoKaspiDecision: vi.fn() }));
vi.mock('@/actions/billing-chat', () => ({ sendOperatorMessage: vi.fn(), sendUserMessage: vi.fn() }));
vi.mock('@/actions/billing-receipts', () => ({ uploadKaspiReceipt: vi.fn() }));
vi.mock('@/components/billing-reply-form', () => ({ BillingReplyForm: () => null }));
import AdminRequestPage from '@/app/admin/billing/requests/[id]/page';
import UserRequestPage from '@/app/billing/requests/[id]/page';

const id = '9d8c7b6a-5e4f-4a3b-8c2d-1e0f9a8b7c6d';
const thread = { id, reference: 'VS-1A2B3C', user_email: 'u@example.test', plan: 'pro', amount_kzt: 5000, status: 'pending', created_at: '2026-12-01T10:00:00Z', decided_at: null, decided_by: null, needs_info: false };

describe('admin request page', () => {
  const load = (requestId = id, query: { msg?: string } = {}) => AdminRequestPage({ params: Promise.resolve({ id: requestId }), searchParams: Promise.resolve(query) }) as Promise<{ props: Record<string, unknown> }>;
  beforeEach(() => {
    vi.resetAllMocks();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    mocks.notFound.mockImplementation(() => { throw new Error('NOT_FOUND'); });
    mocks.redirect.mockImplementation((path: string) => { throw new Error(`REDIRECT ${path}`); });
    mocks.access.mockResolvedValue({ status: 'ok', user: { id: 'admin' }, operator: 'admin@example.test' });
    mocks.rpc.mockImplementation(async (name: string) => ({
      data: name === 'billing_get_thread' ? [thread] : name === 'billing_list_thread_messages' ? [{ id: 'm1', author: 'user', body: 'hi' }] : 1, error: null,
    }));
  });

  it('is a 404 for a non-admin and sends an admin without aal2 to /admin/mfa, without any database call', async () => {
    mocks.access.mockResolvedValue({ status: 'denied' });
    await expect(load()).rejects.toThrow('NOT_FOUND');
    mocks.access.mockResolvedValue({ status: 'needs_mfa', user: { id: 'admin' } });
    await expect(load()).rejects.toThrow('REDIRECT /admin/mfa');
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it('is a 404 for an id that is not a uuid or an unknown request, and marks nothing read', async () => {
    await expect(load('../x')).rejects.toThrow('NOT_FOUND');
    mocks.rpc.mockImplementation(async () => ({ data: [], error: null }));
    await expect(load()).rejects.toThrow('NOT_FOUND');
    expect(mocks.rpc).not.toHaveBeenCalledWith('billing_mark_thread_read_by_operator', expect.anything());
  });

  it('loads the thread, marks the user messages read and passes the notice', async () => {
    const element = await load(id, { msg: 'sent' });
    expect(element.props.request).toEqual(thread);
    expect(element.props.messages).toEqual([{ id: 'm1', author: 'user', body: 'hi' }]);
    expect(element.props.notice).toBe('sent');
    expect(mocks.rpc).toHaveBeenCalledWith('billing_mark_thread_read_by_operator', { target_request: id });
    expect((await load(id, { msg: '<script>' })).props.notice).toBeNull();
  });

  it('does not mark anything read when the messages failed to load', async () => {
    mocks.rpc.mockImplementation(async (name: string) => name === 'billing_list_thread_messages' ? { data: null, error: { code: 'PGRST500' } } : { data: [thread], error: null });
    const element = await load();
    expect(element.props.failed).toBe(true);
    expect(mocks.rpc).not.toHaveBeenCalledWith('billing_mark_thread_read_by_operator', expect.anything());
  });
});

describe('user request page', () => {
  const load = (requestId = id) => UserRequestPage({ params: Promise.resolve({ id: requestId }) });
  beforeEach(() => {
    vi.resetAllMocks();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    mocks.notFound.mockImplementation(() => { throw new Error('NOT_FOUND'); });
    mocks.redirect.mockImplementation((path: string) => { throw new Error(`REDIRECT ${path}`); });
    mocks.user.mockResolvedValue({ id: 'user-1' });
    mocks.rpc.mockImplementation(async (name: string) => ({
      data: name === 'billing_get_my_request' ? [{ ...thread, receipt_count: 0, unread_count: 1 }] : name === 'billing_list_my_thread' ? [] : 1, error: null,
    }));
  });

  it('shows the localized text for a purged receipt and no attachment line', async () => {
    mocks.rpc.mockImplementation(async (name: string) => ({
      data: name === 'billing_get_my_request' ? [{ ...thread, status: 'approved', receipt_count: 0, unread_count: 0 }]
        : name === 'billing_list_my_thread' ? [{ id: 'm1', author: 'user', body: '', has_attachment: false, attachment_mime: null, attachment_purged: true, created_at: '2026-12-01T10:00:00Z' }] : 1,
      error: null,
    }));
    const html = renderToStaticMarkup(await load());
    expect(html).toContain('billing.receiptPurged');
    expect(html).not.toContain('billing.requests.receiptAttached');
  });

  it('sends a signed-out visitor to login without any database call', async () => {
    mocks.user.mockResolvedValue(null);
    await expect(load()).rejects.toThrow(/^REDIRECT \/login/);
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it("is a 404 for someone else's request and never marks it read", async () => {
    mocks.rpc.mockImplementation(async (name: string) => name === 'billing_list_my_thread' ? { data: null, error: { code: 'P0002' } } : { data: [], error: null });
    await expect(load()).rejects.toThrow('NOT_FOUND');
    expect(mocks.rpc).not.toHaveBeenCalledWith('billing_mark_thread_read_by_user', expect.anything());
  });

  it('marks the operator messages read for the signed-in user only', async () => {
    await load();
    expect(mocks.rpc).toHaveBeenCalledWith('billing_get_my_request', { target_user: 'user-1', target_request: id });
    expect(mocks.rpc).toHaveBeenCalledWith('billing_mark_thread_read_by_user', { target_user: 'user-1', target_request: id });
  });
});
