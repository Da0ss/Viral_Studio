import { createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ admin: vi.fn(), rpc: vi.fn() }));
vi.mock('@/lib/supabase/admin', () => ({ createAdminClient: mocks.admin }));

import { approxGenerations, billingPlans, isPaidPlan } from '@/lib/billing-plans';
import { isBillingAdmin, getKaspiPayUrl } from '@/lib/billing';
import { safeError } from '@/lib/generation-errors';
import { subscriptionToApplyArgs, verifyStripeSignature, type StripeSubscription } from '@/lib/stripe';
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
  it('asks Stripe to retry when the database write fails', async () => {
    mocks.rpc.mockResolvedValue({ data: null, error: { code: 'PGRST202', message: 'missing' } });
    const body = JSON.stringify({ type: 'customer.subscription.deleted', created: 1_765_000_000, data: { object: { ...subscription, status: 'canceled' } } });
    expect((await call(body)).status).toBe(500);
  });
});
