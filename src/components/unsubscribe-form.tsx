'use client';

import Link from 'next/link';
import { useActionState } from 'react';
import { unsubscribeFromTips } from '@/actions/onboarding-email';
import { useI18n } from '@/components/locale-provider';

export function UnsubscribeForm({ userId, token }: { userId: string; token: string }) {
  const { t, tm } = useI18n();
  const [state, action, pending] = useActionState(unsubscribeFromTips, {});
  if (state.done) return <>
    <p role="status">{t('unsubscribe.done')}</p>
    <div className="page-actions page-actions--compact"><Link className="ghost-button" href="/">{t('common.home')}</Link></div>
  </>;
  return <form action={action} aria-busy={pending}>
    <input type="hidden" name="u" value={userId} />
    <input type="hidden" name="t" value={token} />
    <button className="cta" type="submit" disabled={pending}><span>{t('unsubscribe.button')}</span><i className="icon ph ph-arrow-right" aria-hidden="true" /></button>
    {state.error && <p className="auth-message error" role="alert">{tm(state.error)}</p>}
  </form>;
}
