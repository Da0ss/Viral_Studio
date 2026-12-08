import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ rpc: vi.fn(), getUser: vi.fn(), revalidatePath: vi.fn() }));
vi.mock('server-only', () => ({}));
vi.mock('next/navigation', () => ({ redirect: vi.fn() }));
vi.mock('next/cache', () => ({ revalidatePath: mocks.revalidatePath }));
vi.mock('@/lib/billing', () => ({ getBillingStatus: vi.fn(), getKaspiPayUrl: () => 'https://pay.kaspi.kz/pay/abc' }));
vi.mock('@/lib/billing-admin-auth', () => ({ getBillingAdminAccess: vi.fn() }));
vi.mock('@/lib/billing-email-adapter', () => ({ sendRequestEmailNow: vi.fn() }));
vi.mock('@/lib/stripe', () => ({ createCheckoutSession: vi.fn(), isStripeConfigured: () => true, setSubscriptionCancelAtPeriodEnd: vi.fn(), subscriptionToApplyArgs: vi.fn() }));
vi.mock('@/lib/supabase/admin', () => ({ createAdminClient: () => ({ rpc: vi.fn() }) }));
vi.mock('@/lib/supabase/server', () => ({ createClient: async () => ({ rpc: mocks.rpc, auth: { getUser: mocks.getUser } }) }));

import { requestKaspiPayment } from '@/actions/billing';
import { dictionaries } from '@/lib/i18n/messages';

describe('requestKaspiPayment errors', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    mocks.getUser.mockResolvedValue({ data: { user: { id: 'u1' } }, error: null });
  });

  it('refuses a plan switch once the request has a receipt or messages', async () => {
    mocks.rpc.mockResolvedValue({ data: null, error: { code: 'P0001', message: 'Pending payment request already has a receipt or messages' } });
    expect(await requestKaspiPayment('studio')).toEqual({ error: 'msg.billing.kaspiPlanLocked' });
    for (const locale of ['ru', 'en', 'kk'] as const) expect(dictionaries[locale]['msg.billing.kaspiPlanLocked' as never]).toBeTruthy();
  });

  it('keeps the generic error for other failures, including reference allocation', async () => {
    mocks.rpc.mockResolvedValue({ data: null, error: { code: 'P0001', message: 'Could not allocate payment reference' } });
    expect(await requestKaspiPayment('studio')).toEqual({ error: 'msg.billing.kaspiFailed' });
  });

  it('returns the request on success', async () => {
    mocks.rpc.mockResolvedValue({ data: [{ reference: 'VS-ABC123', id: 'r1', amount_kzt: 5000 }], error: null });
    expect(await requestKaspiPayment('pro')).toMatchObject({ reference: 'VS-ABC123', amountKzt: 5000 });
  });
});
