import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  rpc: vi.fn(),
  getUser: vi.fn(),
  getClaims: vi.fn(),
  redirect: vi.fn((path: string) => { throw new Error(`REDIRECT ${path}`); }),
  revalidatePath: vi.fn(),
  sendNow: vi.fn(async () => undefined),
}));
vi.mock('server-only', () => ({}));
vi.mock('next/navigation', () => ({ redirect: mocks.redirect }));
vi.mock('next/cache', () => ({ revalidatePath: mocks.revalidatePath }));
vi.mock('@/lib/billing-email-adapter', () => ({ sendRequestEmailNow: mocks.sendNow }));
vi.mock('@/lib/supabase/admin', () => ({ createAdminClient: () => ({ rpc: mocks.rpc }) }));
vi.mock('@/lib/supabase/server', () => ({ createClient: async () => ({ auth: { getUser: mocks.getUser, getClaims: mocks.getClaims } }) }));

import { approveKaspiRequest, rejectKaspiRequest, undoKaspiDecision } from '@/actions/billing';
import { billingNoticePath, parseBillingNotice } from '@/lib/billing-notice';

const adminId = '1b9d6bcd-bbfd-4b2d-9b5d-ab8dfbbd4bed';
const requestId = '3f1c2b4e-5a6d-4e7f-8a9b-0c1d2e3f4a5b';
const form = (reference = 'VS-1A2B3C', id = requestId) => {
  const data = new FormData();
  data.set('requestId', id);
  data.set('reference', reference);
  return data;
};
const redirectedTo = async (run: Promise<void>) => {
  try { await run; } catch (error) { return String((error as Error).message).replace('REDIRECT ', ''); }
  throw new Error('no redirect');
};

describe('billing notice', () => {
  it('round-trips a notice and ignores anything malformed', () => {
    const path = billingNoticePath('approved', 'VS-1A2B3C');
    expect(path).toBe('/admin/billing?notice=approved&ref=VS-1A2B3C');
    expect(parseBillingNotice({ notice: 'approved', ref: 'VS-1A2B3C' })).toEqual({ kind: 'approved', reference: 'VS-1A2B3C' });
    expect(parseBillingNotice({ notice: 'approved', ref: '<script>' })).toBeNull();
    expect(parseBillingNotice({ notice: 'hacked', ref: 'VS-1A2B3C' })).toBeNull();
    expect(parseBillingNotice({ notice: ['approved'], ref: 'VS-1A2B3C' })).toBeNull();
  });
});

