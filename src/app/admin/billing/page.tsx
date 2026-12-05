import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { getCurrentUser } from '@/lib/supabase/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { getServerTranslator } from '@/lib/i18n/server';
import { isBillingAdmin } from '@/lib/billing';
import { approveKaspiRequest, rejectKaspiRequest } from '@/actions/billing';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'Kaspi', robots: { index: false, follow: false } };

interface PendingRequest { id: string; reference: string; user_email: string | null; plan: string; amount_kzt: number; created_at: string }

// Operator page for confirming Kaspi transfers. Hidden (404) for everyone not in BILLING_ADMIN_EMAILS.
export default async function BillingAdminPage() {
  const user = await getCurrentUser();
  if (!user || !isBillingAdmin(user.email)) notFound();
  const { t, locale } = await getServerTranslator();
  const { data, error } = await createAdminClient({ requestTimeoutMs: 8_000 }).rpc('billing_list_pending_requests');
  const requests = (error ? [] : data ?? []) as PendingRequest[];
  const format = new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' });

  return <main className="page migration-page">
    <small>{t('admin.billing.title')}</small>
    <h1>{t('admin.billing.title')}</h1>
    <p className="subtitle">{t('admin.billing.subtitle')}</p>
    {error && <p className="auth-message error" role="alert">{t('msg.billing.unavailable')}</p>}
    {!error && !requests.length && <p role="status">{t('admin.billing.empty')}</p>}
    <div className="migration-list">
      {requests.map(request => <article key={request.id}>
        <b>{request.reference} · {new Intl.NumberFormat('ru-RU').format(request.amount_kzt)} ₸ · {t(request.plan === 'studio' ? 'pricing.plan.studio' : 'pricing.plan.pro')}</b>
        <span>{request.user_email ?? '—'} · {format.format(new Date(request.created_at))}</span>
        <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap' }}>
          <form action={approveKaspiRequest}><input type="hidden" name="requestId" value={request.id} /><button className="cta" type="submit"><span>{t('admin.billing.approve')}</span></button></form>
          <form action={rejectKaspiRequest}><input type="hidden" name="requestId" value={request.id} /><button className="ghost-button" type="submit">{t('admin.billing.reject')}</button></form>
        </div>
      </article>)}
    </div>
  </main>;
}
