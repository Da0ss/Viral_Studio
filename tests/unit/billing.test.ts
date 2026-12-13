import { createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ admin: vi.fn(), rpc: vi.fn() }));
vi.mock('@/lib/supabase/admin', () => ({ createAdminClient: mocks.admin }));

import { billingPlans, isModelOnPlan, isPaidPlan, modelLimitOnPlan } from '@/lib/billing-plans';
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
    // A later migration raised the paid-plan budgets; the UI must show the effective values.
    const raised = readFileSync('supabase/migrations/20261206140000_raise_paid_plan_budgets.sql', 'utf8');
    // Another later migration set video counts on the paid plans.
    const limits = readFileSync('supabase/migrations/20261213050000_paid_plan_video_limits.sql', 'utf8')
      // and the Free video count and budget were set again when LTX and MiniMax were retired.
      + readFileSync('supabase/migrations/20261213180000_retire_ltx_minimax_free_model_limits.sql', 'utf8');
    const retired = readFileSync('supabase/migrations/20261213180000_retire_ltx_minimax_free_model_limits.sql', 'utf8');
    for (const plan of billingPlans) {
      const row = new RegExp(`\\('${plan.id}', (\\d+), (null|\\d+), (\\d+), (\\d+)\\)`).exec(sql);
      expect(row, plan.id).not.toBeNull();
      const latest = new RegExp(`monthly_budget_micro_usd = (\\d+),[^;]*where plan = '${plan.id}'`).exec(retired);
      const override = latest ?? new RegExp(`set monthly_budget_micro_usd = (\\d+),[^;]*where plan = '${plan.id}'`).exec(raised);
      expect(Number(override?.[1] ?? row![1])).toBe(plan.budgetUsd * 1_000_000);
      const limit = new RegExp(`set monthly_generation_limit = (\\d+),[^;]*where plan = '${plan.id}'`).exec(limits);
      expect(limit ? Number(limit[1]) : row![2] === 'null' ? null : Number(row![2])).toBe(plan.generationLimit);
      expect(Number(row![3])).toBe(plan.priceUsd * 100);
      expect(Number(row![4])).toBe(plan.priceKzt);
    }
  });
  it('limits Free to 1 Seedance and 2 Kling videos, which fit the Free budget exactly', () => {
    const sql = readFileSync('supabase/migrations/20261213180000_retire_ltx_minimax_free_model_limits.sql', 'utf8');
    expect(sql).toMatch(/max_model_cost_micro_usd = null,[^;]*where plan = 'free'/);
    const rows = [...sql.matchAll(/\('free', '(\w+)', (\d+)\)/g)].map(match => [match[1], Number(match[2])]);
    const free = billingPlans.find(plan => plan.id === 'free')!;
    expect(Object.fromEntries(rows)).toEqual(free.modelLimits);
    expect(free.maxModelCostUsd).toBeNull();
    // 1 x $1.60 + 2 x $0.70 = $3.00, and the model counts add up to the plan's video count.
    const limits = free.modelLimits!;
    expect(1.6 * limits.seedance + 0.7 * limits.kling).toBeCloseTo(free.budgetUsd);
    expect(limits.seedance + limits.kling).toBe(free.generationLimit);
    expect(modelLimitOnPlan('free', 'seedance')).toBe(1);
    expect(modelLimitOnPlan('free', 'kling')).toBe(2);
    expect(modelLimitOnPlan('pro', 'kling')).toBeNull();
    expect(isModelOnPlan('free', 1.6)).toBe(true);
    expect(isModelOnPlan('pro', 1.6)).toBe(true);
    expect(isModelOnPlan('studio', 1.6)).toBe(true);
  });
  it('limits Seedance on Pro and Studio so that every promised video fits the unchanged budget', () => {
    const sql = readFileSync('supabase/migrations/20261213190000_paid_plan_premium_limits.sql', 'utf8');
    for (const id of ['pro', 'studio'] as const) {
      const plan = billingPlans.find(item => item.id === id)!;
      const row = new RegExp(`\\('${id}', 'seedance', (\\d+)\\)`).exec(sql);
      expect(Number(row?.[1])).toBe(plan.modelLimits.seedance);
      expect(modelLimitOnPlan(id, 'seedance')).toBe(plan.modelLimits.seedance);
      // The dearest month: every Seedance video allowed, the rest on Kling.
      const seedance = plan.modelLimits.seedance;
      expect(1.6 * seedance + 0.7 * (plan.generationLimit - seedance)).toBeLessThanOrEqual(plan.budgetUsd);
    }
    expect(billingPlans.find(item => item.id === 'pro')!.budgetUsd).toBe(7);
    expect(billingPlans.find(item => item.id === 'studio')!.budgetUsd).toBe(14);
  });
  it('gives 3 free generations and accepts only paid plan ids for checkout', () => {
    expect(billingPlans.find(plan => plan.id === 'free')?.generationLimit).toBe(3);
    expect(isPaidPlan('pro')).toBe(true);
    expect(isPaidPlan('studio')).toBe(true);
    expect(isPaidPlan('free')).toBe(false);
    expect(isPaidPlan('enterprise')).toBe(false);
  });
});

