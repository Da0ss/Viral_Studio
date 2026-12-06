import { createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ admin: vi.fn(), rpc: vi.fn() }));
vi.mock('@/lib/supabase/admin', () => ({ createAdminClient: mocks.admin }));

import { approxGenerations, billingPlans, isPaidPlan } from '@/lib/billing-plans';
import { isBillingAdmin, getKaspiPayUrl } from '@/lib/billing';
import { safeError } from '@/lib/generation-errors';
import { createCheckoutSession, subscriptionToApplyArgs, verifyStripeSignature, type StripeSubscription } from '@/lib/stripe';
import { POST } from '@/app/api/billing/stripe-webhook/route';

const secret = 'whsec_test_secret';
const userId = '3f1c2b4e-5a6d-4e7f-8a9b-0c1d2e3f4a5b';
const sign = (body: string, timestamp = Math.floor(Date.now() / 1000)) =>
  `t=${timestamp},v1=${createHmac('sha256', secret).update(`${timestamp}.${body}`).digest('hex')}`;
const subscription: StripeSubscription = {
  id: 'sub_123', status: 'active', customer: 'cus_123', cancel_at_period_end: false,
  items: { data: [{ current_period_start: 1_764_000_000, current_period_end: 1_766_592_000 }] },
  metadata: { user_id: userId, plan: 'pro' },
};

describe('plan catalogue', () => {
  it('matches the prices and budgets seeded by the billing migration', () => {
    const sql = readFileSync('supabase/migrations/20261205120000_billing_plans_and_subscriptions.sql', 'utf8');
    for (const plan of billingPlans) {
      const row = new RegExp(`\\('${plan.id}', (\\d+), (null|\\d+), (\\d+), (\\d+)\\)`).exec(sql);
      expect(row, plan.id).not.toBeNull();
      expect(Number(row![1])).toBe(plan.budgetUsd * 1_000_000);
      expect(row![2] === 'null' ? null : Number(row![2])).toBe(plan.generationLimit);
      expect(Number(row![3])).toBe(plan.priceUsd * 100);
      expect(Number(row![4])).toBe(plan.priceKzt);
    }
  });
  it('gives 3 free generations and accepts only paid plan ids for checkout', () => {
    expect(billingPlans.find(plan => plan.id === 'free')?.generationLimit).toBe(3);
    expect(isPaidPlan('pro')).toBe(true);
    expect(isPaidPlan('studio')).toBe(true);
    expect(isPaidPlan('free')).toBe(false);
    expect(isPaidPlan('enterprise')).toBe(false);
    expect(approxGenerations(5)).toBe(100);
  });
});

describe('billing helpers', () => {
  afterEach(() => vi.unstubAllEnvs());
  it('recognises operators case-insensitively', () => {
    vi.stubEnv('BILLING_ADMIN_EMAILS', ' Owner@Example.com , second@example.com');
    const confirmed = (email: string) => ({ email, email_confirmed_at: '2026-12-01T00:00:00Z' });
    expect(isBillingAdmin(confirmed('owner@example.com'))).toBe(true);
    expect(isBillingAdmin(confirmed('OWNER@example.com'))).toBe(true);
    expect(isBillingAdmin(confirmed('other@example.com'))).toBe(false);
    expect(isBillingAdmin(null)).toBe(false);
    expect(isBillingAdmin({ email: null, email_confirmed_at: '2026-12-01T00:00:00Z' })).toBe(false);
  });
  it('refuses an operator email that is not confirmed', () => {
    vi.stubEnv('BILLING_ADMIN_EMAILS', 'owner@example.com');
    expect(isBillingAdmin({ email: 'owner@example.com', email_confirmed_at: null })).toBe(false);
    expect(isBillingAdmin({ email: 'owner@example.com', email_confirmed_at: undefined })).toBe(false);
    expect(isBillingAdmin({ email: 'owner@example.com' })).toBe(false);
  });
  it('uses only https Kaspi links', () => {
    vi.stubEnv('KASPI_PAY_URL', 'https://pay.kaspi.kz/pay/abc');
    expect(getKaspiPayUrl()).toBe('https://pay.kaspi.kz/pay/abc');
    vi.stubEnv('KASPI_PAY_URL', 'javascript:alert(1)');
    expect(getKaspiPayUrl()).toBeNull();
  });
  it('maps plan errors before the global daily budget', () => {
    expect(safeError('Plan generation limit reached P0001')).toBe('msg.generation.planLimit');
    expect(safeError('Plan monthly budget used up P0001')).toBe('msg.generation.planBudget');
    expect(safeError('Daily generation budget exhausted P0001')).toBe('msg.generation.budgetExhausted');
  });
});

