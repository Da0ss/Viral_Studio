import Link from 'next/link';
import type { Route } from 'next';
import { pageTitle } from '@/lib/i18n/page-title';
import { login } from '@/actions/auth';
import { AuthForm } from '@/components/auth-form';
import { getServerTranslator } from '@/lib/i18n/server';

export const generateMetadata = pageTitle('meta.login');

export default async function LoginPage({ searchParams }: { searchParams: Promise<{ next?: string; error?: string; password?: string }> }) {
  const params = await searchParams; const { t } = await getServerTranslator();
  const configurationError = params.error === 'configuration';
  const passwordUpdated = params.password === 'updated';
  const callbackError = params.error === 'callback';
  // A guest sent here from an app page may have no account yet, so the page says why and offers sign-up first.
  const fromAppPage = Boolean(params.next) && !passwordUpdated;
  const registerHref = params.next ? `/register?${new URLSearchParams({ next: params.next })}` : '/register';
  return <main className="page auth-page"><section><h1>{t('auth.login.title')}</h1><p className="subtitle">{t('auth.login.subtitle')}</p>{configurationError && <p className="auth-message error" role="alert">{t('auth.configError')}</p>}{callbackError && <p className="auth-message error" role="alert">{t('auth.callbackError')}</p>}{fromAppPage && <div className="auth-message auth-message--notice" role="status"><p>{t('auth.login.needAccount')}</p><Link className="cta" href={registerHref as Route}><span>{t('auth.register.submit')}</span><i className="icon ph ph-arrow-right" aria-hidden="true" /></Link></div>}{passwordUpdated && <p className="auth-message success" role="status">{t('auth.passwordUpdatedSignIn')}</p>}<AuthForm action={login} submitLabel={t('auth.login.submit')} mode="login" next={params.next} /><p className="auth-links"><span>{t('auth.noAccount')} <Link href={registerHref as Route}>{t('auth.registerLink')}</Link></span><Link href="/forgot-password">{t('auth.forgotLink')}</Link></p></section></main>;
}
