'use client';

import Link from 'next/link';
import type { Route } from 'next';
import { useActionState, useEffect, useId, useRef, useState, type InputHTMLAttributes } from 'react';
import { initialAuthState, type AuthState } from '@/lib/auth/types';
import { useI18n } from '@/components/locale-provider';
import { trackEvent } from '@/lib/analytics-events';
import { CodeCells, type CodeCellsStatus } from '@/components/code-cells';
import { EMAIL_CODE_LENGTH, isInternalPath } from '@/lib/auth/code';
import { navigateTo } from '@/lib/navigate';

type AuthAction = (state: AuthState, formData: FormData) => Promise<AuthState>;

interface AuthFormProps {
  action: AuthAction;
  submitLabel: string;
  mode: 'login' | 'register' | 'reset' | 'change';
  next?: string;
  /** Password forms only: the user has a verified TOTP factor and an aal1 session, so the authenticator code is required. */
  requireTotp?: boolean;
  /** Sign-up only: sends the confirmation email again from the code dialog. */
  resendAction?: AuthAction;
  /** Sign-up only: verifies the code from the confirmation email; it opens in a dialog over the page. */
  verifyAction?: AuthAction;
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

export function AuthForm({ action, submitLabel, mode, next, requireTotp = false, resendAction, verifyAction }: AuthFormProps) {
  const { t, tm } = useI18n();
  const [state, formAction, isPending] = useActionState(action, initialAuthState);
  const isNewPassword = mode === 'reset' || mode === 'change';
  // Sign-up with email confirmation returns a message instead of a redirect, so track it here.
  const signedUp = mode === 'register' && Boolean(state.success);
  useEffect(() => { if (signedUp) trackEvent('sign_up', { method: 'email' }); }, [signedUp]);
  const loginHref = (next ? `/login?${new URLSearchParams({ next })}` : '/login') as Route;
  // Controlled: React resets uncontrolled fields after each form action, which would erase what the user typed.
  const [email, setEmail] = useState('');
  const [currentPassword, setCurrentPassword] = useState('');
  const [password, setPassword] = useState('');
  // The code dialog opens for each sign-up answer that asks for a code; closing it hides it until the next answer.
  const needsCode = Boolean(verifyAction && resendAction && state.code === 'confirm_email' && state.email);
  const [closedFor, setClosedFor] = useState<AuthState | null>(null);
  const dialogOpen = needsCode && closedFor !== state;
  return (
    <>
    <form className="auth-form" action={formAction}>
      {next && <input type="hidden" name="next" value={next} />}
      {!isNewPassword && <label>{t('auth.email')}<input name="email" type="email" autoComplete="email" required disabled={isPending} value={email} onChange={(event) => setEmail(event.target.value)} /></label>}
      {mode === 'change' && <PasswordField label={t('auth.currentPassword')} name="currentPassword" autoComplete="current-password" required disabled={isPending} value={currentPassword} onChange={(event) => setCurrentPassword(event.target.value)} />}
      <PasswordField label={isNewPassword ? t('auth.newPassword') : t('auth.password')} name="password" minLength={8} autoComplete={isNewPassword || mode === 'register' ? 'new-password' : 'current-password'} required disabled={isPending} value={password} onChange={(event) => setPassword(event.target.value)} />
      {isNewPassword && requireTotp && <label>{t('auth.mfaCode')}<input name="totp" type="text" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" maxLength={6} required disabled={isPending} /></label>}
      {state.error && <p className="auth-message error" role="alert">{tm(state.error)}</p>}
      {state.code === 'account_exists' && (
        <div className="page-actions auth-actions">
          <Link className="cta" href={loginHref}><span>{t('auth.login.submit')}</span><i className="icon ph ph-arrow-right" aria-hidden="true" /></Link>
          <Link className="ghost-button" href="/forgot-password">{t('auth.resetPassword')}</Link>
        </div>
      )}
      {state.code === 'invalid_credentials' && <Link className="text-button" href="/forgot-password">{t('auth.forgotPassword')}</Link>}
      {state.success && !(resendAction && state.code === 'confirm_email') && <p className="auth-message success" role="status">{tm(state.success)}</p>}
      {needsCode && !dialogOpen && <button className="text-button" type="button" onClick={() => setClosedFor(null)}>{t('auth.confirm.reopen')}</button>}
      <button className="cta" type="submit" disabled={isPending}><span>{isPending ? t('auth.wait') : submitLabel}</span><i className="icon ph ph-arrow-right" /></button>
    </form>
    {/* Outside the sign-up form: forms cannot nest. It uses the email that the sign-up returned, not the field's current text. */}
    {dialogOpen && verifyAction && resendAction && <CodeDialog key={state.email} eyebrow={t('auth.confirm.eyebrow')} title={t('auth.confirm.title')} text={t('auth.confirm.text', { email: state.email ?? '' })} email={state.email ?? ''} next={next} verifyAction={verifyAction} resendAction={resendAction} onClose={() => setClosedFor(state)} />}
    {!verifyAction && resendAction && state.code === 'confirm_email' && state.success && <ResendConfirmationForm key={state.email} action={resendAction} email={state.email ?? ''} next={next} message={state.success} />}
    </>
  );
}

interface CodeDialogProps { eyebrow: string; title: string; text: string; email: string; next?: string; verifyAction: AuthAction; resendAction: AuthAction; onClose: () => void; /** The send's own answer, shown as status until a resend replaces it. */ message?: string }
type VerifyState = AuthState & { attempt?: number };

/**
 * Step 2 of sign-up and of password reset: a modal over the page asks for the emailed code, one cell per digit.
 * The last digit sends the code. A verified code turns the cells green, then opens the next page
 * (sign-up: into the app; reset: the new-password page). A wrong one turns them red. The resend button waits 60 seconds.
 */
export function CodeDialog({ eyebrow, title, text, email, next, verifyAction, resendAction, onClose, message }: CodeDialogProps) {
  const { t, tm } = useI18n();
  const titleId = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const form = useRef<HTMLFormElement>(null);
  const input = useRef<HTMLInputElement>(null);
  // `attempt` counts answers, so a second wrong code shakes the cells again.
  const [state, formAction, isPending] = useActionState(async (previous: VerifyState, formData: FormData): Promise<VerifyState> => ({ ...(await verifyAction(previous, formData)), attempt: (previous.attempt ?? 0) + 1 }), {} as VerifyState);
  // Controlled: React resets uncontrolled fields after each form action, which would erase a mistyped code.
  const [code, setCode] = useState('');
  // The red state ends with the first change to the wrong code.
  const [editedAfter, setEditedAfter] = useState<VerifyState | null>(null);
  const verifiedPath = isInternalPath(state.redirectTo) ? state.redirectTo : undefined;
  const showError = Boolean(state.error) && editedAfter !== state && !isPending;
  const status: CodeCellsStatus = verifiedPath ? 'success' : isPending ? 'checking' : showError ? 'error' : 'idle';
  const statusText = verifiedPath ? tm(state.success ?? 'msg.auth.codeVerified') : showError && state.error ? (state.error === 'msg.auth.codeInvalid' ? t('auth.otp.wrong') : tm(state.error)) : undefined;
  useEffect(() => {
    const element = dialog.current; const trigger = document.activeElement as HTMLElement | null;
    // jsdom has no showModal; the open attribute is the fallback there.
    if (element && typeof element.showModal === 'function' && !element.open) element.showModal(); else element?.setAttribute('open', '');
    return () => { element?.close?.(); if (trigger?.isConnected) trigger.focus(); };
  }, []);
  // After a wrong code, select it whole, so the next digit typed or pasted starts a new code.
  useEffect(() => { if (showError) { input.current?.focus(); input.current?.select(); } }, [showError, state]);
  // Let the green cells show, then open the next page with a full load, so it reads the new auth cookies.
  useEffect(() => {
    if (!verifiedPath) return;
    const reduceMotion = typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const id = setTimeout(() => navigateTo(verifiedPath), reduceMotion ? 300 : 900);
    return () => clearTimeout(id);
  }, [verifiedPath]);
  const busy = isPending || Boolean(verifiedPath);
  // A click on the dialog element itself (not its content) is a click on the backdrop.
  return (
    <dialog ref={dialog} className="project-modal signup-code-dialog" aria-labelledby={titleId}
      onCancel={(event) => { event.preventDefault(); onClose(); }} onClick={(event) => { if (event.target === event.currentTarget) onClose(); }}>
      <div className="signup-code-dialog__body">
        <small className="signup-code-dialog__eyebrow">{eyebrow}</small>
        <h2 id={titleId}>{title}</h2>
        <p>{text}</p>
        <form ref={form} className="auth-form" action={formAction}>
          <input type="hidden" name="email" value={email} />
          {next && <input type="hidden" name="next" value={next} />}
          <CodeCells inputRef={input} value={code} length={EMAIL_CODE_LENGTH} status={status} statusText={statusText} attempt={state.attempt}
            label={t('auth.code')} hint={t('auth.otp.hint')} autoFocus disabled={Boolean(verifiedPath)}
            onChange={(digits) => { setCode(digits); if (state.error) setEditedAfter(state); }}
            // Submit after React has put the cleaned digits into the input, not the raw paste.
            onComplete={() => { if (!busy) setTimeout(() => form.current?.requestSubmit(), 0); }} />
          <button className="cta" type="submit" disabled={busy}><span>{isPending ? t('auth.wait') : t('auth.verifyCode')}</span><i className="icon ph ph-arrow-right" aria-hidden="true" /></button>
        </form>
        <ResendConfirmationForm action={resendAction} email={email} next={next} message={message} />
        <button className="text-button signup-code-dialog__close" type="button" onClick={onClose}>{t('auth.confirm.close')}</button>
      </div>
    </dialog>
  );
}

const RESEND_COOLDOWN_SECONDS = 60;
type ResendState = AuthState & { sentAt?: number };

/** "Check your email" with a resend button that waits 60 seconds between sends, so the client stays under the provider's email limit. */
export function ResendConfirmationForm({ action, email, next, message }: { action: AuthAction; email: string; next?: string; message?: string }) {
  const { t, tm } = useI18n();
  // Each finished attempt, sent or refused, starts the wait again: `sentAt` is stamped inside the action, not during render.
  const [state, resendAction, isSending] = useActionState(async (previous: ResendState, formData: FormData): Promise<ResendState> => ({ ...(await action(previous, formData)), sentAt: Date.now() }), {} as ResendState);
  const [shownAt] = useState(() => Date.now());
  const [now, setNow] = useState(() => Date.now());
  // `now` can lag up to one tick behind a fresh `sentAt`, so the count is capped at the full wait.
  const secondsLeft = Math.min(RESEND_COOLDOWN_SECONDS, Math.max(0, Math.ceil(((state.sentAt ?? shownAt) + RESEND_COOLDOWN_SECONDS * 1000 - now) / 1000)));
  const waiting = secondsLeft > 0;
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);
  return (
    <form className="auth-form auth-resend" action={resendAction}>
      <input type="hidden" name="email" value={email} />
      {next && <input type="hidden" name="next" value={next} />}
      {(state.success ?? message) && <p className="auth-message success" role="status">{tm(state.success ?? message ?? '')}</p>}
      {state.error && <p className="auth-message error" role="alert">{tm(state.error)}</p>}
      <p className="auth-message">{t('auth.checkSpam')}</p>
      <button className="ghost-button" type="submit" disabled={isSending || waiting}>{isSending ? t('auth.wait') : waiting ? t('auth.resendEmailIn', { seconds: secondsLeft }) : t('auth.resendCode')}</button>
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
  if (withEmail) return <EmailCodeDialogForm sendCode={sendCode} verifyCode={verifyCode} />;
  return <InlineEmailCodeForm sendCode={sendCode} verifyCode={verifyCode} />;
}

type SentState = AuthState & { sentTo?: string };

/** Forgot password: the user types the email, and the code is asked for in a dialog over the page. */
function EmailCodeDialogForm({ sendCode, verifyCode }: Omit<EmailCodeFormProps, 'withEmail'>) {
  const { t, tm } = useI18n();
  const [state, sendAction, isSending] = useActionState(async (previous: SentState, formData: FormData): Promise<SentState> => {
    const result = await sendCode(previous, formData);
    return { ...result, sentTo: result.success ? String(formData.get('email') || '').trim() : undefined };
  }, {} as SentState);
  // Controlled: React resets uncontrolled fields after each form action, which would erase the email.
  const [email, setEmail] = useState('');
  const [closedFor, setClosedFor] = useState<SentState | null>(null);
  const sentTo = state.sentTo;
  const dialogOpen = Boolean(sentTo) && closedFor !== state;
  return (
    <>
    <form className="auth-form" action={sendAction}>
      <label>{t('auth.email')}<input name="email" type="email" autoComplete="email" required disabled={isSending} value={email} onChange={(event) => setEmail(event.target.value)} /></label>
      {state.error && <p className="auth-message error" role="alert">{tm(state.error)}</p>}
      {sentTo && !dialogOpen && <button className="text-button" type="button" onClick={() => setClosedFor(null)}>{t('auth.confirm.reopen')}</button>}
      <button className="cta" type="submit" disabled={isSending}><span>{isSending ? t('auth.wait') : t('auth.sendCode')}</span><i className="icon ph ph-arrow-right" aria-hidden="true" /></button>
    </form>
    {dialogOpen && sentTo && <CodeDialog key={sentTo} eyebrow={t('auth.resetCode.eyebrow')} title={t('auth.resetCode.title')} text={t('auth.resetCode.text', { email: sentTo })} message={state.success} email={sentTo} verifyAction={verifyCode} resendAction={sendCode} onClose={() => setClosedFor(state)} />}
    </>
  );
}

/** Profile password change: the server uses the signed-in user's email, and the code field opens in place. */
function InlineEmailCodeForm({ sendCode, verifyCode }: Omit<EmailCodeFormProps, 'withEmail'>) {
  const { t, tm } = useI18n();
  // `sent` stays true after the first successful send, so a failed resend keeps the code input.
  const [codeState, sendAction, isSending] = useActionState(async (previous: CodeState, formData: FormData): Promise<CodeState> => {
    const result = await sendCode(previous, formData);
    return { ...result, sent: previous.sent || Boolean(result.success) };
  }, {} as CodeState);
  const [state, verifyAction, isVerifying] = useActionState(verifyCode, initialAuthState);
  const busy = isSending || isVerifying;
  return (
    <form className="auth-form" action={codeState.sent ? verifyAction : sendAction}>
      {codeState.sent && <label>{t('auth.code')}<input name="code" type="text" inputMode="numeric" autoComplete="one-time-code" required disabled={busy} /></label>}
      {codeState.error && <p className="auth-message error" role="alert">{tm(codeState.error)}</p>}
      {codeState.success && <p className="auth-message success" role="status">{tm(codeState.success)}</p>}
      {state.error && <p className="auth-message error" role="alert">{tm(state.error)}</p>}
      <button className="cta" type="submit" disabled={busy}><span>{busy ? t('auth.wait') : codeState.sent ? t('auth.verifyCode') : t('auth.sendCode')}</span><i className="icon ph ph-arrow-right" /></button>
      {codeState.sent && <button className="text-button" type="submit" formAction={sendAction} formNoValidate disabled={busy}>{t('auth.resendCode')}</button>}
    </form>
  );
}
