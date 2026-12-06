import 'server-only';

import { createClient } from '@/lib/supabase/server';
import { isPaidPlan, type BillingPlanId, type BillingStatus } from '@/lib/billing-plans';

interface StatusRow {
  plan: string; source: string; period_end: string; budget_micro_usd: number | string; used_micro_usd: number | string;
  generation_limit: number | null; generations_used: number; subscription_status: string | null; cancel_at_period_end: boolean;
  pending_reference: string | null; pending_plan: string | null; pending_amount_kzt: number | null;
}

/** The signed-in user's plan and usage. Null when signed out or the billing migration is not applied yet. */
export async function getBillingStatus(): Promise<BillingStatus | null> {
  try {
    const supabase = await createClient({ requestTimeoutMs: 8_000 });
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) return null;
    const { data, error } = await supabase.rpc('get_my_billing_status');
    if (error) return null;
    const row = (Array.isArray(data) ? data[0] : data) as StatusRow | undefined;
    if (!row || !['free', 'pro', 'studio'].includes(row.plan)) return null;
    return {
      plan: row.plan as BillingPlanId,
      source: row.source === 'stripe' || row.source === 'kaspi' ? row.source : 'free',
      periodEnd: row.period_end,
      budgetMicroUsd: Number(row.budget_micro_usd),
      usedMicroUsd: Number(row.used_micro_usd),
      generationLimit: row.generation_limit,
      generationsUsed: row.generations_used,
      subscriptionStatus: row.subscription_status,
      cancelAtPeriodEnd: row.cancel_at_period_end,
      pending: row.pending_reference && isPaidPlan(row.pending_plan) && row.pending_amount_kzt
        ? { reference: row.pending_reference, plan: row.pending_plan, amountKzt: row.pending_amount_kzt }
        : null,
    };
  } catch {
    return null;
  }
}

/** Operators who confirm Kaspi payments: comma-separated BILLING_ADMIN_EMAILS. The email must also be confirmed. */
export function isBillingAdmin(user: { email?: string | null; email_confirmed_at?: string | null } | null | undefined) {
  const email = user?.email;
  if (!email || !user.email_confirmed_at) return false;
  const admins = (process.env.BILLING_ADMIN_EMAILS ?? '').split(',').map(value => value.trim().toLowerCase()).filter(Boolean);
  return admins.includes(email.trim().toLowerCase());
}

/** Kaspi payment link shown with the reference code. Only https links are used. */
export function getKaspiPayUrl() {
  const value = process.env.KASPI_PAY_URL?.trim();
  if (!value) return null;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' ? url.toString() : null;
  } catch {
    return null;
  }
}
