import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound, redirect } from 'next/navigation';
import { getCurrentUser } from '@/lib/supabase/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { getServerTranslator } from '@/lib/i18n/server';
import { requestStatusKey, type UserRequestRow } from '@/lib/billing-request-status';
import { ReceiptForm } from '@/components/pricing-actions';
import { isPaidPlan } from '@/lib/billing-plans';
import { BillingReplyForm } from '@/components/billing-reply-form';
import { isUuid } from '@/lib/uuid';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { robots: { index: false, follow: false } };

interface UserMessage { id: string; author: 'user' | 'operator'; body: string; has_attachment: boolean; attachment_mime: string | null; created_at: string; attachment_purged?: boolean }

/** One of the user's requests: status, conversation with support, receipt upload while pending, reply form. Someone else's request is a 404. */
export default async function MyBillingRequestPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const user = await getCurrentUser();
  if (!user) redirect(`/login?next=${encodeURIComponent(`/billing/requests/${id}`)}`);
  if (!isUuid(id)) notFound();
  const { t, locale } = await getServerTranslator();
  const admin = createAdminClient({ requestTimeoutMs: 8_000 });
  const [request, thread] = await Promise.all([
    admin.rpc('billing_get_my_request', { target_user: user.id, target_request: id }),
    admin.rpc('billing_list_my_thread', { target_user: user.id, target_request: id }),
  ]);
  const row = (Array.isArray(request.data) ? request.data[0] : request.data) as UserRequestRow | undefined;
  if (thread.error?.code === 'P0002' || (!request.error && !row)) notFound();
  const failed = Boolean(request.error || thread.error || !row);
  // Opening the page counts as reading the operator's messages (after they were loaded).
  if (!failed) {
    const { error } = await admin.rpc('billing_mark_thread_read_by_user', { target_user: user.id, target_request: id });
    if (error) console.error('[billing] mark read failed', { code: error.code });
  }
  const messages = (thread.error ? [] : thread.data ?? []) as UserMessage[];
  const format = new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' });
  const kzt = (amount: number) => new Intl.NumberFormat('ru-RU').format(amount);
  return <main className="page migration-page">
    <small>{t('billing.requests.eyebrow')}</small>
    <h1>{row ? row.reference : t('billing.requests.title')}</h1>
    <p><Link className="text-button" href="/billing/requests">{t('billing.requests.back')}</Link></p>
    {failed && <p className="auth-message error" role="alert">{t('msg.billing.unavailable')}</p>}
    {row && <>
      <p><b>{t(requestStatusKey(row))}</b> · {t('billing.requests.summary', { plan: t(row.plan === 'studio' ? 'pricing.plan.studio' : 'pricing.plan.pro'), amount: kzt(row.amount_kzt), reference: row.reference })}</p>
      {row.status === 'pending' && <ReceiptForm requestId={row.id} plan={isPaidPlan(row.plan) ? row.plan : undefined} amountKzt={row.amount_kzt} />}
      <section className="billing-recent" aria-labelledby="billing-thread-title">
        <h2 id="billing-thread-title">{t('billing.requests.thread')}</h2>
        {!messages.length && !failed && <p role="status">{t('billing.requests.threadEmpty')}</p>}
        <div className="billing-thread">
          {messages.map(message => <div key={message.id} className={`billing-message from-${message.author}`}>
            <header>
              <b>{t(message.author === 'user' ? 'billing.requests.fromYou' : 'billing.requests.fromSupport')}</b>
              <time dateTime={message.created_at}>{format.format(new Date(message.created_at))}</time>
            </header>
            {message.body && <p>{message.body}</p>}
            {message.has_attachment && <p>{t('billing.requests.receiptAttached')}</p>}
            {message.attachment_purged && <p>{t('billing.receiptPurged')}</p>}
          </div>)}
        </div>
        <BillingReplyForm requestId={row.id} />
      </section>
    </>}
  </main>;
}
