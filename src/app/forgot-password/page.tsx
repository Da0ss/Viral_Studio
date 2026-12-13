import Link from 'next/link';
import { pageTitle } from '@/lib/i18n/page-title';
import { requestPasswordReset, verifyPasswordResetCode } from '@/actions/auth';
import { EmailCodeForm } from '@/components/auth-form';
import { getServerTranslator } from '@/lib/i18n/server';

export const generateMetadata = pageTitle('meta.forgotPassword');

export default async function ForgotPasswordPage() {
  const { t } = await getServerTranslator();
  return <main className="page auth-page"><section><small>{t('auth.security')}</small><h1>{t('auth.forgot.titleLine1')}<br />{t('auth.forgot.titleLine2')}</h1><p className="subtitle">{t('auth.forgot.subtitle')}</p><EmailCodeForm withEmail sendCode={requestPasswordReset} verifyCode={verifyPasswordResetCode} /><p className="auth-links"><Link href="/login">{t('auth.backToLogin')}</Link></p></section></main>;
}
