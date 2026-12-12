'use server';

import { revalidatePath } from 'next/cache';
import { getBillingAdminAccess } from '@/lib/billing-admin-auth';
import { createAdminClient } from '@/lib/supabase/admin';
import { appOrigin } from '@/lib/site';
import { isOnboardingEmailEnabled, loadOnboardingRecipients, sendOnboardingEmail, verifyUnsubscribeToken } from '@/lib/onboarding-email';

type SendState = { error?: string; sent?: number; failed?: number };
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// One press sends at most this many emails; the rest wait for the next press.
const maxPerRun = 200;

type AdminClient = ReturnType<typeof createAdminClient>;

/** Merges one key into app_metadata, keeping the keys Supabase and other features keep there. */
async function setAppMetadata(admin: AdminClient, userId: string, patch: Record<string, unknown>) {
  const { data, error } = await admin.auth.admin.getUserById(userId);
  if (error || !data.user) return false;
  const result = await admin.auth.admin.updateUserById(userId, { app_metadata: { ...(data.user.app_metadata ?? {}), ...patch } });
  return !result.error;
}

/**
 * Operator action on /admin/onboarding-email. Needs the billing admin (aal2) session, ONBOARDING_EMAIL_ENABLED=true
 * and the confirmation box. The list is read again here, so only people who still qualify get the email.
 */
export async function sendOnboardingReminders(_: SendState, form: FormData): Promise<SendState> {
  const access = await getBillingAdminAccess();
  if (access.status !== 'ok') return { error: 'msg.auth.sessionExpired' };
  if (!isOnboardingEmailEnabled()) return { error: 'admin.onboarding.disabled' };
  if (form.get('confirm') !== 'yes') return { error: 'admin.onboarding.confirm' };
  let sent = 0;
  let failed = 0;
  try {
    const admin = createAdminClient({ requestTimeoutMs: 10_000 });
    const recipients = (await loadOnboardingRecipients(admin)).slice(0, maxPerRun);
    const appUrl = appOrigin();
    for (const recipient of recipients) {
      const result = await sendOnboardingEmail(recipient, { appUrl });
      if (!result.ok) { failed += 1; continue; }
      sent += 1;
      // A failed mark is retried safely: Resend drops a repeat with the same idempotency key for 24 hours.
      await setAppMetadata(admin, recipient.id, { onboarding_reminder_sent_at: new Date().toISOString() });
    }
  } catch {
    return { error: 'admin.onboarding.loadFailed', sent, failed };
  }
  console.info('[onboarding-email] run finished', { sent, failed });
  revalidatePath('/admin/onboarding-email');
  return { sent, failed };
}

type UnsubscribeState = { done?: boolean; error?: string };

/** The unsubscribe button from the email link. The token proves the link came from our email. */
export async function unsubscribeFromTips(_: UnsubscribeState, form: FormData): Promise<UnsubscribeState> {
  const userId = String(form.get('u') ?? '');
  const token = String(form.get('t') ?? '');
  if (!UUID_RE.test(userId) || !verifyUnsubscribeToken(userId, token)) return { error: 'unsubscribe.invalid' };
  try {
    const ok = await setAppMetadata(createAdminClient({ requestTimeoutMs: 8_000 }), userId, { onboarding_email_opt_out: true });
    return ok ? { done: true } : { error: 'unsubscribe.invalid' };
  } catch {
    return { error: 'unsubscribe.invalid' };
  }
}
