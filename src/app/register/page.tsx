import Link from 'next/link';
import type { Route } from 'next';
import { pageTitle } from '@/lib/i18n/page-title';
import { register, resendConfirmation, verifySignupCode } from '@/actions/auth';
import { AuthForm } from '@/components/auth-form';
import { getServerTranslator } from '@/lib/i18n/server';

export const generateMetadata = pageTitle('meta.register');

export default async function RegisterPage({ searchParams }: { searchParams: Promise<{ next?: string }> }) {
  const params = await searchParams; const { t } = await getServerTranslator();
  const loginHref = params.next ? `/login?${new URLSearchParams({ next: params.next })}` : '/login';
  // Sign-up is the offer's acceptance, so the notice links both documents next to the form.
  const consent = t('auth.register.consent').split(/(\{oferta\}|\{privacy\})/).map((part, index) => {
    if (part === '{oferta}') return <Link key={index} href="/oferta">{t('auth.register.consentOferta')}</Link>;
    if (part === '{privacy}') return <Link key={index} href="/privacy">{t('auth.register.consentPrivacy')}</Link>;
    return part;
  });
  return <main className="page auth-page"><section><h1>{t('auth.register.title')}</h1><p className="subtitle">{t('auth.register.subtitle')}</p><AuthForm action={register} resendAction={resendConfirmation} verifyAction={verifySignupCode} submitLabel={t('auth.register.submit')} mode="register" next={params.next} /><p className="auth-consent">{consent}</p><p className="auth-links"><span>{t('auth.haveAccount')} <Link href={loginHref as Route}>{t('auth.login.submit')}</Link></span></p></section></main>;
}
