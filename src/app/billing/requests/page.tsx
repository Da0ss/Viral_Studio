import Link from 'next/link';
import type { Route } from 'next';
import { pageTitle } from '@/lib/i18n/page-title';
import { redirect } from 'next/navigation';
import { getCurrentUser } from '@/lib/supabase/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { getServerTranslator } from '@/lib/i18n/server';
import { requestStatusKey, type UserRequestRow } from '@/lib/billing-request-status';

export const dynamic = 'force-dynamic';
export const generateMetadata = pageTitle('meta.billingRequests');

/** The signed-in user's Kaspi requests (last 20) with status and unread replies. */
export default async function MyBillingRequestsPage() {
  const user = await getCurrentUser();
  if (!user) redirect('/login?next=%2Fbilling%2Frequests');
  const { t, locale } = await getServerTranslator();
  const { data, error } = await createAdminClient({ requestTimeoutMs: 8_000 }).rpc('billing_list_my_requests', { target_user: user.id });
  const requests = (error ? [] : data ?? []) as UserRequestRow[];
  const format = new Intl.DateTimeFormat(locale, { dateStyle: 'medium' });
  const kzt = (amount: number) => new Intl.NumberFormat('ru-RU').format(amount);
  return <main className="page migration-page">
    <small>{t('billing.requests.eyebrow')}</small>
    <h1>{t('billing.requests.title')}</h1>
    <p className="subtitle">{t('billing.requests.subtitle')}</p>
    {error && <p className="auth-message error" role="alert">{t('msg.billing.unavailable')}</p>}
    {!error && !requests.length && <p role="status">{t('billing.requests.empty')}</p>}
    <div className="migration-list">
      {requests.map(request => <article key={request.id}>
        <b>{t(request.plan === 'studio' ? 'pricing.plan.studio' : 'pricing.plan.pro')} · {kzt(request.amount_kzt)} ₸ · {request.reference}
          <span className="billing-badge">{t(requestStatusKey(request))}</span>
          {request.unread_count > 0 && <span className="billing-badge unread">{t('billing.requests.unread', { count: request.unread_count })}</span>}</b>
        <span>{format.format(new Date(request.created_at))}</span>
        <Link className="text-button" href={`/billing/requests/${request.id}` as Route}>{t('billing.requests.open')}</Link>
      </article>)}
    </div>
  </main>;
}
