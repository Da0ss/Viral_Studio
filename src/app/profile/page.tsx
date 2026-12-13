import { pageTitle } from '@/lib/i18n/page-title';
import { sendPasswordChangeCode, verifyPasswordChangeCode } from '@/actions/auth';
import { EmailCodeForm } from '@/components/auth-form';
import { ProfileForm } from '@/components/profile-form';
import { getCurrentProfile } from '@/lib/profile';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { translate } from '@/lib/i18n/messages';

export const generateMetadata = pageTitle('nav.profileLabel');

export default async function ProfilePage() {
  const profile = await getCurrentProfile();
  if (!profile) redirect('/login');
  const t = (key: Parameters<typeof translate>[1]) => translate(profile.language, key);
  const { avatarUrl, ...profileValues } = profile;
  return <main className="page migration-page profile-page"><small>{t('profile.eyebrow')}</small><h1>{t('profile.title')}</h1><p className="subtitle">{t('profile.subtitle')}</p><ProfileForm initialProfile={profileValues} initialAvatarUrl={avatarUrl} /><p><Link href="/billing/requests">{t('billing.requests.link')}</Link></p><section className="password-section"><small>{t('profile.security')}</small><h2>{t('profile.changePassword')}</h2><p>{t('profile.codeHelp')}</p><EmailCodeForm sendCode={sendPasswordChangeCode} verifyCode={verifyPasswordChangeCode} /></section></main>;
}
