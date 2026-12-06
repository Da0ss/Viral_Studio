import { NextResponse } from 'next/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { retrieveSubscription, subscriptionToApplyArgs, verifyStripeSignature, type StripeSubscription } from '@/lib/stripe';

export const runtime = 'nodejs';

// Stripe → subscription state. Authenticated only by the webhook signature (no user cookies).
// 2xx tells Stripe the event is handled; 5xx makes Stripe retry it later.
const headers = { 'Cache-Control': 'no-store' };
const reply = (status: number) => NextResponse.json({ received: status < 300 }, { status, headers });
const maxBodyChars = 512_000;

interface StripeEvent {
  type?: string;
  created?: number;
  data?: { object?: Record<string, unknown> };
}

export async function POST(request: Request) {
  const secret = process.env.STRIPE_WEBHOOK_SECRET ?? '';
  if (!secret.startsWith('whsec_')) return reply(503);
  const body = await request.text();
  if (body.length > maxBodyChars) return reply(413);
  if (!verifyStripeSignature(body, request.headers.get('stripe-signature'), secret)) return reply(400);

  let event: StripeEvent;
  try { event = JSON.parse(body) as StripeEvent; } catch { return reply(400); }
  const object = event.data?.object;
  if (!object || typeof event.type !== 'string') return reply(400);

  try {
    let subscription: StripeSubscription | null = null;
    let eventAt = new Date((event.created ?? Date.now() / 1000) * 1000);
    if (event.type === 'checkout.session.completed') {
      if (object.mode !== 'subscription' || typeof object.subscription !== 'string') return reply(200);
      // Read the current state: it is newer than anything Stripe sent before now.
      subscription = await retrieveSubscription(object.subscription);
      eventAt = new Date();
    } else if (event.type === 'customer.subscription.created' || event.type === 'customer.subscription.updated' || event.type === 'customer.subscription.deleted') {
      subscription = object as unknown as StripeSubscription;
    } else {
      return reply(200);
    }
    const args = subscriptionToApplyArgs(subscription, eventAt);
    if (!args) return reply(200); // Not created by this app (no user/plan metadata).
    const admin = createAdminClient({ requestTimeoutMs: 8_000 });
    if (args.status === 'active' || args.status === 'trialing') {
      // Owner rule: a second live subscription is cancelled/refunded by an operator by hand, never silently replaced.
      const { data, error: readError } = await admin.rpc('billing_get_subscription', { target_user: args.target_user });
      if (readError) {
        console.error('[stripe-webhook] subscription read failed', { type: event.type, code: readError.code });
        return reply(500); // Fail closed: Stripe retries, nothing is applied blindly.
      }
      const current = Array.isArray(data) ? data[0] : data;
      // Same "live" notion as private.billing_current_plan: only active/trialing grant a plan. Any provider counts (Kaspi too).
      if (
        current && ['active', 'trialing'].includes(current.status) && new Date(current.current_period_end).getTime() > Date.now()
        && (current.provider_subscription_id ?? null) !== args.subscription_id
      ) {
        console.warn('[stripe-webhook] duplicate subscription ignored, operator must cancel one manually', {
          user_id: args.target_user, existing_provider: current.provider,
          existing_subscription_id: current.provider_subscription_id ?? null, incoming_subscription_id: args.subscription_id,
        });
        return reply(200);
      }
    }
    const { error } = await admin.rpc('billing_apply_stripe_subscription', args);
    if (error) {
      console.error('[stripe-webhook] apply failed', { type: event.type, code: error.code });
      return reply(500);
    }
    return reply(200);
  } catch {
    console.error('[stripe-webhook] handling failed', { type: event.type });
    return reply(500);
  }
}
