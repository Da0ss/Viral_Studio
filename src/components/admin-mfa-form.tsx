'use client';

import { useActionState } from 'react';
import { initialAuthState, type AuthState } from '@/lib/auth/types';
import { useI18n } from '@/components/locale-provider';

type Action = (state: AuthState, formData: FormData) => Promise<AuthState>;

/** One-time-code form for /admin/mfa. With `enrollment` it also shows the QR code and the secret to add the account to an authenticator app. */
export function AdminMfaForm({ action, enrollment }: { action: Action; enrollment?: { factorId: string; qrCode: string; secret: string } }) {
  const { t, tm } = useI18n();
  const [state, formAction, isPending] = useActionState(action, initialAuthState);
  return (
    <form className="auth-form" action={formAction}>
      {enrollment && <>
        <input type="hidden" name="factorId" value={enrollment.factorId} />
        {/* eslint-disable-next-line @next/next/no-img-element -- an inline SVG data URI from Supabase Auth; next/image cannot optimize it */}
        <img src={enrollment.qrCode} alt={t('admin.mfa.qrAlt')} width={192} height={192} />
        <p>{t('admin.mfa.secretLabel')} <code>{enrollment.secret}</code></p>
      </>}
      <label>{t('admin.mfa.codeLabel')}<input name="code" inputMode="numeric" pattern="[0-9]{6}" maxLength={6} autoComplete="one-time-code" required disabled={isPending} /></label>
      {state.error && <p className="auth-message error" role="alert">{tm(state.error)}</p>}
      <button className="cta" type="submit" disabled={isPending}><span>{isPending ? t('auth.wait') : t('admin.mfa.submit')}</span><i className="icon ph ph-arrow-right" /></button>
    </form>
  );
}
