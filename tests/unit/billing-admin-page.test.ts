import { beforeEach, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ rpc: vi.fn(), access: vi.fn(), notFound: vi.fn(() => { throw new Error('NOT_FOUND'); }), redirect: vi.fn((path: string) => { throw new Error(`REDIRECT ${path}`); }) }));
vi.mock('server-only', () => ({}));
vi.mock('next/navigation', () => ({ notFound: mocks.notFound, redirect: mocks.redirect }));
vi.mock('@/lib/billing-admin-auth', () => ({ getBillingAdminAccess: mocks.access }));
vi.mock('@/lib/supabase/admin', () => ({ createAdminClient: () => ({ rpc: mocks.rpc }) }));
vi.mock('@/lib/i18n/server', () => ({ getServerTranslator: async () => ({ locale: 'en', t: (key: string) => key }) }));
vi.mock('@/actions/billing', () => ({ approveKaspiRequest: vi.fn(), rejectKaspiRequest: vi.fn(), undoKaspiDecision: vi.fn() }));
import BillingAdminPage from '@/app/admin/billing/page';

beforeEach(() => {
  vi.resetAllMocks();
  mocks.access.mockResolvedValue({ status: 'ok', user: { id: 'admin-1' }, operator: 'admin@example.test' });
});

const load = () => BillingAdminPage({ searchParams: Promise.resolve({}) }) as Promise<{ props: Record<string, unknown> }>;

it('shows 404 to a non-admin and sends an admin without aal2 to /admin/mfa, without loading data', async () => {
  mocks.access.mockResolvedValue({ status: 'denied' });
  await expect(load()).rejects.toThrow('NOT_FOUND');
  mocks.access.mockResolvedValue({ status: 'needs_mfa', user: { id: 'admin-1' } });
  await expect(load()).rejects.toThrow('REDIRECT /admin/mfa');
  expect(mocks.rpc).not.toHaveBeenCalled();
});

it('passes recentFailed to the view when the recent decisions query fails', async () => {
  mocks.rpc.mockImplementation(async (name: string) => name === 'billing_list_recent_decisions'
    ? { data: null, error: { code: 'PGRST500' } }
    : { data: [], error: null });
  const element = await load();
  expect(element.props.recentFailed).toBe(true);
  expect(element.props.decisions).toEqual([]);
});

it('does not flag recentFailed when the recent decisions query succeeds', async () => {
  mocks.rpc.mockResolvedValue({ data: [], error: null });
  const element = await load();
  expect(element.props.recentFailed).toBe(false);
});

it('loads subscription conflicts through the admin RPC and passes them to the view', async () => {
  const rows = [{ id: 'c1', user_id: 'u1', existing_subscription_id: 'sub_a', incoming_subscription_id: 'sub_b' }];
  mocks.rpc.mockImplementation(async (name: string) => ({ data: name === 'billing_list_subscription_conflicts' ? rows : [], error: null }));
  const element = await load();
  expect(mocks.rpc).toHaveBeenCalledWith('billing_list_subscription_conflicts');
  expect(element.props.conflicts).toEqual(rows);
  expect(element.props.conflictsFailed).toBe(false);
});

it('passes conflictsFailed and no rows when the conflicts RPC fails', async () => {
  mocks.rpc.mockImplementation(async (name: string) => name === 'billing_list_subscription_conflicts'
    ? { data: null, error: { code: 'PGRST500' } }
    : { data: [], error: null });
  const element = await load();
  expect(element.props.conflictsFailed).toBe(true);
  expect(element.props.conflicts).toEqual([]);
});
