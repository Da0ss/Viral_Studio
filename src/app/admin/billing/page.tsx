import type { Metadata } from 'next';
import { notFound, redirect } from 'next/navigation';
import { getBillingAdminAccess } from '@/lib/billing-admin-auth';
import { createAdminClient } from '@/lib/supabase/admin';
import { getServerTranslator } from '@/lib/i18n/server';
import { parseBillingNotice } from '@/lib/billing-notice';
import { BillingAdminView, type Decision, type SubscriptionConflict, type PendingRequest, type InboxItem } from '@/components/billing-admin-view';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'Kaspi', robots: { index: false, follow: false } };

// Operator page for confirming Kaspi transfers. Hidden (404) for everyone not in BILLING_ADMIN_USER_IDS and BILLING_ADMIN_EMAILS; admins need a TOTP-verified (aal2) session.
export default async function BillingAdminPage({ searchParams }: { searchParams: Promise<{ notice?: string | string[]; ref?: string | string[] }> }) {
  const access = await getBillingAdminAccess();
  if (access.status === 'denied') notFound();
  if (access.status === 'needs_mfa') redirect('/admin/mfa');
  const [{ t, locale }, params] = await Promise.all([getServerTranslator(), searchParams]);
  const admin = createAdminClient({ requestTimeoutMs: 8_000 });
  const [inbox, pending, recent, conflicts] = await Promise.all([
    admin.rpc('billing_list_inbox'),
    admin.rpc('billing_list_pending_requests'),
    admin.rpc('billing_list_recent_decisions'),
    admin.rpc('billing_list_subscription_conflicts'),
  ]);
  return <BillingAdminView t={t} locale={locale} inboxFailed={Boolean(inbox.error)} inbox={(inbox.error ? [] : inbox.data ?? []) as InboxItem[]} error={Boolean(pending.error)} recentFailed={Boolean(recent.error)} conflictsFailed={Boolean(conflicts.error)}
    conflicts={(conflicts.error ? [] : conflicts.data ?? []) as SubscriptionConflict[]}
    requests={(pending.error ? [] : pending.data ?? []) as PendingRequest[]}
    decisions={(recent.error ? [] : recent.data ?? []) as Decision[]}
    notice={parseBillingNotice(params)} />;
}