describe('Stripe signature and mapping', () => {
  it('accepts a valid signature and rejects tampering, old timestamps and other secrets', () => {
    const body = '{"id":"evt_1"}';
    expect(verifyStripeSignature(body, sign(body), secret)).toBe(true);
    expect(verifyStripeSignature(`${body} `, sign(body), secret)).toBe(false);
    expect(verifyStripeSignature(body, sign(body, Math.floor(Date.now() / 1000) - 600), secret)).toBe(false);
    expect(verifyStripeSignature(body, sign(body), 'whsec_other')).toBe(false);
    expect(verifyStripeSignature(body, null, secret)).toBe(false);
    expect(verifyStripeSignature(body, 't=1,v1=zz', secret)).toBe(false);
  });
  it('reads the billing period from the item (new API) or the subscription (old API)', () => {
    const at = new Date('2026-12-05T00:00:00Z');
    expect(subscriptionToApplyArgs(subscription, at)).toEqual({
      target_user: userId, plan: 'pro', status: 'active', customer_id: 'cus_123', subscription_id: 'sub_123',
      period_start: new Date(1_764_000_000_000).toISOString(), period_end: new Date(1_766_592_000_000).toISOString(),
      cancel_at_period_end: false, event_at: at.toISOString(),
    });
    const legacy = { ...subscription, items: undefined, current_period_start: 1_764_000_000, current_period_end: 1_766_592_000, cancel_at: 1_766_592_000 };
    expect(subscriptionToApplyArgs(legacy, at)?.cancel_at_period_end).toBe(true);
  });
  it('ignores subscriptions that this app did not create', () => {
    expect(subscriptionToApplyArgs({ ...subscription, metadata: {} }, new Date())).toBeNull();
    expect(subscriptionToApplyArgs({ ...subscription, metadata: { user_id: userId, plan: 'enterprise' } }, new Date())).toBeNull();
    expect(subscriptionToApplyArgs({ ...subscription, status: 'weird' }, new Date())).toBeNull();
  });
});

describe('Stripe checkout idempotency', () => {
  const fetchMock = vi.fn();
  const open = (at: string, extra: Partial<Parameters<typeof createCheckoutSession>[0]> = {}) => {
    vi.setSystemTime(new Date(at));
    return createCheckoutSession({ plan: 'pro', userId, email: 'a@b.test', origin: 'https://app.test', ...extra });
  };
  const keyOf = (call: number) => (fetchMock.mock.calls[call][1].headers as Record<string, string>)['Idempotency-Key'];
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubEnv('STRIPE_SECRET_KEY', 'sk_test_abc123');
    fetchMock.mockReset();
    fetchMock.mockResolvedValue({ ok: true, json: async () => ({ url: 'https://checkout.stripe.com/c/pay/cs_1' }) });
    vi.stubGlobal('fetch', fetchMock);
  });
  afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

  it('sends an Idempotency-Key header on the Checkout request', async () => {
    await open('2026-12-06T10:05:00Z');
    expect(keyOf(0)).toEqual(expect.stringContaining(userId));
    expect(keyOf(0).length).toBeLessThanOrEqual(255);
  });
  it('uses the same key for the same user, plan and hour, and a new key otherwise', async () => {
    await open('2026-12-06T10:05:00Z');
    await open('2026-12-06T10:59:59Z');
    await open('2026-12-06T11:00:00Z');
    await open('2026-12-06T10:10:00Z', { plan: 'studio' });
    await open('2026-12-06T10:10:00Z', { userId: '4f1c2b4e-5a6d-4e7f-8a9b-0c1d2e3f4a5b' });
    expect(keyOf(0)).toBe(keyOf(1));
    expect(new Set([0, 2, 3, 4].map(keyOf)).size).toBe(4);
    expect(fetchMock.mock.calls[0][1].body).toBe(fetchMock.mock.calls[1][1].body);
  });
  it('does not send the key on GET requests', async () => {
    const { retrieveSubscription } = await import('@/lib/stripe');
    await retrieveSubscription('sub_1');
    expect(fetchMock.mock.calls[0][1].headers).not.toHaveProperty('Idempotency-Key');
  });
});

