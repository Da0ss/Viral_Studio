'use server';

import { revalidatePath } from 'next/cache';
import { createClient } from '@/lib/supabase/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { getAppUrl } from '@/lib/supabase/config';
import { getSiteUrl } from '@/lib/site';
import { getBillingStatus, getKaspiPayUrl, isBillingAdmin } from '@/lib/billing';
import { isPaidPlan } from '@/lib/billing-plans';
import { createCheckoutSession, isStripeConfigured, setSubscriptionCancelAtPeriodEnd, subscriptionToApplyArgs } from '@/lib/stripe';

export type BillingActionState = { error?: string; url?: string; reference?: string; amountKzt?: number; ok?: boolean };

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function appOrigin() {
  try { return getAppUrl(); } catch { return getSiteUrl(); }
}

async function currentUser() {
  const supabase = await createClient({ requestTimeoutMs: 8_000 });
  const { data: { user }, error } = await supabase.auth.getUser();
  return { supabase, user: error ? null : user };
}

/** Card payment: returns a Stripe Checkout URL for the chosen plan. */
export async function startCardCheckout(plan: string): Promise<BillingActionState> {
  if (!isPaidPlan(plan)) return { error: 'msg.billing.badPlan' };
  if (!isStripeConfigured()) return { error: 'msg.billing.cardUnavailable' };
  try {
    const { user } = await currentUser();
    if (!user) return { error: 'msg.auth.sessionExpired' };
    const status = await getBillingStatus();
    if (!status) return { error: 'msg.billing.unavailable' };
    if (status.plan !== 'free') return { error: 'msg.billing.alreadySubscribed' };
    const url = await createCheckoutSession({ plan, userId: user.id, email: user.email, origin: appOrigin() });
    return { url };
  } catch {
    console.error('[billing] checkout failed');
    return { error: 'msg.billing.checkoutFailed' };
  }
}

/** Kaspi payment: creates (or reuses) a pending request with a reference code for the transfer comment. */
export async function requestKaspiPayment(plan: string): Promise<BillingActionState> {
  if (!isPaidPlan(plan)) return { error: 'msg.billing.badPlan' };
  if (!getKaspiPayUrl()) return { error: 'msg.billing.kaspiUnavailable' };
  try {
    const { supabase, user } = await currentUser();
    if (!user) return { error: 'msg.auth.sessionExpired' };
    const { data, error } = await supabase.rpc('create_manual_payment_request', { requested_plan: plan });
    const row = Array.isArray(data) ? data[0] : data;
    if (error || !row?.reference) return { error: 'msg.billing.kaspiFailed' };
    revalidatePath('/pricing');
    return { reference: String(row.reference), amountKzt: Number(row.amount_kzt), url: getKaspiPayUrl() ?? undefined };
  } catch {
    return { error: 'msg.billing.kaspiFailed' };
  }
}

/** Card subscription: stop or resume renewal at the end of the paid period. */
export async function setRenewal(cancel: boolean): Promise<BillingActionState> {
  try {
    const { user } = await currentUser();
    if (!user) return { error: 'msg.auth.sessionExpired' };
    const admin = createAdminClient({ requestTimeoutMs: 8_000 });
    const { data, error } = await admin.rpc('billing_get_subscription', { target_user: user.id });
    const row = Array.isArray(data) ? data[0] : data;
    if (error || !row || row.provider !== 'stripe') return { error: 'msg.billing.noCardSubscription' };
    const subscription = await setSubscriptionCancelAtPeriodEnd(String(row.provider_subscription_id), cancel);
    const args = subscriptionToApplyArgs(subscription, new Date());
    if (args) await admin.rpc('billing_apply_stripe_subscription', args);
    revalidatePath('/pricing');
    return { ok: true };
  } catch {
    console.error('[billing] renewal change failed');
    return { error: 'msg.billing.renewalFailed' };
  }
}

async function requireAdmin() {
  const { user } = await currentUser();
  return user && isBillingAdmin(user.email) ? user.email! : null;
}

/** Operator: confirm a Kaspi transfer and switch the plan on for a month. */
export async function approveKaspiRequest(form: FormData): Promise<void> {
  const id = String(form.get('requestId') ?? '');
  const operator = await requireAdmin();
  if (!operator || !uuidPattern.test(id)) return;
  const { error } = await createAdminClient({ requestTimeoutMs: 8_000 }).rpc('billing_approve_manual_request', { target_request: id, operator });
  if (error) console.error('[billing] approve failed', { code: error.code });
  revalidatePath('/admin/billing');
}

export async function rejectKaspiRequest(form: FormData): Promise<void> {
  const id = String(form.get('requestId') ?? '');
  const operator = await requireAdmin();
  if (!operator || !uuidPattern.test(id)) return;
  const { error } = await createAdminClient({ requestTimeoutMs: 8_000 }).rpc('billing_reject_manual_request', { target_request: id, operator });
  if (error) console.error('[billing] reject failed', { code: error.code });
  revalidatePath('/admin/billing');
}
