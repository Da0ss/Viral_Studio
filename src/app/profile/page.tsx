import { pageTitle } from '@/lib/i18n/page-title';
import { sendPasswordChangeCode, verifyPasswordChangeCode } from '@/actions/auth';
import { EmailCodeForm } from '@/components/auth-form';
import { ProfileForm } from '@/components/profile-form';
import { getCurrentProfile } from '@/lib/profile';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { translate } from '@/lib/i18n/messages';
import { createClient } from '@/lib/supabase/server';
import { listTotpFactors } from '@/lib/admin-mfa';
import { disableTotp } from '@/actions/account-mfa';
import { AdminMfaForm } from '@/components/admin-mfa-form';
import type { Route } from 'next';

export const generateMetadata = pageTitle('nav.profileLabel');

/** Whether sign-in asks for an authenticator-app code. 'error' when the Auth server cannot answer. */
async function readTotpStatus(): Promise<'on' | 'off' | 'error'> {
  try {
    const factors = await listTotpFactors(await createClient({ requestTimeoutMs: 8_000 }));
    if (!factors) return 'error';
    return factors.verified.length ? 'on' : 'off';
  } catch { return 'error'; }
}

export default async function ProfilePage({ searchParams }: { searchParams: Promise<{ mfa?: string }> }) {
  const [profile, params, totp] = await Promise.all([getCurrentProfile(), searchParams, readTotpStatus()]);
  if (!profile) redirect('/login');
  const t = (key: Parameters<typeof translate>[1]) => translate(profile.language, key);
  const { avatarUrl, ...profileValues } = profile;
  return <main className="page migration-page profile-page"><small>{t('profile.eyebrow')}</small><h1>{t('profile.title')}</h1><p className="subtitle">{t('profile.subtitle')}</p><ProfileForm initialProfile={profileValues} initialAvatarUrl={avatarUrl} /><p><Link href="/billing/requests">{t('billing.requests.link')}</Link></p><section className="password-section"><small>{t('profile.security')}</small><h2>{t('profile.changePassword')}</h2><p>{t('profile.codeHelp')}</p><EmailCodeForm sendCode={sendPasswordChangeCode} verifyCode={verifyPasswordChangeCode} /></section><section className="password-section mfa-section"><small>{t('profile.security')}</small><h2>{t('profile.mfa.title')}</h2><p>{t('profile.mfa.help')}</p>{params.mfa === 'enabled' && <p className="auth-message success" role="status">{t('profile.mfa.enabled')}</p>}{params.mfa === 'disabled' && <p className="auth-message success" role="status">{t('profile.mfa.disabled')}</p>}{totp === 'error' && <p className="auth-message error" role="alert">{t('msg.adminMfa.failed')}</p>}{totp === 'off' && <><p><b>{t('profile.mfa.statusOff')}</b></p><Link className="cta" href={'/profile/two-factor' as Route} prefetch={false}><span>{t('profile.mfa.enable')}</span><i className="icon ph ph-arrow-right" aria-hidden="true" /></Link></>}{totp === 'on' && <><p><b>{t('profile.mfa.statusOn')}</b></p><p>{t('profile.mfa.disableHelp')}</p><AdminMfaForm action={disableTotp} /></>}</section></main>;
}
