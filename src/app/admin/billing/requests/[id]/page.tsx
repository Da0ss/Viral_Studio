import type { Metadata } from 'next';
import { notFound, redirect } from 'next/navigation';
import { getBillingAdminAccess } from '@/lib/billing-admin-auth';
import { createAdminClient } from '@/lib/supabase/admin';
import { getServerTranslator } from '@/lib/i18n/server';
import { BillingAdminRequest, type AdminThreadMessage, type AdminThreadRequest } from '@/components/billing-admin-request';
import { isUuid } from '@/lib/uuid';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'Kaspi', robots: { index: false, follow: false } };


// One Kaspi request with its conversation. Same access rules as /admin/billing: not an admin is a 404, an admin without TOTP goes to /admin/mfa.
export default async function BillingRequestPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ msg?: string | string[] }> }) {
  const access = await getBillingAdminAccess();
  if (access.status === 'denied') notFound();
  if (access.status === 'needs_mfa') redirect('/admin/mfa');
  const [{ t, locale }, { id }, query] = await Promise.all([getServerTranslator(), params, searchParams]);
  if (!isUuid(id)) notFound();
  const admin = createAdminClient({ requestTimeoutMs: 8_000 });
  const [thread, messages] = await Promise.all([
    admin.rpc('billing_get_thread', { target_request: id }),
    admin.rpc('billing_list_thread_messages', { target_request: id }),
  ]);
  const row = (Array.isArray(thread.data) ? thread.data[0] : thread.data) as AdminThreadRequest | undefined;
  if (!thread.error && !row) notFound();
  const failed = Boolean(thread.error || messages.error || !row);
  // Opening the page counts as reading: only after the messages were loaded, so a failed load does not hide them.
  if (!failed) {
    const { error } = await admin.rpc('billing_mark_thread_read_by_operator', { target_request: id });
    if (error) console.error('[billing] mark read failed', { code: error.code });
  }
  const notice = typeof query.msg === 'string' && ['sent', 'failed', 'rateLimited'].includes(query.msg) ? query.msg as 'sent' | 'failed' | 'rateLimited' : null;
  return <BillingAdminRequest t={t} locale={locale} request={row ?? null} messages={(messages.error ? [] : messages.data ?? []) as AdminThreadMessage[]} failed={failed} notice={notice} />;
}
