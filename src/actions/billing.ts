'use server';

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { createClient } from '@/lib/supabase/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { getAppUrl } from '@/lib/supabase/config';
import { getSiteUrl } from '@/lib/site';
import { getBillingStatus, getKaspiPayUrl } from '@/lib/billing';
import { sendRequestEmailNow } from '@/lib/billing-email-adapter';
import { getBillingAdminAccess } from '@/lib/billing-admin-auth';
import { isPaidPlan } from '@/lib/billing-plans';
import { billingNoticePath, isKaspiReference, maxRejectReasonLength, type BillingNoticeKind } from '@/lib/billing-notice';
import { createCheckoutSession, isStripeConfigured, setSubscriptionCancelAtPeriodEnd, subscriptionToApplyArgs } from '@/lib/stripe';

export type BillingActionState = { error?: string; url?: string; reference?: string; requestId?: string; amountKzt?: number; ok?: boolean };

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
    if (error?.code === 'P0001' && String(error.message).startsWith('Pending payment request already has a receipt')) {
      return { error: 'msg.billing.kaspiPlanLocked' };
    }
    if (error || !row?.reference) return { error: 'msg.billing.kaspiFailed' };
    revalidatePath('/pricing');
    return { reference: String(row.reference), requestId: row.id ? String(row.id) : undefined, amountKzt: Number(row.amount_kzt), url: getKaspiPayUrl() ?? undefined };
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
    if (args) {
      const { error: applyError } = await admin.rpc('billing_apply_stripe_subscription', args);
      // Stripe already changed the subscription; the webhook will catch the DB up. Log only the code.
      if (applyError) console.error('[billing] renewal apply failed', { code: applyError.code });
    }
    revalidatePath('/pricing');
    return { ok: true };
  } catch {
    console.error('[billing] renewal change failed');
    return { error: 'msg.billing.renewalFailed' };
  }
}

/** The operator email, only for a billing admin whose session passed TOTP (aal2). Otherwise null and no RPC may run. */
async function requireAdmin() {
  const access = await getBillingAdminAccess();
  return access.status === 'ok' ? access.operator : null;
}

type OperatorRpc = 'billing_approve_manual_request' | 'billing_reject_manual_request' | 'billing_undo_manual_decision';

/** Runs one operator decision, then returns to /admin/billing with a notice about the result. */
async function operatorDecision(form: FormData, rpc: OperatorRpc, done: BillingNoticeKind) {
  const id = String(form.get('requestId') ?? '');
  const reference = String(form.get('reference') ?? '');
  const operator = await requireAdmin();
  if (!operator || !uuidPattern.test(id) || !isKaspiReference(reference)) redirect('/admin/billing');
  // Optional rejection reason: the database stores it with the decision and shows it to the user.
  const reason = rpc === 'billing_reject_manual_request' ? String(form.get('reason') ?? '').trim() : '';
  if (reason.length > maxRejectReasonLength) redirect(billingNoticePath('reasonTooLong', reference));
  let notice: BillingNoticeKind = done;
  try {
    const admin = createAdminClient({ requestTimeoutMs: 8_000 });
    const args = rpc === 'billing_reject_manual_request' ? { target_request: id, operator, reason: reason || null } : { target_request: id, operator };
    const { data, error } = await admin.rpc(rpc, args);
    // The reject RPC answers false when the request was no longer pending: nothing was decided, so no email.
    if (!error && rpc !== 'billing_undo_manual_decision' && data !== false) {
      // Best effort: the decision is saved and the worker retries a pending email, so this never fails the action.
      try { await sendRequestEmailNow(id); } catch { console.error('[billing] immediate email failed'); }
    }
    if (error) {
      console.error('[billing] operator decision failed', { rpc, code: error.code });
      // P0429: this operator ran too many decisions in the last minute (limit enforced in the database).
      if (error.code === 'P0429') notice = 'rateLimited';
      // P0001/P0002: the database refused this decision (state changed, card active, too old).
      else if (rpc === 'billing_undo_manual_decision' && (error.code === 'P0001' || error.code === 'P0002')) notice = 'undoBlocked';
      else if (rpc === 'billing_approve_manual_request' && error.message === 'User has an active card subscription') notice = 'cardActive';
      else notice = 'failed';
    }
  } catch {
    console.error('[billing] operator decision failed', { rpc });
    notice = 'failed';
  }
  revalidatePath('/admin/billing');
  revalidatePath('/pricing');
  revalidatePath(`/billing/requests/${id}`);
  redirect(billingNoticePath(notice, reference));
}

/** Operator: confirm a Kaspi transfer and switch the plan on for a month. */
export async function approveKaspiRequest(form: FormData): Promise<void> {
  await operatorDecision(form, 'billing_approve_manual_request', 'approved');
}

export async function rejectKaspiRequest(form: FormData): Promise<void> {
  await operatorDecision(form, 'billing_reject_manual_request', 'rejected');
}

/** Operator: undo a confirm or reject pressed by mistake. The request is pending again. */
export async function undoKaspiDecision(form: FormData): Promise<void> {
  await operatorDecision(form, 'billing_undo_manual_decision', 'undone');
}
