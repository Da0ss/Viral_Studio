'use client';

import { useActionState } from 'react';
import { unsubscribeFromTips } from '@/actions/onboarding-email';
import { useI18n } from '@/components/locale-provider';

export function UnsubscribeForm({ userId, token }: { userId: string; token: string }) {
  const { t, tm } = useI18n();
  const [state, action, pending] = useActionState(unsubscribeFromTips, {});
  if (state.done) return <p role="status">{t('unsubscribe.done')}</p>;
  return <form action={action} aria-busy={pending}>
    <input type="hidden" name="u" value={userId} />
    <input type="hidden" name="t" value={token} />
    <button type="submit" disabled={pending}>{t('unsubscribe.button')}</button>
    {state.error && <p className="auth-message error" role="alert">{tm(state.error)}</p>}
  </form>;
}
