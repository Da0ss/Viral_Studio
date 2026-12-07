import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ getUser: vi.fn(), getClaims: vi.fn(), createClient: vi.fn() }));
vi.mock('server-only', () => ({}));
vi.mock('@/lib/supabase/server', () => ({ createClient: mocks.createClient }));
import { getBillingAdminAccess } from '@/lib/billing-admin-auth';

const adminId = '1b9d6bcd-bbfd-4b2d-9b5d-ab8dfbbd4bed';
const adminUser = { id: adminId, email: 'admin@example.test', email_confirmed_at: '2026-12-01T00:00:00Z' };
const claims = (aal: string, sub = adminId) => ({ data: { claims: { sub, aal } }, error: null });

beforeEach(() => {
  vi.resetAllMocks();
  process.env.BILLING_ADMIN_USER_IDS = adminId;
  process.env.BILLING_ADMIN_EMAILS = 'admin@example.test';
  mocks.createClient.mockResolvedValue({ auth: { getUser: mocks.getUser, getClaims: mocks.getClaims } });
  mocks.getUser.mockResolvedValue({ data: { user: adminUser }, error: null });
  mocks.getClaims.mockResolvedValue(claims('aal2'));
});

describe('getBillingAdminAccess', () => {
  it('is ok with the operator email for an admin at aal2', async () => {
    expect(await getBillingAdminAccess()).toEqual({ status: 'ok', user: adminUser, operator: 'admin@example.test' });
  });

  it('needs MFA for an admin at aal1', async () => {
    mocks.getClaims.mockResolvedValue(claims('aal1'));
    expect(await getBillingAdminAccess()).toEqual({ status: 'needs_mfa', user: adminUser });
  });

  it('is never ok when claims cannot be verified or belong to another user', async () => {
    mocks.getClaims.mockResolvedValue({ data: null, error: { message: 'invalid JWT' } });
    expect((await getBillingAdminAccess()).status).toBe('needs_mfa');
    mocks.getClaims.mockResolvedValue({ data: { claims: null }, error: null });
    expect((await getBillingAdminAccess()).status).toBe('needs_mfa');
    mocks.getClaims.mockResolvedValue(claims('aal2', 'another-user'));
    expect((await getBillingAdminAccess()).status).toBe('needs_mfa');
    mocks.getClaims.mockRejectedValue(new Error('network'));
    expect((await getBillingAdminAccess()).status).toBe('denied');
  });

  it('denies signed-out users, non-admins and unconfirmed emails, without reading claims', async () => {
    mocks.getUser.mockResolvedValue({ data: { user: null }, error: null });
    expect(await getBillingAdminAccess()).toEqual({ status: 'denied' });
    mocks.getUser.mockResolvedValue({ data: { user: null }, error: { message: 'expired' } });
    expect(await getBillingAdminAccess()).toEqual({ status: 'denied' });
    mocks.getUser.mockResolvedValue({ data: { user: { id: 'u2', email: 'someone@example.test', email_confirmed_at: '2026-12-01T00:00:00Z' } }, error: null });
    expect(await getBillingAdminAccess()).toEqual({ status: 'denied' });
    mocks.getUser.mockResolvedValue({ data: { user: { ...adminUser, email_confirmed_at: null } }, error: null });
    expect(await getBillingAdminAccess()).toEqual({ status: 'denied' });
    expect(mocks.getClaims).not.toHaveBeenCalled();
  });

  it('denies when the client cannot be created', async () => {
    mocks.createClient.mockRejectedValue(new Error('no config'));
    expect(await getBillingAdminAccess()).toEqual({ status: 'denied' });
  });
});
