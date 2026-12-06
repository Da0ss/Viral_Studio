import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  rpc: vi.fn(),
  getUser: vi.fn(),
  setCancel: vi.fn(),
  applyArgs: vi.fn(),
  revalidatePath: vi.fn(),
}));
vi.mock('server-only', () => ({}));
vi.mock('next/navigation', () => ({ redirect: vi.fn() }));
vi.mock('next/cache', () => ({ revalidatePath: mocks.revalidatePath }));
vi.mock('@/lib/supabase/admin', () => ({ createAdminClient: () => ({ rpc: mocks.rpc }) }));
vi.mock('@/lib/supabase/server', () => ({ createClient: async () => ({ auth: { getUser: mocks.getUser } }) }));
vi.mock('@/lib/stripe', () => ({
  createCheckoutSession: vi.fn(),
  isStripeConfigured: () => true,
  setSubscriptionCancelAtPeriodEnd: mocks.setCancel,
  subscriptionToApplyArgs: mocks.applyArgs,
}));

import { setRenewal } from '@/actions/billing';

const userId = '3f1c2b4e-5a6d-4e7f-8a9b-0c1d2e3f4a5b';
const applyArgs = { target_user: userId, plan: 'pro', subscription_id: 'sub_123' };

describe('setRenewal', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    mocks.getUser.mockResolvedValue({ data: { user: { id: userId, email: 'user@example.test' } }, error: null });
    mocks.setCancel.mockResolvedValue({ id: 'sub_123' });
    mocks.applyArgs.mockReturnValue(applyArgs);
    mocks.rpc.mockImplementation(async (name: string) => (
      name === 'billing_get_subscription'
        ? { data: [{ provider: 'stripe', provider_subscription_id: 'sub_123' }], error: null }
        : { data: true, error: null }
    ));
  });

  it('logs only the error code and still returns ok when the apply RPC fails', async () => {
    mocks.rpc.mockImplementation(async (name: string) => (
      name === 'billing_get_subscription'
        ? { data: [{ provider: 'stripe', provider_subscription_id: 'sub_123' }], error: null }
        : { data: null, error: { code: 'XX000', message: 'secret detail' } }
    ));

    expect(await setRenewal(true)).toEqual({ ok: true });
    expect(console.error).toHaveBeenCalledWith('[billing] renewal apply failed', { code: 'XX000' });
    const logged = JSON.stringify(vi.mocked(console.error).mock.calls);
    expect(logged).not.toContain('secret detail');
  });

  it('returns ok without logging when the apply RPC succeeds', async () => {
    expect(await setRenewal(false)).toEqual({ ok: true });
    expect(mocks.rpc).toHaveBeenCalledWith('billing_apply_stripe_subscription', applyArgs);
    expect(console.error).not.toHaveBeenCalled();
  });
});
