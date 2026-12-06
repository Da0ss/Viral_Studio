import 'server-only';

import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { getPlan, isPaidPlan, type PaidPlanId } from '@/lib/billing-plans';

// Minimal Stripe REST client (no SDK): Checkout Sessions, Subscriptions and webhook signatures.
const apiBase = 'https://api.stripe.com/v1';
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function isStripeConfigured() {
  return /^sk_(test|live)_[A-Za-z0-9]+$/.test(process.env.STRIPE_SECRET_KEY ?? '');
}

async function stripeRequest<T>(method: 'GET' | 'POST', path: string, params?: Record<string, string>, idempotencyKey?: string): Promise<T> {
  const key = process.env.STRIPE_SECRET_KEY;
  if (!key || !isStripeConfigured()) throw new Error('Stripe is not configured');
  const response = await fetch(`${apiBase}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${key}`,
      ...(idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : {}),
      ...(params ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}),
    },
    body: params ? new URLSearchParams(params).toString() : undefined,
    signal: AbortSignal.timeout(10_000),
    cache: 'no-store',
  });
  if (!response.ok) throw new Error(`Stripe ${method} ${path.split('/')[1]} failed with ${response.status}`);
  return response.json() as Promise<T>;
}

/**
 * Stripe replays the first response for the same key and rejects the same key with different parameters,
 * so the key covers user + plan + UTC hour and a hash of the exact body (email or origin changes get a new key).
 */
export function checkoutIdempotencyKey(userId: string, plan: string, params: Record<string, string>, now = new Date()) {
  const hour = now.toISOString().slice(0, 13);
  const digest = createHash('sha256').update(new URLSearchParams(params).toString()).digest('hex').slice(0, 16);
  return `checkout:${userId}:${plan}:${hour}:${digest}`;
}

export async function createCheckoutSession(input: { plan: PaidPlanId; userId: string; email?: string | null; origin: string }) {
  const plan = getPlan(input.plan);
  const params: Record<string, string> = {
    mode: 'subscription',
    'line_items[0][quantity]': '1',
    'line_items[0][price_data][currency]': 'usd',
    'line_items[0][price_data][unit_amount]': String(plan.priceUsd * 100),
    'line_items[0][price_data][recurring][interval]': 'month',
    'line_items[0][price_data][product_data][name]': `Viral Studio ${plan.id === 'pro' ? 'Pro' : 'Studio'}`,
    client_reference_id: input.userId,
    'metadata[user_id]': input.userId,
    'metadata[plan]': plan.id,
    'subscription_data[metadata][user_id]': input.userId,
    'subscription_data[metadata][plan]': plan.id,
    success_url: `${input.origin}/pricing?checkout=success`,
    cancel_url: `${input.origin}/pricing?checkout=cancelled`,
  };
  if (input.email) params.customer_email = input.email;
  const session = await stripeRequest<{ url?: string | null }>('POST', '/checkout/sessions', params, checkoutIdempotencyKey(input.userId, plan.id, params));
  if (!session.url?.startsWith('https://')) throw new Error('Stripe returned no checkout URL');
  return session.url;
}

export function retrieveSubscription(id: string) {
  return stripeRequest<StripeSubscription>('GET', `/subscriptions/${encodeURIComponent(id)}`);
}

export function setSubscriptionCancelAtPeriodEnd(id: string, cancel: boolean) {
  return stripeRequest<StripeSubscription>('POST', `/subscriptions/${encodeURIComponent(id)}`, { cancel_at_period_end: String(cancel) });
}

/** Verifies the Stripe-Signature header (HMAC-SHA256 over "timestamp.body"), 5 minute tolerance. */
export function verifyStripeSignature(body: string, header: string | null, secret: string, now = Date.now()) {
  if (!header || !secret) return false;
  let timestamp = '';
  const signatures: string[] = [];
  for (const part of header.split(',')) {
    const [key, value] = part.split('=', 2);
    if (key === 't') timestamp = value ?? '';
    if (key === 'v1' && value) signatures.push(value);
  }
  if (!/^\d{1,12}$/.test(timestamp) || !signatures.length) return false;
  if (Math.abs(now / 1000 - Number(timestamp)) > 300) return false;
  const expected = createHmac('sha256', secret).update(`${timestamp}.${body}`).digest();
  return signatures.some(signature => {
    if (!/^[0-9a-f]{64}$/.test(signature)) return false;
    return timingSafeEqual(expected, Buffer.from(signature, 'hex'));
  });
}

export interface StripeSubscription {
  id: string;
  status: string;
  customer: string | { id: string };
  cancel_at_period_end?: boolean;
  cancel_at?: number | null;
  current_period_start?: number;
  current_period_end?: number;
  items?: { data?: Array<{ current_period_start?: number; current_period_end?: number }> };
  metadata?: Record<string, string>;
}

const statuses = new Set(['active', 'trialing', 'past_due', 'canceled', 'incomplete', 'incomplete_expired', 'unpaid', 'paused']);

/** Maps a Stripe subscription to billing_apply_stripe_subscription arguments, or null when it is not ours. */
export function subscriptionToApplyArgs(subscription: StripeSubscription, eventAt: Date) {
  const userId = subscription.metadata?.user_id;
  const plan = subscription.metadata?.plan;
  const customer = typeof subscription.customer === 'string' ? subscription.customer : subscription.customer?.id;
  const item = subscription.items?.data?.[0];
  // Since API version 2025-03-31 the billing period lives on the subscription item.
  const start = subscription.current_period_start ?? item?.current_period_start;
  const end = subscription.current_period_end ?? item?.current_period_end;
  if (!userId || !uuidPattern.test(userId) || !isPaidPlan(plan) || !statuses.has(subscription.status)) return null;
  if (!customer || !/^cus_[A-Za-z0-9]{1,100}$/.test(customer) || !/^sub_[A-Za-z0-9]{1,100}$/.test(subscription.id)) return null;
  if (!start || !end || end <= start) return null;
  return {
    target_user: userId,
    plan,
    status: subscription.status,
    customer_id: customer,
    subscription_id: subscription.id,
    period_start: new Date(start * 1000).toISOString(),
    period_end: new Date(end * 1000).toISOString(),
    cancel_at_period_end: Boolean(subscription.cancel_at_period_end || subscription.cancel_at),
    event_at: eventAt.toISOString(),
  };
}
