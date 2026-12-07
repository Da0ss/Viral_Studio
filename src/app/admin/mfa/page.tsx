import type { Metadata } from 'next';
import { notFound, redirect } from 'next/navigation';
import { getBillingAdminAccess } from '@/lib/billing-admin-auth';
import { prepareTotpSetup } from '@/lib/admin-mfa';
import { getServerTranslator } from '@/lib/i18n/server';
import { verifyAdminMfa } from '@/actions/admin-mfa';
import { AdminMfaForm } from '@/components/admin-mfa-form';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'MFA', robots: { index: false, follow: false } };

// Second step for billing operators: confirm a TOTP code (or enroll an authenticator first).
export default async function AdminMfaPage() {
  const access = await getBillingAdminAccess();
  if (access.status === 'denied') notFound();
  if (access.status === 'ok') redirect('/admin/billing');
  const [{ t }, setup] = await Promise.all([getServerTranslator(), prepareTotpSetup()]);
  return <main className="page auth-page"><section>
    <small>{t('admin.mfa.title')}</small>
    <h1>{t('admin.mfa.title')}</h1>
    <p className="subtitle">{t(setup.kind === 'enroll' ? 'admin.mfa.enrollSubtitle' : 'admin.mfa.verifySubtitle')}</p>
    {setup.kind === 'error'
      ? <p className="auth-message error" role="alert">{t('msg.adminMfa.failed')}</p>
      : <AdminMfaForm action={verifyAdminMfa} enrollment={setup.kind === 'enroll' ? { factorId: setup.factorId, qrCode: setup.qrCode, secret: setup.secret } : undefined} />}
  </section></main>;
}
