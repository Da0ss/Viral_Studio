'use server';

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { createClient } from '@/lib/supabase/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { appOrigin } from '@/lib/site';
import { getBillingStatus, getKaspiPayUrl } from '@/lib/billing';
import { sendRequestEmailNow } from '@/lib/billing-email-adapter';
import { getBillingAdminAccess } from '@/lib/billing-admin-auth';
import { isPaidPlan, type PaidPlanId } from '@/lib/billing-plans';
import { billingNoticePath, isKaspiReference, maxRejectReasonLength, type BillingNoticeKind } from '@/lib/billing-notice';
import { createCheckoutSession, isStripeConfigured, setSubscriptionCancelAtPeriodEnd, subscriptionToApplyArgs } from '@/lib/stripe';
import { isUuid } from '@/lib/uuid';

/** An open Kaspi request for another plan: the user must confirm before its plan and amount change. */
export type KaspiSwitchFrom = { plan: PaidPlanId; reference: string; amountKzt: number };
export type BillingActionState = {
  error?: string; url?: string; reference?: string; requestId?: string; amountKzt?: number; plan?: PaidPlanId; ok?: boolean; switchFrom?: KaspiSwitchFrom;
};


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

/**
 * Kaspi payment: creates (or reuses) a pending request with a reference code for the transfer comment.
 * A user has at most one pending request, and choosing another plan moves that request (same code) to the
 * new plan and amount. The user may already have sent money for the old plan with this code, so the move
 * happens only with confirmSwitch; without it the open request is returned as switchFrom and nothing changes.
 */
export async function requestKaspiPayment(plan: string, confirmSwitch = false): Promise<BillingActionState> {
  if (!isPaidPlan(plan)) return { error: 'msg.billing.badPlan' };
  if (!getKaspiPayUrl()) return { error: 'msg.billing.kaspiUnavailable' };
  try {
    const { supabase, user } = await currentUser();
    if (!user) return { error: 'msg.auth.sessionExpired' };
    if (!confirmSwitch) {
      const pending = (await getBillingStatus())?.pending;
      if (pending && pending.plan !== plan) return { switchFrom: { plan: pending.plan, reference: pending.reference, amountKzt: pending.amountKzt } };
    }
    const { data, error } = await supabase.rpc('create_manual_payment_request', { requested_plan: plan });
    const row = Array.isArray(data) ? data[0] : data;
    if (error?.code === 'P0001' && String(error.message).startsWith('Pending payment request already has a receipt')) {
      return { error: 'msg.billing.kaspiPlanLocked' };
    }
    if (error || !row?.reference) return { error: 'msg.billing.kaspiFailed' };
    revalidatePath('/pricing');
    return {
      reference: String(row.reference), requestId: row.id ? String(row.id) : undefined, amountKzt: Number(row.amount_kzt),
      plan: isPaidPlan(row.plan) ? row.plan : plan, url: getKaspiPayUrl() ?? undefined,
    };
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

type AdminClient = ReturnType<typeof createAdminClient>;

/** True when the approve form carried the plan and amount the operator saw and the request now differs from them. */
async function approvalNoLongerMatches(admin: AdminClient, id: string, form: FormData) {
  if (!form.has('plan')) return false;
  const { data, error } = await admin.rpc('billing_get_thread', { target_request: id });
  const current = Array.isArray(data) ? data[0] : data;
  if (error || !current) throw new Error('Kaspi request lookup failed');
  return current.plan !== String(form.get('plan')) || Number(current.amount_kzt) !== Number(form.get('amountKzt'));
}

/** Runs one operator decision, then returns to /admin/billing with a notice about the result. */
async function operatorDecision(form: FormData, rpc: OperatorRpc, done: BillingNoticeKind) {
  const id = String(form.get('requestId') ?? '');
  const reference = String(form.get('reference') ?? '');
  const operator = await requireAdmin();
  if (!operator || !isUuid(id) || !isKaspiReference(reference)) redirect('/admin/billing');
  // Optional rejection reason: the database stores it with the decision and shows it to the user.
  const reason = rpc === 'billing_reject_manual_request' ? String(form.get('reason') ?? '').trim() : '';
  if (reason.length > maxRejectReasonLength) redirect(billingNoticePath('reasonTooLong', reference));
  let notice: BillingNoticeKind = done;
  try {
    const admin = createAdminClient({ requestTimeoutMs: 8_000 });
    // Approve only the plan and amount the operator saw: the user may have moved the request to another plan since.
    if (rpc === 'billing_approve_manual_request' && await approvalNoLongerMatches(admin, id, form)) {
      notice = 'planChanged';
    } else {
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
