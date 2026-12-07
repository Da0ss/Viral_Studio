'use client';

import { useActionState, useEffect, useId, useState, type InputHTMLAttributes } from 'react';
import { initialAuthState, type AuthState } from '@/lib/auth/types';
import { useI18n } from '@/components/locale-provider';
import { trackEvent } from '@/lib/analytics-events';

type AuthAction = (state: AuthState, formData: FormData) => Promise<AuthState>;

interface AuthFormProps {
  action: AuthAction;
  submitLabel: string;
  mode: 'login' | 'register' | 'reset' | 'change';
  next?: string;
  /** Password forms only: the user has a verified TOTP factor and an aal1 session, so the authenticator code is required. */
  requireTotp?: boolean;
}

type PasswordFieldProps = Omit<InputHTMLAttributes<HTMLInputElement>, 'type' | 'id'> & { label: string };

/** Password input with a show/hide toggle. The toggle sits outside the <label>, so the label names only the input. */
export function PasswordField({ label, ...inputProps }: PasswordFieldProps) {
  const { t } = useI18n();
  const id = useId();
  const [visible, setVisible] = useState(false);
  return (
    <div className="password-field">
      <label htmlFor={id}>{label}</label>
      <div className="password-field__control">
        <input {...inputProps} id={id} type={visible ? 'text' : 'password'} />
        {/* Visually hidden text, not aria-label: getByLabel('Пароль') must still find only the input. */}
        <button className="password-toggle" type="button" aria-pressed={visible} aria-controls={id} onClick={() => setVisible((value) => !value)}>
          <i className={`ph ${visible ? 'ph-eye-slash' : 'ph-eye'}`} aria-hidden="true" />
          <span className="sr-only">{visible ? t('auth.hidePassword') : t('auth.showPassword')}</span>
        </button>
      </div>
    </div>
  );
}

export function AuthForm({ action, submitLabel, mode, next, requireTotp = false }: AuthFormProps) {
  const { t, tm } = useI18n();
  const [state, formAction, isPending] = useActionState(action, initialAuthState);
  const isNewPassword = mode === 'reset' || mode === 'change';
  // Sign-up with email confirmation returns a message instead of a redirect, so track it here.
  const signedUp = mode === 'register' && Boolean(state.success);
  useEffect(() => { if (signedUp) trackEvent('sign_up', { method: 'email' }); }, [signedUp]);
  return (
    <form className="auth-form" action={formAction}>
      {next && <input type="hidden" name="next" value={next} />}
      {!isNewPassword && <label>{t('auth.email')}<input name="email" type="email" autoComplete="email" required disabled={isPending} /></label>}
      {mode === 'change' && <PasswordField label={t('auth.currentPassword')} name="currentPassword" autoComplete="current-password" required disabled={isPending} />}
      <PasswordField label={isNewPassword ? t('auth.newPassword') : t('auth.password')} name="password" minLength={8} autoComplete={isNewPassword || mode === 'register' ? 'new-password' : 'current-password'} required disabled={isPending} />
      {isNewPassword && requireTotp && <label>{t('auth.mfaCode')}<input name="totp" type="text" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" maxLength={6} required disabled={isPending} /></label>}
      {state.error && <p className="auth-message error" role="alert">{tm(state.error)}</p>}
      {state.success && <p className="auth-message success" role="status">{tm(state.success)}</p>}
      <button className="cta" type="submit" disabled={isPending}><span>{isPending ? t('auth.wait') : submitLabel}</span><i className="icon ph ph-arrow-right" /></button>
    </form>
  );
}

type CodeState = AuthState & { sent?: boolean };

interface EmailCodeFormProps {
  sendCode: AuthAction;
  verifyCode: AuthAction;
  /** Forgot password: the user types the email. Profile: the server uses the signed-in user's email. */
  withEmail?: boolean;
}

/** Step 1 of a password change or reset: email a code, then verify it. A verified code redirects to the password page. */
export function EmailCodeForm({ sendCode, verifyCode, withEmail = false }: EmailCodeFormProps) {
  const { t, tm } = useI18n();
  // `sent` stays true after the first successful send, so a failed resend keeps the code input.
  const [codeState, sendAction, isSending] = useActionState(async (previous: CodeState, formData: FormData): Promise<CodeState> => {
    const result = await sendCode(previous, formData);
    return { ...result, sent: previous.sent || Boolean(result.success) };
  }, {} as CodeState);
  const [state, verifyAction, isVerifying] = useActionState(verifyCode, initialAuthState);
  const busy = isSending || isVerifying;
  // Controlled: React resets uncontrolled fields after each form action, which would erase the email between steps.
  const [email, setEmail] = useState('');
  return (
    <form className="auth-form" action={codeState.sent ? verifyAction : sendAction}>
      {withEmail && <label>{t('auth.email')}<input name="email" type="email" autoComplete="email" required disabled={busy} value={email} onChange={(event) => setEmail(event.target.value)} /></label>}
      {codeState.sent && <label>{t('auth.code')}<input name="code" type="text" inputMode="numeric" autoComplete="one-time-code" required disabled={busy} /></label>}
      {codeState.error && <p className="auth-message error" role="alert">{tm(codeState.error)}</p>}
      {codeState.success && <p className="auth-message success" role="status">{tm(codeState.success)}</p>}
      {state.error && <p className="auth-message error" role="alert">{tm(state.error)}</p>}
      <button className="cta" type="submit" disabled={busy}><span>{busy ? t('auth.wait') : codeState.sent ? t('auth.verifyCode') : t('auth.sendCode')}</span><i className="icon ph ph-arrow-right" /></button>
      {codeState.sent && <button className="text-button" type="submit" formAction={sendAction} formNoValidate disabled={busy}>{t('auth.resendCode')}</button>}
    </form>
  );
}
