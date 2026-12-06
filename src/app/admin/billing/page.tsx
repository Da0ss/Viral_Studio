import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { getCurrentUser } from '@/lib/supabase/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { getServerTranslator } from '@/lib/i18n/server';
import { isBillingAdmin } from '@/lib/billing';
import { parseBillingNotice } from '@/lib/billing-notice';
import { BillingAdminView, type Decision, type PendingRequest } from '@/components/billing-admin-view';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'Kaspi', robots: { index: false, follow: false } };

// Operator page for confirming Kaspi transfers. Hidden (404) for everyone not in BILLING_ADMIN_EMAILS.
export default async function BillingAdminPage({ searchParams }: { searchParams: Promise<{ notice?: string | string[]; ref?: string | string[] }> }) {
  const user = await getCurrentUser();
  if (!user || !isBillingAdmin(user)) notFound();
  const [{ t, locale }, params] = await Promise.all([getServerTranslator(), searchParams]);
  const admin = createAdminClient({ requestTimeoutMs: 8_000 });
  const [pending, recent] = await Promise.all([
    admin.rpc('billing_list_pending_requests'),
    admin.rpc('billing_list_recent_decisions'),
  ]);
  return <BillingAdminView t={t} locale={locale} error={Boolean(pending.error)} recentFailed={Boolean(recent.error)}
    requests={(pending.error ? [] : pending.data ?? []) as PendingRequest[]}
    decisions={(recent.error ? [] : recent.data ?? []) as Decision[]}
    notice={parseBillingNotice(params)} />;
}
