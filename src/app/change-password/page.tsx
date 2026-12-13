import Link from 'next/link';
import { pageTitle } from '@/lib/i18n/page-title';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { changePassword } from '@/actions/auth';
import { AuthForm } from '@/components/auth-form';
import { passwordFormNeedsTotp } from '@/lib/auth/password-mfa';
import { PASSWORD_CHANGE_COOKIE, verifyPasswordChangeMarker } from '@/lib/auth/recovery';
import { translate } from '@/lib/i18n/messages';
import { getCurrentProfile } from '@/lib/profile';
import { createClient } from '@/lib/supabase/server';

export const generateMetadata = pageTitle('meta.changePassword');

/** Opens only after the emailed code was verified on the profile page (signed marker bound to this user and auth session). */
async function hasVerifiedCode(userId: string): Promise<boolean> {
  try {
    const supabase = await createClient();
    const { data } = await supabase.auth.getClaims();
    const sessionId = typeof data?.claims?.session_id === 'string' ? data.claims.session_id : undefined;
    return verifyPasswordChangeMarker((await cookies()).get(PASSWORD_CHANGE_COOKIE)?.value, userId, sessionId);
  } catch { return false; }
}

export default async function ChangePasswordPage() {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect('/login');
  const [profile, verified, requireTotp] = await Promise.all([getCurrentProfile(user), hasVerifiedCode(user.id), passwordFormNeedsTotp(supabase)]);
  const t = (key: Parameters<typeof translate>[1]) => translate(profile?.language ?? 'ru', key);
  return <main className="page auth-page"><section><small>{t('auth.security')}</small><h1>{t('auth.change.titleLine1')}<br />{t('auth.change.titleLine2')}</h1>{verified ? <><p className="subtitle">{t('auth.change.subtitle')}</p><AuthForm action={changePassword} submitLabel={t('profile.updatePassword')} mode="change" requireTotp={requireTotp} /></> : <p className="auth-message error" role="alert">{t('msg.auth.changeSessionExpired')}</p>}<p className="auth-links"><Link href="/profile">{t('auth.backToProfile')}</Link></p></section></main>;
}
