import type { Metadata } from 'next';
import { notFound, redirect } from 'next/navigation';
import { getBillingAdminAccess } from '@/lib/billing-admin-auth';
import { createAdminClient } from '@/lib/supabase/admin';
import { getServerTranslator } from '@/lib/i18n/server';
import { appOrigin } from '@/lib/site';
import { isOnboardingEmailEnabled, loadOnboardingRecipients, renderOnboardingEmail } from '@/lib/onboarding-email';
import { OnboardingEmailForm } from '@/components/onboarding-email-form';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'Onboarding email', robots: { index: false, follow: false } };

// Operator page: shows who gets the reminder, from which address and with which text. Sending needs an aal2 admin session,
// ONBOARDING_EMAIL_ENABLED=true and the confirmation box. Hidden (404) for everyone else.
export default async function OnboardingEmailPage() {
  const access = await getBillingAdminAccess();
  if (access.status === 'denied') notFound();
  if (access.status === 'needs_mfa') redirect('/admin/mfa');
  const { t } = await getServerTranslator();
  let count: number | null = null;
  try {
    count = (await loadOnboardingRecipients(createAdminClient({ requestTimeoutMs: 8_000 }))).length;
  } catch {
    count = null;
  }
  const preview = renderOnboardingEmail('ru', appOrigin(), `${appOrigin()}/unsubscribe`);
  const from = process.env.BILLING_EMAIL_FROM?.trim();
  const enabled = isOnboardingEmailEnabled();
  return <main className="page onboarding-email-admin"><section>
    <h1>{t('admin.onboarding.title')}</h1>
    <p>{t('admin.onboarding.rules')}</p>
    {count === null ? <p className="auth-message error" role="alert">{t('admin.onboarding.loadFailed')}</p>
      : <p><strong>{t('admin.onboarding.recipients', { count })}</strong></p>}
    <p>{t('admin.onboarding.from', { from: from || t('admin.onboarding.fromMissing') })}</p>
    <p>{t('admin.onboarding.subject', { subject: preview.subject })}</p>
    <h2>{t('admin.onboarding.preview')}</h2>
    <pre>{preview.text}</pre>
    {!enabled && <p className="auth-message" role="status">{t('admin.onboarding.disabled')}</p>}
    <OnboardingEmailForm count={count ?? 0} enabled={enabled && count !== null && count > 0} />
  </section></main>;
}