describe('billing helpers', () => {
  afterEach(() => vi.unstubAllEnvs());
  const adminId = '1b9d6bcd-bbfd-4b2d-9b5d-ab8dfbbd4bed';
  const confirmed = (email: string, id = adminId) => ({ id, email, email_confirmed_at: '2026-12-01T00:00:00Z' });
  const stubAdmins = () => {
    vi.stubEnv('BILLING_ADMIN_USER_IDS', ` ${adminId.toUpperCase()} , not-a-uuid, `);
    vi.stubEnv('BILLING_ADMIN_EMAILS', ' Owner@Example.com , second@example.com');
  };
  it('requires both a matching user id and a matching email', () => {
    stubAdmins();
    expect(isBillingAdmin(confirmed('owner@example.com'))).toBe(true);
    expect(isBillingAdmin(confirmed('OWNER@example.com'))).toBe(true);
    expect(isBillingAdmin(confirmed('other@example.com'))).toBe(false);
    expect(isBillingAdmin(confirmed('owner@example.com', '2b9d6bcd-bbfd-4b2d-9b5d-ab8dfbbd4bed'))).toBe(false);
    expect(isBillingAdmin(null)).toBe(false);
    expect(isBillingAdmin({ id: adminId, email: null, email_confirmed_at: '2026-12-01T00:00:00Z' })).toBe(false);
  });
  it('matches the user id case-insensitively', () => {
    stubAdmins();
    expect(isBillingAdmin(confirmed('owner@example.com', adminId.toUpperCase()))).toBe(true);
  });
  it('fails closed when an allowlist is empty or has no valid UUIDs', () => {
    vi.stubEnv('BILLING_ADMIN_EMAILS', 'owner@example.com');
    expect(isBillingAdmin(confirmed('owner@example.com'))).toBe(false);
    vi.stubEnv('BILLING_ADMIN_USER_IDS', 'not-a-uuid');
    expect(isBillingAdmin({ id: 'not-a-uuid', email: 'owner@example.com', email_confirmed_at: '2026-12-01T00:00:00Z' })).toBe(false);
    vi.stubEnv('BILLING_ADMIN_USER_IDS', adminId);
    vi.stubEnv('BILLING_ADMIN_EMAILS', '');
    expect(isBillingAdmin(confirmed('owner@example.com'))).toBe(false);
  });
  it('refuses an operator email that is not confirmed', () => {
    stubAdmins();
    expect(isBillingAdmin({ id: adminId, email: 'owner@example.com', email_confirmed_at: null })).toBe(false);
    expect(isBillingAdmin({ id: adminId, email: 'owner@example.com', email_confirmed_at: undefined })).toBe(false);
    expect(isBillingAdmin({ id: adminId, email: 'owner@example.com' })).toBe(false);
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
    const second = { ...subscription, id: 'sub_456' };
    const event = (object: StripeSubscription) => JSON.stringify({ type: 'customer.subscription.created', created: 1_765_000_000, data: { object } });
    const outcome = (row: Record<string, unknown>) => mocks.rpc.mockResolvedValue({ data: [row], error: null });

    it('logs the conflict signalled by the database and acknowledges the event', async () => {
      outcome({ result: 'conflict', existing_provider: 'stripe', existing_subscription_id: 'sub_123' });
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      expect((await call(event(second))).status).toBe(200);
      expect(mocks.rpc).toHaveBeenCalledTimes(1);
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('duplicate'), {
        user_id: userId, existing_provider: 'stripe', existing_subscription_id: 'sub_123', incoming_subscription_id: 'sub_456',
      });
    });
    it('reports a live Kaspi subscription as the existing one', async () => {
      outcome({ result: 'conflict', existing_provider: 'kaspi', existing_subscription_id: 'kaspi-ABC123' });
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      expect((await call(event(second))).status).toBe(200);
      expect(warn).toHaveBeenCalledWith(expect.any(String), {
        user_id: userId, existing_provider: 'kaspi', existing_subscription_id: 'kaspi-ABC123', incoming_subscription_id: 'sub_456',
      });
    });
    it('does not warn when the event is applied or ignored as stale', async () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      outcome({ result: 'applied', existing_provider: null, existing_subscription_id: null });
      expect((await call(event(second))).status).toBe(200);
      outcome({ result: 'ignored', existing_provider: null, existing_subscription_id: null });
      expect((await call(event(subscription))).status).toBe(200);
      expect(warn).not.toHaveBeenCalled();
    });
    it('does no separate read before applying (the guard lives in the database)', async () => {
      outcome({ result: 'applied' });
      await call(event(second));
      expect(mocks.rpc.mock.calls.map(c => c[0])).toEqual(['billing_apply_stripe_subscription']);
    });
  });
  it('asks Stripe to retry when the database write fails', async () => {
    mocks.rpc.mockResolvedValue({ data: null, error: { code: 'PGRST202', message: 'missing' } });
    const body = JSON.stringify({ type: 'customer.subscription.deleted', created: 1_765_000_000, data: { object: { ...subscription, status: 'canceled' } } });
    expect((await call(body)).status).toBe(500);
  });
});
