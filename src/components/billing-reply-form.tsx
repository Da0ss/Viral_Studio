'use client';

import { useActionState, useEffect, useRef } from 'react';
import { useI18n } from '@/components/locale-provider';
import { sendUserMessage, type MessageActionState } from '@/actions/billing-chat';
import { isMessageKey } from '@/lib/i18n/messages';

/** The user writes to support on one of their requests. The thread above refreshes through revalidation. */
export function BillingReplyForm({ requestId }: { requestId: string }) {
  const { t, tm } = useI18n();
  const [state, action, pending] = useActionState<MessageActionState, FormData>(sendUserMessage, {});
  const form = useRef<HTMLFormElement>(null);
  useEffect(() => { if (state.ok) form.current?.reset(); }, [state]);
  const error = state.error ? tm(isMessageKey(state.error) ? state.error : 'msg.billing.messageFailed') : null;
  return <form ref={form} className="billing-reply" action={action}>
    <input type="hidden" name="requestId" value={requestId} />
    <label>{t('billing.requests.replyLabel')}
      <textarea name="body" rows={4} maxLength={2000} required />
    </label>
    <div className="billing-actions"><button className="ghost-button" type="submit" disabled={pending}>{pending ? t('billing.requests.sending') : t('billing.requests.send')}</button></div>
    {state.ok && !error && <p className="auth-message success" role="status">{t('billing.requests.sent')}</p>}
    {error && <p className="auth-message error" role="alert">{error}</p>}
  </form>;
}
