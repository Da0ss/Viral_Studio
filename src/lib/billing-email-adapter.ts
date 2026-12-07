import 'server-only';
import { createAdminClient } from '@/lib/supabase/admin';
import { getAppUrl } from '@/lib/supabase/config';
import { getSiteUrl } from '@/lib/site';
import { billingEmailRowSchema, isBillingEmailEnabled, sendBillingEmail } from '@/lib/billing-email';

type AdminClient = ReturnType<typeof createAdminClient>;
export type BillingEmailOutcome = 'completed' | 'retry_scheduled' | 'empty';

function appOrigin() {
  try { return getAppUrl(); } catch { return getSiteUrl(); }
}

/** Sends one claimed row and records the result. Throws only when the result could not be recorded. */
async function deliver(client: AdminClient, claimed: unknown, timeoutMs: number, deadlineAt?: number): Promise<BillingEmailOutcome> {
  const parsed = billingEmailRowSchema.safeParse(claimed);
  if (!parsed.success) {
    const id = claimed && typeof claimed === 'object' && 'id' in claimed ? (claimed as { id: unknown }).id : null;
    if (typeof id === 'string') await client.rpc('billing_email_complete', { email_id: id, ok: false, error: 'invalid_row' });
    return 'retry_scheduled';
  }
  const row = parsed.data;
  const result = await sendBillingEmail(row, { appUrl: appOrigin(), timeoutMs, ...(deadlineAt === undefined ? {} : { deadlineAt }) });
  const { error } = await client.rpc('billing_email_complete', { email_id: row.id, ok: result.ok, error: result.ok ? null : result.error });
  if (error) throw new Error('Email acknowledgement failed');
  if (result.ok) return 'completed';
  console.error('[billing-email] send failed', { id: row.id, code: result.error });
  return 'retry_scheduled';
}

/** Worker: claim one due email, send it, record the result. */
export async function runOneBillingEmail(deadlineAt?: number): Promise<BillingEmailOutcome> {
  const client = createAdminClient({ requestTimeoutMs: 20_000, ...(deadlineAt === undefined ? {} : { deadlineAt }) });
  const { data, error } = await Promise.resolve(client.rpc('billing_email_claim', { lease_seconds: 300 })).catch(() => ({ data: null, error: true }));
  if (error || !Array.isArray(data)) throw new Error('Email claim failed');
  if (data.length === 0) return 'empty';
  if (data.length !== 1) throw new Error('Invalid email claim');
  return deliver(client, data[0], 15_000, deadlineAt);
}

/**
 * Server action: try to send this request's email right away. Best effort with a short timeout; it never
 * throws, because the decision is already saved and the worker retries a row that stays pending.
 */
export async function sendRequestEmailNow(requestId: string): Promise<void> {
  if (!isBillingEmailEnabled()) return;
  try {
    const client = createAdminClient({ requestTimeoutMs: 5_000 });
    const { data, error } = await client.rpc('billing_email_claim_by_request', { target_request: requestId, lease_seconds: 60 });
    if (error || !Array.isArray(data) || data.length !== 1) return;
    await deliver(client, data[0], 5_000);
  } catch {
    console.error('[billing-email] immediate send failed');
  }
}