describe('operator decisions', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    process.env.BILLING_ADMIN_USER_IDS = adminId;
    process.env.BILLING_ADMIN_EMAILS = 'admin@example.test';
    mocks.getUser.mockResolvedValue({ data: { user: { id: adminId, email: 'admin@example.test', email_confirmed_at: '2026-12-01T00:00:00Z' } }, error: null });
    mocks.getClaims.mockResolvedValue({ data: { claims: { sub: adminId, aal: 'aal2' } }, error: null });
    mocks.rpc.mockResolvedValue({ data: [], error: null });
  });

  it('confirms and returns with an "approved" notice', async () => {
    expect(await redirectedTo(approveKaspiRequest(form()))).toBe('/admin/billing?notice=approved&ref=VS-1A2B3C');
    expect(mocks.rpc).toHaveBeenCalledWith('billing_approve_manual_request', { target_request: requestId, operator: 'admin@example.test' });
    expect(mocks.revalidatePath).toHaveBeenCalledWith('/admin/billing');
  });

  it('approves only the plan and amount the operator saw', async () => {
    const shown = form(); shown.set('plan', 'pro'); shown.set('amountKzt', '5000');
    mocks.rpc.mockImplementation(async (name: string) => name === 'billing_get_thread'
      ? { data: [{ id: requestId, plan: 'studio', amount_kzt: 10000, status: 'pending' }], error: null }
      : { data: [], error: null });
    expect(await redirectedTo(approveKaspiRequest(shown))).toBe('/admin/billing?notice=planChanged&ref=VS-1A2B3C');
    expect(mocks.rpc).not.toHaveBeenCalledWith('billing_approve_manual_request', expect.anything());
    expect(mocks.sendNow).not.toHaveBeenCalled();
  });

  it('approves when the request still has the plan and amount shown', async () => {
    const shown = form(); shown.set('plan', 'studio'); shown.set('amountKzt', '10000');
    mocks.rpc.mockImplementation(async (name: string) => name === 'billing_get_thread'
      ? { data: [{ id: requestId, plan: 'studio', amount_kzt: 10000, status: 'pending' }], error: null }
      : { data: [], error: null });
    expect(await redirectedTo(approveKaspiRequest(shown))).toBe('/admin/billing?notice=approved&ref=VS-1A2B3C');
    expect(mocks.rpc).toHaveBeenCalledWith('billing_approve_manual_request', { target_request: requestId, operator: 'admin@example.test' });
  });

  it('refuses an operator whose email is not confirmed', async () => {
    mocks.getUser.mockResolvedValue({ data: { user: { id: adminId, email: 'admin@example.test', email_confirmed_at: null } }, error: null });
    expect(await redirectedTo(approveKaspiRequest(form()))).toBe('/admin/billing');
    expect(await redirectedTo(rejectKaspiRequest(form()))).toBe('/admin/billing');
    expect(await redirectedTo(undoKaspiDecision(form()))).toBe('/admin/billing');
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it('makes no RPC call without a TOTP-verified (aal2) session', async () => {
    for (const result of [
      { data: { claims: { sub: adminId, aal: 'aal1' } }, error: null },
      { data: null, error: { message: 'bad jwt' } },
      { data: { claims: { sub: 'someone-else', aal: 'aal2' } }, error: null },
    ]) {
      mocks.getClaims.mockResolvedValue(result);
      expect(await redirectedTo(approveKaspiRequest(form()))).toBe('/admin/billing');
      expect(await redirectedTo(rejectKaspiRequest(form()))).toBe('/admin/billing');
      expect(await redirectedTo(undoKaspiDecision(form()))).toBe('/admin/billing');
    }
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it('rejects and undoes with their own notices', async () => {
    expect(await redirectedTo(rejectKaspiRequest(form()))).toBe('/admin/billing?notice=rejected&ref=VS-1A2B3C');
    expect(await redirectedTo(undoKaspiDecision(form()))).toBe('/admin/billing?notice=undone&ref=VS-1A2B3C');
    expect(mocks.rpc).toHaveBeenLastCalledWith('billing_undo_manual_decision', { target_request: requestId, operator: 'admin@example.test' });
  });

  it('reports a refused undo, an active card and other failures', async () => {
    mocks.rpc.mockResolvedValueOnce({ data: null, error: { code: 'P0001', message: 'Subscription changed after this approval' } });
    expect(await redirectedTo(undoKaspiDecision(form()))).toBe('/admin/billing?notice=undoBlocked&ref=VS-1A2B3C');
    mocks.rpc.mockResolvedValueOnce({ data: null, error: { code: 'P0001', message: 'User has an active card subscription' } });
    expect(await redirectedTo(approveKaspiRequest(form()))).toBe('/admin/billing?notice=cardActive&ref=VS-1A2B3C');
    mocks.rpc.mockResolvedValueOnce({ data: null, error: { code: '57014', message: 'timeout' } });
    expect(await redirectedTo(rejectKaspiRequest(form()))).toBe('/admin/billing?notice=failed&ref=VS-1A2B3C');
  });

  it('reports the database rate limit for every kind of decision', async () => {
    for (const run of [approveKaspiRequest, rejectKaspiRequest, undoKaspiDecision]) {
      mocks.rpc.mockResolvedValueOnce({ data: null, error: { code: 'P0429', message: 'Operator rate limit exceeded' } });
      expect(await redirectedTo(run(form()))).toBe('/admin/billing?notice=rateLimited&ref=VS-1A2B3C');
    }
    expect(parseBillingNotice({ notice: 'rateLimited', ref: 'VS-1A2B3C' })).toEqual({ kind: 'rateLimited', reference: 'VS-1A2B3C' });
  });

  it('does nothing for a non-admin or a malformed form', async () => {
    mocks.getUser.mockResolvedValue({ data: { user: { id: 'u2', email: 'someone@example.test' } }, error: null });
    expect(await redirectedTo(approveKaspiRequest(form()))).toBe('/admin/billing');
    // Allowlisted email but a different user id: no access.
    mocks.getUser.mockResolvedValue({ data: { user: { id: '2b9d6bcd-bbfd-4b2d-9b5d-ab8dfbbd4bed', email: 'admin@example.test', email_confirmed_at: '2026-12-01T00:00:00Z' } }, error: null });
    expect(await redirectedTo(approveKaspiRequest(form()))).toBe('/admin/billing');
    expect(mocks.rpc).not.toHaveBeenCalled();
    mocks.getUser.mockResolvedValue({ data: { user: { id: adminId, email: 'admin@example.test', email_confirmed_at: '2026-12-01T00:00:00Z' } }, error: null });
    expect(await redirectedTo(undoKaspiDecision(form('VS-bad')))).toBe('/admin/billing');
    expect(await redirectedTo(undoKaspiDecision(form('VS-1A2B3C', 'not-a-uuid')))).toBe('/admin/billing');
    expect(mocks.rpc).not.toHaveBeenCalled();
  });
});

describe('rejection reason', () => {
  const reasonForm = (reason: string) => { const data = form(); data.set('reason', reason); return data; };
  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    process.env.BILLING_ADMIN_USER_IDS = adminId;
    process.env.BILLING_ADMIN_EMAILS = 'admin@example.test';
    mocks.getUser.mockResolvedValue({ data: { user: { id: adminId, email: 'admin@example.test', email_confirmed_at: '2026-12-01T00:00:00Z' } }, error: null });
    mocks.getClaims.mockResolvedValue({ data: { claims: { sub: adminId, aal: 'aal2' } }, error: null });
    mocks.rpc.mockResolvedValue({ data: true, error: null });
  });

  it('passes a trimmed reason to the reject RPC in one call', async () => {
    expect(await redirectedTo(rejectKaspiRequest(reasonForm('  Wrong amount  ')))).toBe('/admin/billing?notice=rejected&ref=VS-1A2B3C');
    expect(mocks.rpc).toHaveBeenCalledTimes(1);
    expect(mocks.rpc).toHaveBeenCalledWith('billing_reject_manual_request', { target_request: requestId, operator: 'admin@example.test', reason: 'Wrong amount' });
  });

  it('passes null without a reason', async () => {
    await redirectedTo(rejectKaspiRequest(reasonForm('  ')));
    expect(mocks.rpc).toHaveBeenCalledWith('billing_reject_manual_request', { target_request: requestId, operator: 'admin@example.test', reason: null });
  });

  it('refuses a reason over 500 characters before any database call', async () => {
    expect(await redirectedTo(rejectKaspiRequest(reasonForm('x'.repeat(501))))).toBe('/admin/billing?notice=reasonTooLong&ref=VS-1A2B3C');
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it('ignores a reason on approve', async () => {
    await redirectedTo(approveKaspiRequest(reasonForm('hello')));
    expect(mocks.rpc).toHaveBeenCalledWith('billing_approve_manual_request', { target_request: requestId, operator: 'admin@example.test' });
  });
});

describe('decision emails', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    process.env.BILLING_ADMIN_USER_IDS = adminId;
    process.env.BILLING_ADMIN_EMAILS = 'admin@example.test';
    mocks.getUser.mockResolvedValue({ data: { user: { id: adminId, email: 'admin@example.test', email_confirmed_at: '2026-12-01T00:00:00Z' } }, error: null });
    mocks.getClaims.mockResolvedValue({ data: { claims: { sub: adminId, aal: 'aal2' } }, error: null });
    mocks.rpc.mockResolvedValue({ data: [], error: null });
    mocks.sendNow.mockResolvedValue(undefined);
  });

  it('tries to send the email right after an approval and a rejection', async () => {
    await redirectedTo(approveKaspiRequest(form()));
    mocks.rpc.mockResolvedValue({ data: true, error: null });
    await redirectedTo(rejectKaspiRequest(form()));
    expect(mocks.sendNow).toHaveBeenCalledTimes(2);
    expect(mocks.sendNow).toHaveBeenCalledWith(requestId);
  });

  it('does not send for an undo, a failed decision or a reject that changed nothing', async () => {
    await redirectedTo(undoKaspiDecision(form()));
    mocks.rpc.mockResolvedValue({ data: null, error: { code: '57014', message: 'timeout' } });
    await redirectedTo(approveKaspiRequest(form()));
    mocks.rpc.mockResolvedValue({ data: false, error: null });
    await redirectedTo(rejectKaspiRequest(form()));
    expect(mocks.sendNow).not.toHaveBeenCalled();
  });

  it('keeps the same notice when email sending throws', async () => {
    mocks.sendNow.mockRejectedValue(new Error('resend down'));
    expect(await redirectedTo(approveKaspiRequest(form()))).toBe('/admin/billing?notice=approved&ref=VS-1A2B3C');
    expect(await redirectedTo(rejectKaspiRequest(form()))).toBe('/admin/billing?notice=rejected&ref=VS-1A2B3C');
  });
});
