'use client';

import { useActionState } from 'react';
import { sendOnboardingReminders } from '@/actions/onboarding-email';
import { useI18n } from '@/components/locale-provider';

export function OnboardingEmailForm({ count, enabled }: { count: number; enabled: boolean }) {
  const { t, tm } = useI18n();
  const [state, action, pending] = useActionState(sendOnboardingReminders, {});
  return <form action={action} aria-busy={pending}>
    <label>
      <input type="checkbox" name="confirm" value="yes" required disabled={!enabled || pending} />
      {' '}{t('admin.onboarding.confirm')}
    </label>
    <button className="cta" type="submit" disabled={!enabled || pending}>{pending ? t('admin.onboarding.sending') : t('admin.onboarding.send', { count })}</button>
    {state.sent !== undefined && <p role="status">{t('admin.onboarding.sent', { sent: state.sent, failed: state.failed ?? 0 })}</p>}
    {state.error && <p className="auth-message error" role="alert">{tm(state.error)}</p>}
  </form>;
}
