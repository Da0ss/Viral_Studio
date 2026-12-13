import { pageTitle } from '@/lib/i18n/page-title';
import { updatePassword } from '@/actions/auth';
import { AuthForm } from '@/components/auth-form';
import { passwordFormNeedsTotp } from '@/lib/auth/password-mfa';
import { getServerTranslator } from '@/lib/i18n/server';
import { createClient } from '@/lib/supabase/server';

export const generateMetadata = pageTitle('meta.resetPassword');

async function needsTotp(): Promise<boolean> {
  try { return await passwordFormNeedsTotp(await createClient()); } catch { return false; }
}

export default async function ResetPasswordPage() { const [{ t }, requireTotp] = await Promise.all([getServerTranslator(), needsTotp()]); return <main className="page auth-page"><section><small>{t('auth.security')}</small><h1>{t('auth.reset.titleLine1')}<br />{t('auth.reset.titleLine2')}</h1><p className="subtitle">{t('auth.reset.subtitle')}</p><AuthForm action={updatePassword} submitLabel={t('auth.reset.submit')} mode="reset" requireTotp={requireTotp} /></section></main>; }
