import Link from 'next/link';
import type { MessageKey } from '@/lib/i18n/messages';
import { approveKaspiRequest, rejectKaspiRequest } from '@/actions/billing';
import { sendOperatorMessage } from '@/actions/billing-chat';
import { RequestForm } from '@/components/billing-admin-view';

export interface AdminThreadRequest { id: string; reference: string; user_email: string | null; plan: string; amount_kzt: number; status: 'pending' | 'approved' | 'rejected';
  created_at: string; decided_at: string | null; decided_by: string | null; needs_info: boolean }
export interface AdminThreadMessage { id: string; author: 'user' | 'operator'; operator: string | null; body: string; has_attachment: boolean; attachment_mime: string | null; created_at: string; attachment_purged?: boolean }

type Translate = (key: MessageKey, vars?: Record<string, string | number>) => string;

/** /admin/billing/requests/[id]: request data, receipt links, the conversation as plain text, reply form and decisions. */
export function BillingAdminRequest({ t, locale, request, messages, failed, notice }: {
  t: Translate; locale: string; request: AdminThreadRequest | null; messages: AdminThreadMessage[]; failed: boolean; notice: 'sent' | 'failed' | 'rateLimited' | null;
}) {
  const format = new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' });
  const kzt = (amount: number) => new Intl.NumberFormat('ru-RU').format(amount);
  const planName = (plan: string) => t(plan === 'studio' ? 'pricing.plan.studio' : 'pricing.plan.pro');
  const statusText = (status: string) => t(status === 'approved' ? 'admin.billing.statusApproved' : status === 'rejected' ? 'admin.billing.statusRejected' : 'admin.billing.statusPending');
  const noticeText = notice === 'sent' ? t('admin.billing.messageSent')
    : notice === 'rateLimited' && request ? t('msg.billing.rateLimited', { reference: request.reference })
    : notice === 'failed' ? t('msg.billing.messageFailed') : null;

  return <main className="page migration-page">
    <small>{t('admin.billing.title')}</small>
    <h1>{request?.reference ?? t('admin.billing.title')}</h1>
    <p><Link className="text-button" href="/admin/billing">{t('admin.billing.backToRequests')}</Link></p>
    {failed && <p className="auth-message error" role="alert">{t('msg.billing.unavailable')}</p>}
    {noticeText && <div className={`billing-notice ${notice === 'sent' ? 'ok' : 'error'}`} role={notice === 'sent' ? 'status' : 'alert'}><p>{noticeText}</p></div>}
    {request && <>
      <div className="migration-list">
        <article>
          <b>{request.reference} · {kzt(request.amount_kzt)} ₸ · {planName(request.plan)}
            {request.needs_info && <span className="billing-badge">{t('admin.billing.needsInfo')}</span>}</b>
          <span>{request.user_email ?? '—'} · {format.format(new Date(request.created_at))}</span>
          <span>{t('admin.billing.requestMeta', { status: statusText(request.status) })}</span>
          {request.decided_at && <span>{t('admin.billing.decidedBy', { operator: request.decided_by ?? '—', date: format.format(new Date(request.decided_at)) })}</span>}
          {request.status === 'pending' && <div className="billing-actions">
            <RequestForm action={approveKaspiRequest} request={request} className="cta" label={t('admin.billing.approve')} checksPlan />
            <RequestForm action={rejectKaspiRequest} request={request} className="ghost-button" label={t('admin.billing.reject')} reasonLabel={t('admin.billing.rejectReason')} />
          </div>}
        </article>
      </div>
      <section className="billing-recent" aria-labelledby="billing-thread-title">
        <h2 id="billing-thread-title">{t('admin.billing.thread')}</h2>
        {!messages.length && !failed && <p role="status">{t('admin.billing.threadEmpty')}</p>}
        <div className="billing-thread">
          {messages.map(message => <div key={message.id} className={`billing-message from-${message.author}`}>
            <header>
              <b>{message.author === 'user' ? t('admin.billing.fromUser') : t('admin.billing.fromOperator', { operator: message.operator ?? '' })}</b>
              <time dateTime={message.created_at}>{format.format(new Date(message.created_at))}</time>
            </header>
            {message.body && <p>{message.body}</p>}
            {message.attachment_purged && <p className="billing-receipt-purged">{t('billing.receiptPurged')}</p>}
            {message.has_attachment && <a href={`/admin/billing/receipt/${message.id}`} target="_blank" rel="noopener noreferrer">{t('admin.billing.attachment', { type: message.attachment_mime ?? '' })} · {t('admin.billing.receiptOpen')}</a>}
          </div>)}
        </div>
        <form className="billing-reply" action={sendOperatorMessage}>
          <input type="hidden" name="requestId" value={request.id} />
          <label>{t('admin.billing.replyLabel')}
            <textarea name="body" rows={4} maxLength={2000} required />
          </label>
          {request.status === 'pending' && <label className="check"><input type="checkbox" name="askInfo" />{t('admin.billing.askInfo')}</label>}
          <div className="billing-actions"><button className="ghost-button" type="submit">{t('admin.billing.send')}</button></div>
        </form>
      </section>
    </>}
  </main>;
}
