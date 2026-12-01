import { updatePassword } from '@/actions/auth';
import { AuthForm } from '@/components/auth-form';
import { getServerTranslator } from '@/lib/i18n/server';
import { translateMessage } from '@/lib/i18n/messages';

export default async function ResetPasswordPage({ searchParams }: { searchParams?: Promise<{ updated?: string | string[] }> }) {
  const [{ t, locale }, params] = await Promise.all([getServerTranslator(), searchParams ?? Promise.resolve({} as { updated?: string })]);
  const updated = params.updated === '1';
  return <main className="page auth-page"><section><small>{t('auth.security')}</small><h1>{t('auth.reset.titleLine1')}<br />{t('auth.reset.titleLine2')}</h1><p className="subtitle">{t('auth.reset.subtitle')}</p>{updated ? <p className="auth-message success" role="status">{translateMessage(locale, 'msg.auth.passwordUpdated')}</p> : <AuthForm action={updatePassword} submitLabel={t('auth.reset.submit')} mode="reset" />}</section></main>;
}
