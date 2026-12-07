'use server';

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { createClient } from '@/lib/supabase/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { getBillingAdminAccess } from '@/lib/billing-admin-auth';

export type MessageActionState = { error?: string; ok?: boolean };

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export const maxMessageLength = 2000;

// Database refusals of billing_add_user_message, by SQLSTATE.
const userErrors: Record<string, string> = {
  P0002: 'msg.billing.receiptNotFound',
  P0001: 'msg.billing.messageClosed',
  P0429: 'msg.billing.receiptRateLimited',
  '22023': 'msg.billing.messageBad',
};

/** The signed-in user writes on their own request. Never logs the text. */
export async function sendUserMessage(_previous: MessageActionState, form: FormData): Promise<MessageActionState> {
  const requestId = String(form.get('requestId') ?? '');
  const body = String(form.get('body') ?? '').trim();
  if (!uuidPattern.test(requestId) || !body || body.length > maxMessageLength) return { error: 'msg.billing.messageBad' };
  try {
    const supabase = await createClient({ requestTimeoutMs: 8_000 });
    const { data: { user }, error: userError } = await supabase.auth.getUser();
    if (userError || !user) return { error: 'msg.auth.sessionExpired' };
    const { error } = await createAdminClient({ requestTimeoutMs: 8_000 }).rpc('billing_add_user_message', {
      target_user: user.id, target_request: requestId, body,
    });
    if (error) {
      console.error('[billing] user message failed', { code: error.code });
      return { error: userErrors[error.code] ?? 'msg.billing.messageFailed' };
    }
    revalidatePath(`/billing/requests/${requestId}`);
    revalidatePath('/admin/billing');
    return { ok: true };
  } catch {
    console.error('[billing] user message failed');
    return { error: 'msg.billing.messageFailed' };
  }
}

/**
 * Operator reply on /admin/billing/requests/[id]. Only a billing admin with a TOTP-verified session may call the database.
 * Returns to the request page with a notice about the result.
 */
export async function sendOperatorMessage(form: FormData): Promise<void> {
  const requestId = String(form.get('requestId') ?? '');
  const body = String(form.get('body') ?? '').trim();
  const askInfo = form.get('askInfo') === 'on';
  const access = await getBillingAdminAccess();
  if (access.status !== 'ok' || !uuidPattern.test(requestId)) redirect('/admin/billing');
  const page = `/admin/billing/requests/${requestId}`;
  if (!body || body.length > maxMessageLength) redirect(`${page}?msg=failed`);
  let notice = 'sent';
  try {
    const { error } = await createAdminClient({ requestTimeoutMs: 8_000 }).rpc('billing_add_operator_message', {
      target_request: requestId, operator: access.operator, body, ask_info: askInfo,
    });
    if (error) {
      console.error('[billing] operator message failed', { code: error.code });
      notice = error.code === 'P0429' ? 'rateLimited' : 'failed';
    }
  } catch {
    console.error('[billing] operator message failed');
    notice = 'failed';
  }
  revalidatePath(page);
  revalidatePath('/admin/billing');
  revalidatePath(`/billing/requests/${requestId}`);
  redirect(`${page}?msg=${notice}`);
}
