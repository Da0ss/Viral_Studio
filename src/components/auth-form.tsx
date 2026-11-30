'use client';

import { useActionState, useId, useState, type FormEvent } from 'react';
import { initialAuthState, type AuthState } from '@/lib/auth/types';
import { useI18n } from '@/components/locale-provider';
import type { MessageKey } from '@/lib/i18n/messages';

type AuthAction = (state: AuthState, formData: FormData) => Promise<AuthState>;
type FieldName = 'email' | 'password' | 'passwordConfirm';
type FieldErrors = Partial<Record<FieldName, MessageKey>>;

interface AuthFormProps {
  action: AuthAction;
  submitLabel: string;
  mode: 'login' | 'register' | 'forgot' | 'reset';
  next?: string;
}

const emailPattern = /^\S+@\S+\.\S+$/;

export function AuthForm({ action, submitLabel, mode, next }: AuthFormProps) {
  const { t, tm } = useI18n();
  const [state, formAction, isPending] = useActionState(action, initialAuthState);
  const [errors, setErrors] = useState<FieldErrors>({});
  const baseId = useId();
  const needsEmail = mode !== 'reset';
  const needsPassword = mode !== 'forgot';
  const needsConfirm = mode === 'register' || mode === 'reset';
  const errorId = (name: FieldName) => `${baseId}-${name}-error`;

  function validate(event: FormEvent<HTMLFormElement>) {
    const form = event.currentTarget;
    const value = (name: FieldName) => String((form.elements.namedItem(name) as HTMLInputElement | null)?.value ?? '');
    const found: FieldErrors = {};
    if (needsEmail && !emailPattern.test(value('email').trim())) found.email = 'msg.auth.invalidEmail';
    if (needsPassword && value('password').length < 8) found.password = 'msg.auth.passwordTooShort';
    if (needsConfirm && value('passwordConfirm') !== value('password')) found.passwordConfirm = 'msg.auth.passwordMismatch';
    setErrors(found);
    const first = (['email', 'password', 'passwordConfirm'] as const).find((name) => found[name]);
    if (first) {
      event.preventDefault();
      (form.elements.namedItem(first) as HTMLInputElement | null)?.focus();
    }
  }

  function fieldProps(name: FieldName) {
    return errors[name] ? { 'aria-invalid': true as const, 'aria-describedby': errorId(name) } : {};
  }

  function fieldError(name: FieldName) {
    const key = errors[name];
    return key ? <span id={errorId(name)} className="auth-field-error">{t(key)}</span> : null;
  }

  return (
    <form className="auth-form" action={formAction} onSubmit={validate} noValidate>
      {next && <input type="hidden" name="next" value={next} />}
      {needsEmail && <><label>{t('auth.email')}<input name="email" type="email" autoComplete="email" disabled={isPending} {...fieldProps('email')} /></label>{fieldError('email')}</>}
      {needsPassword && <><label>{mode === 'reset' ? t('auth.newPassword') : t('auth.password')}<input name="password" type="password" autoComplete={mode === 'login' ? 'current-password' : 'new-password'} disabled={isPending} {...fieldProps('password')} /></label>{fieldError('password')}</>}
      {needsConfirm && <><label>{t('auth.passwordConfirm')}<input name="passwordConfirm" type="password" autoComplete="new-password" disabled={isPending} {...fieldProps('passwordConfirm')} /></label>{fieldError('passwordConfirm')}</>}
      {state.error && <p className="auth-message error" role="alert">{tm(state.error)}</p>}
      {state.success && <p className="auth-message success" role="status">{tm(state.success)}</p>}
      <button className="cta" type="submit" disabled={isPending}><span>{isPending ? t('auth.wait') : submitLabel}</span><i className="icon ph ph-arrow-right" /></button>
    </form>
  );
}