describe('Stripe webhook route', () => {
  const call = (body: string, signature: string | null = sign(body)) => POST(new Request('https://app.test/api/billing/stripe-webhook', {
    method: 'POST', headers: signature ? { 'stripe-signature': signature } : {}, body,
  }));
  beforeEach(() => {
    vi.resetAllMocks();
    vi.stubEnv('STRIPE_WEBHOOK_SECRET', secret);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    mocks.admin.mockReturnValue({ rpc: mocks.rpc });
    mocks.rpc.mockResolvedValue({ data: true, error: null });
  });
  afterEach(() => vi.unstubAllEnvs());

  it('is off without a webhook secret', async () => {
    vi.stubEnv('STRIPE_WEBHOOK_SECRET', '');
    expect((await call('{}')).status).toBe(503);
  });
  it('rejects a bad signature without touching the database', async () => {
    const response = await call('{"type":"customer.subscription.updated"}', 't=1,v1=00');
    expect(response.status).toBe(400);
    expect(mocks.rpc).not.toHaveBeenCalled();
  });
  it('stores subscription updates with the event time', async () => {
    const body = JSON.stringify({ type: 'customer.subscription.updated', created: 1_765_000_000, data: { object: subscription } });
    expect((await call(body)).status).toBe(200);
    expect(mocks.rpc).toHaveBeenCalledWith('billing_apply_stripe_subscription', expect.objectContaining({
      target_user: userId, plan: 'pro', subscription_id: 'sub_123', event_at: new Date(1_765_000_000_000).toISOString(),
    }));
  });
  it('acknowledges unrelated events and foreign subscriptions without writing', async () => {
    expect((await call(JSON.stringify({ type: 'invoice.paid', data: { object: {} } }))).status).toBe(200);
    expect((await call(JSON.stringify({ type: 'customer.subscription.updated', data: { object: { ...subscription, metadata: {} } } }))).status).toBe(200);
    expect(mocks.rpc).not.toHaveBeenCalled();
  });
  describe('second subscription for the same user', () => {
    const now = Date.now() / 1000;
    const second = { ...subscription, id: 'sub_456' };
    const existing = (over: Record<string, unknown> = {}) => ({
      plan: 'pro', provider: 'stripe', status: 'active', provider_customer_id: 'cus_123',
      provider_subscription_id: 'sub_123', current_period_end: new Date((now + 86_400 * 10) * 1000).toISOString(), cancel_at_period_end: false, ...over,
    });
    const event = (object: StripeSubscription) => JSON.stringify({ type: 'customer.subscription.created', created: 1_765_000_000, data: { object } });
    const rpcFor = (row: unknown) => mocks.rpc.mockImplementation(async (name: string) =>
      name === 'billing_get_subscription' ? { data: row ? [row] : [], error: null } : { data: true, error: null });
    const applied = () => mocks.rpc.mock.calls.filter(c => c[0] === 'billing_apply_stripe_subscription');

    it('logs the conflict and does not apply a different active subscription', async () => {
      rpcFor(existing());
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      expect((await call(event(second))).status).toBe(200);
      expect(applied()).toHaveLength(0);
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('duplicate'), {
        user_id: userId, existing_provider: 'stripe', existing_subscription_id: 'sub_123', incoming_subscription_id: 'sub_456',
      });
    });
    it('still applies events for the existing subscription (renewal, cancellation)', async () => {
      rpcFor(existing());
      expect((await call(event({ ...subscription, cancel_at_period_end: true }))).status).toBe(200);
      expect(applied()).toHaveLength(1);
    });
    it('applies the new subscription once the existing one has ended', async () => {
      rpcFor(existing({ status: 'canceled' }));
      await call(event(second));
      rpcFor(existing({ current_period_end: new Date((now - 3600) * 1000).toISOString() }));
      await call(event(second));
      rpcFor(null);
      await call(event(second));
      expect(applied()).toHaveLength(3);
    });
    it('fails closed (500, nothing applied) when the current subscription cannot be read', async () => {
      mocks.rpc.mockImplementation(async (name: string) =>
        name === 'billing_get_subscription' ? { data: null, error: { code: 'XX000' } } : { data: true, error: null });
      expect((await call(event(second))).status).toBe(500);
      expect(applied()).toHaveLength(0);
    });
    it('applies a new active subscription over a past_due one (past_due grants no plan)', async () => {
      rpcFor(existing({ status: 'past_due' }));
      expect((await call(event(second))).status).toBe(200);
      expect(applied()).toHaveLength(1);
    });
    it('does not overwrite a live Kaspi subscription', async () => {
      rpcFor(existing({ provider: 'kaspi', provider_customer_id: null, provider_subscription_id: 'kaspi-ABC123' }));
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      expect((await call(event(second))).status).toBe(200);
      expect(applied()).toHaveLength(0);
      expect(warn).toHaveBeenCalledWith(expect.any(String), {
        user_id: userId, existing_provider: 'kaspi', existing_subscription_id: 'kaspi-ABC123', incoming_subscription_id: 'sub_456',
      });
    });
    it('applies non-active events of another subscription (nothing to overwrite)', async () => {
      rpcFor(existing());
      await call(event({ ...second, status: 'incomplete_expired' }));
      expect(applied()).toHaveLength(1);
    });
  });
  it('asks Stripe to retry when the database write fails', async () => {
    mocks.rpc.mockResolvedValue({ data: null, error: { code: 'PGRST202', message: 'missing' } });
    const body = JSON.stringify({ type: 'customer.subscription.deleted', created: 1_765_000_000, data: { object: { ...subscription, status: 'canceled' } } });
    expect((await call(body)).status).toBe(500);
  });
});
