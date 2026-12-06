'use client';

import { useActionState, useEffect } from 'react';
import { initialAuthState, type AuthState } from '@/lib/auth/types';
import { useI18n } from '@/components/locale-provider';
import { trackEvent } from '@/lib/analytics-events';

type AuthAction = (state: AuthState, formData: FormData) => Promise<AuthState>;

interface AuthFormProps {
  action: AuthAction;
  submitLabel: string;
  mode: 'login' | 'register' | 'forgot' | 'reset' | 'change';
  next?: string;
  /** Change mode: emails a one-time code required by the action. */
  sendCode?: () => Promise<AuthState>;
}

export function AuthForm({ action, submitLabel, mode, next, sendCode }: AuthFormProps) {
  const { t, tm } = useI18n();
  const [state, formAction, isPending] = useActionState(action, initialAuthState);
  const [codeState, sendCodeAction, isSending] = useActionState(async () => sendCode!(), initialAuthState);
  const needsPassword = mode !== 'forgot';
  // Sign-up with email confirmation returns a message instead of a redirect, so track it here.
  const signedUp = mode === 'register' && Boolean(state.success);
  useEffect(() => { if (signedUp) trackEvent('sign_up', { method: 'email' }); }, [signedUp]);
  return (
    <form className="auth-form" action={formAction}>
      {next && <input type="hidden" name="next" value={next} />}
      {mode !== 'reset' && mode !== 'change' && <label>{t('auth.email')}<input name="email" type="email" autoComplete="email" required disabled={isPending} /></label>}
      {mode === 'change' && <label>{t('auth.currentPassword')}<input name="currentPassword" type="password" autoComplete="current-password" required disabled={isPending} /></label>}
      {needsPassword && <label>{mode === 'reset' || mode === 'change' ? t('auth.newPassword') : t('auth.password')}<input name="password" type="password" minLength={8} autoComplete={mode === 'reset' || mode === 'change' ? 'new-password' : mode === 'register' ? 'new-password' : 'current-password'} required disabled={isPending} /></label>}
      {mode === 'change' && <label>{t('auth.code')}<input name="code" type="text" inputMode="numeric" autoComplete="one-time-code" required disabled={isPending} /></label>}
      {mode === 'change' && sendCode && <button className="cta" type="submit" formAction={sendCodeAction} formNoValidate disabled={isPending || isSending}><span>{t('auth.sendCode')}</span></button>}
      {codeState.error && <p className="auth-message error" role="alert">{tm(codeState.error)}</p>}
      {codeState.success && <p className="auth-message success" role="status">{tm(codeState.success)}</p>}
      {state.error && <p className="auth-message error" role="alert">{tm(state.error)}</p>}
      {state.success && <p className="auth-message success" role="status">{tm(state.success)}</p>}
      <button className="cta" type="submit" disabled={isPending}><span>{isPending ? t('auth.wait') : submitLabel}</span><i className="icon ph ph-arrow-right" /></button>
    </form>
  );
}
