import { redirect } from 'next/navigation';
import { pageTitle } from '@/lib/i18n/page-title';
import { getServerTranslator } from '@/lib/i18n/server';
import { getCurrentUser } from '@/lib/supabase/server';
import { prepareTotpSetup } from '@/lib/admin-mfa';
import { enableTotp } from '@/actions/account-mfa';
import { AdminMfaForm } from '@/components/admin-mfa-form';
import Link from 'next/link';
import type { Route } from 'next';

export const dynamic = 'force-dynamic';
export const generateMetadata = pageTitle('profile.mfa.title');

// Turning on sign-in with an authenticator app: QR code + secret, then the first code confirms it.
export default async function TwoFactorSetupPage() {
  const user = await getCurrentUser();
  if (!user) redirect('/login?next=%2Fprofile%2Ftwo-factor' as Route);
  const [{ t }, setup] = await Promise.all([getServerTranslator(), prepareTotpSetup()]);
  // Already on: nothing to set up.
  if (setup.kind === 'verify') redirect('/profile');
  return <main className="page auth-page"><section>
    <small>{t('profile.security')}</small>
    <h1>{t('profile.mfa.title')}</h1>
    <p className="subtitle">{t('admin.mfa.enrollSubtitle')}</p>
    {setup.kind === 'error'
      ? <p className="auth-message error" role="alert">{t('msg.adminMfa.failed')}</p>
      : <AdminMfaForm action={enableTotp} enrollment={{ factorId: setup.factorId, qrCode: setup.qrCode, secret: setup.secret }} />}
    <p className="auth-links"><Link href="/profile">{t('profile.mfa.back')}</Link></p>
  </section></main>;
}
