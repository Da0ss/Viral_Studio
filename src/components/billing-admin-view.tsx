import Link from 'next/link';
import type { Route } from 'next';
import type { MessageKey } from '@/lib/i18n/messages';
import type { BillingNoticeKind } from '@/lib/billing-notice';
import { approveKaspiRequest, rejectKaspiRequest, undoKaspiDecision } from '@/actions/billing';

export interface PendingRequest { id: string; reference: string; user_email: string | null; plan: string; amount_kzt: number; created_at: string;
  receipt_count: number; last_receipt_id: string | null; last_comment: string | null; purged_count?: number }
/** A Kaspi decision, or a subscription granted by hand: then `reference` is null and it cannot be undone. */
export interface Decision extends Omit<PendingRequest, 'reference' | 'created_at' | 'receipt_count' | 'last_receipt_id' | 'last_comment' | 'purged_count'> {
  reference: string | null; status: 'approved' | 'rejected'; decided_at: string; decided_by: string | null; period_end: string | null; can_undo: boolean;
}

export interface InboxItem { id: string; reference: string; user_email: string | null; plan: string; amount_kzt: number; status: 'pending' | 'approved' | 'rejected';
  needs_info: boolean; unread_count: number; last_user_message_at: string | null; last_message_at: string | null }

export interface SubscriptionConflict {
  id: string; user_id: string; user_email: string | null; existing_provider: 'stripe' | 'kaspi'; existing_subscription_id: string;
  incoming_subscription_id: string; incoming_plan: string; incoming_status: string; created_at: string; resolved_at: string | null;
}

type Translate = (key: MessageKey, vars?: Record<string, string | number>) => string;

/** One operator button as a form. `reasonLabel` adds the optional rejection reason that the user will see. */
/** With `checksPlan`, the form also sends the plan and amount shown, so approval stops if the user changed them meanwhile. */
export function RequestForm({ action, request, className, label, reasonLabel, checksPlan = false }: {
  action: (form: FormData) => Promise<void>; request: { id: string; reference: string; plan?: string; amount_kzt?: number }; className: string; label: string; reasonLabel?: string; checksPlan?: boolean;
}) {
  return <form action={action}>
    <input type="hidden" name="requestId" value={request.id} />
    <input type="hidden" name="reference" value={request.reference} />
    {checksPlan && request.plan && request.amount_kzt !== undefined && <>
      <input type="hidden" name="plan" value={request.plan} />
      <input type="hidden" name="amountKzt" value={request.amount_kzt} />
    </>}
    {reasonLabel && <label className="billing-reject-reason">{reasonLabel}
      <textarea name="reason" rows={2} maxLength={500} />
    </label>}
    <button className={className} type="submit">{className === 'cta' ? <span>{label}</span> : label}</button>
  </form>;
}

/** /admin/billing: pending Kaspi requests, the result notice with undo, and recent decisions. */
export function BillingAdminView({ t, locale, inbox, inboxFailed, requests, decisions, error, recentFailed, conflicts, conflictsFailed, notice }: {
  t: Translate; locale: string; inbox: InboxItem[]; inboxFailed: boolean; requests: PendingRequest[]; decisions: Decision[]; error: boolean; recentFailed: boolean; conflicts: SubscriptionConflict[]; conflictsFailed: boolean;
  notice: { kind: BillingNoticeKind; reference: string } | null;
}) {
  const format = new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' });
  const day = new Intl.DateTimeFormat(locale, { dateStyle: 'long' });
  const kzt = (amount: number) => new Intl.NumberFormat('ru-RU').format(amount);
  const planName = (plan: string) => t(plan === 'studio' ? 'pricing.plan.studio' : 'pricing.plan.pro');

  const noticeDecision = notice && decisions.find(decision => decision.reference === notice.reference);
  const noticeText = !notice ? null
    : notice.kind === 'approved' ? (noticeDecision?.period_end
      ? t('admin.billing.approved', { reference: notice.reference, plan: planName(noticeDecision.plan), date: day.format(new Date(noticeDecision.period_end)) })
      : t('admin.billing.approvedShort', { reference: notice.reference }))
    : notice.kind === 'rejected' ? t('admin.billing.rejected', { reference: notice.reference })
    : notice.kind === 'undone' ? t('admin.billing.undone', { reference: notice.reference })
    : notice.kind === 'undoBlocked' ? t('msg.billing.undoBlocked', { reference: notice.reference })
    : notice.kind === 'cardActive' ? t('msg.billing.cardActive', { reference: notice.reference })
    : notice.kind === 'rateLimited' ? t('msg.billing.rateLimited', { reference: notice.reference })
    : notice.kind === 'reasonTooLong' ? t('msg.billing.rejectReasonBad', { reference: notice.reference })
    : notice.kind === 'planChanged' ? t('msg.billing.planChanged', { reference: notice.reference })
    : t('msg.billing.decisionFailed', { reference: notice.reference });
  const noticeOk = notice && ['approved', 'rejected', 'undone'].includes(notice.kind);
  const noticeUndo = notice && (notice.kind === 'approved' || notice.kind === 'rejected') && noticeDecision?.can_undo ? noticeDecision : null;

  return <main className="page migration-page">
    <small>{t('admin.billing.title')}</small>
    <h1>{t('admin.billing.title')}</h1>
    <p className="subtitle">{t('admin.billing.subtitle')}</p>
    <p className="metrics-links agency-links"><Link className="text-button" href={'/admin/metrics' as Route}>{t('admin.metrics.toMetrics')}</Link>
      <Link className="text-button" href={'/admin/clients' as Route}>{t('admin.agency.toClients')}</Link></p>
    {notice && noticeText && <div className={`billing-notice ${noticeOk ? 'ok' : 'error'}`} role={noticeOk ? 'status' : 'alert'}>
      <p>{noticeText}</p>
      <div>
        {noticeUndo && <RequestForm action={undoKaspiDecision} request={{ ...noticeUndo, reference: notice.reference }} className="ghost-button" label={t('admin.billing.undo')} />}
        <Link className="text-button" href="/admin/billing">{t('admin.billing.dismiss')}</Link>
      </div>
    </div>}
    <section className="billing-recent" aria-labelledby="billing-inbox-title">
      <h2 id="billing-inbox-title">{t('admin.billing.inbox')}</h2>
      <p className="subtitle">{t('admin.billing.inboxHint')}</p>
      {inboxFailed && <p className="auth-message error" role="alert">{t('msg.billing.unavailable')}</p>}
      {!inboxFailed && !inbox.length && <p role="status">{t('admin.billing.inboxEmpty')}</p>}
      <div className="migration-list">
        {inbox.map(item => <article key={item.id}>
          <b>{item.reference} · {kzt(item.amount_kzt)} ₸ · {planName(item.plan)}
            {item.unread_count > 0 && <span className="billing-badge unread">{t('admin.billing.unreadBadge', { count: item.unread_count })}</span>}
            {item.needs_info && <span className="billing-badge">{t('admin.billing.needsInfo')}</span>}
          </b>
          <span>{item.user_email ?? '—'} · {t(item.status === 'approved' ? 'admin.billing.statusApproved' : item.status === 'rejected' ? 'admin.billing.statusRejected' : 'admin.billing.statusPending')}
            {(item.last_user_message_at ?? item.last_message_at) ? ` · ${format.format(new Date((item.last_user_message_at ?? item.last_message_at)!))}` : ''}</span>
          <Link className="text-button" href={`/admin/billing/requests/${item.id}` as Route}>{t('admin.billing.openRequest')}</Link>
        </article>)}
      </div>
    </section>
    {error && <p className="auth-message error" role="alert">{t('msg.billing.unavailable')}</p>}
    {!error && !requests.length && <p role="status">{t('admin.billing.empty')}</p>}
    <div className="migration-list">
      {requests.map(request => <article key={request.id}>
        <b>{request.reference} · {kzt(request.amount_kzt)} ₸ · {planName(request.plan)}</b>
        <span>{request.user_email ?? '—'} · {format.format(new Date(request.created_at))}</span>
        <span className="billing-receipt">
          {request.last_receipt_id
            ? <>{t('admin.billing.receiptCount', { count: request.receipt_count })} · <a href={`/admin/billing/receipt/${request.last_receipt_id}`} target="_blank" rel="noopener noreferrer">{t('admin.billing.receiptOpen')}</a></>
            : request.purged_count ? t('billing.receiptPurged') : t('admin.billing.receiptNone')}
        </span>
        {request.last_comment && <span>{t('admin.billing.receiptComment')}: {request.last_comment}</span>}
        <Link className="text-button" href={`/admin/billing/requests/${request.id}` as Route}>{t('admin.billing.openRequest')}</Link>
        <div className="billing-actions">
          <RequestForm action={approveKaspiRequest} request={request} className="cta" label={t('admin.billing.approve')} checksPlan />
          <RequestForm action={rejectKaspiRequest} request={request} className="ghost-button" label={t('admin.billing.reject')} reasonLabel={t('admin.billing.rejectReason')} />
        </div>
      </article>)}
    </div>
    {(decisions.length > 0 || recentFailed) && <section className="billing-recent" aria-labelledby="billing-recent-title">
      <h2 id="billing-recent-title">{t('admin.billing.recent')}</h2>
      {recentFailed && <p className="auth-message error" role="alert">{t('msg.billing.unavailable')}</p>}
      <div className="migration-list">
        {decisions.map(decision => <article key={decision.id}>
          <b>{decision.reference ? `${decision.reference} · ` : ''}{kzt(decision.amount_kzt)} ₸ · {planName(decision.plan)} · {t(decision.status === 'approved' ? 'admin.billing.statusApproved' : 'admin.billing.statusRejected')}</b>
          <span>{decision.user_email ?? '—'} · {format.format(new Date(decision.decided_at))}{decision.period_end ? ` · ${t('admin.billing.until', { date: day.format(new Date(decision.period_end)) })}` : ''}</span>
          {decision.can_undo && decision.reference && <div className="billing-actions">
            <RequestForm action={undoKaspiDecision} request={{ ...decision, reference: decision.reference }} className="ghost-button" label={t('admin.billing.undo')} />
          </div>}
        </article>)}
      </div>
    </section>}
    <section className="billing-recent" aria-labelledby="billing-conflicts-title">
      <h2 id="billing-conflicts-title">{t('admin.billing.conflicts')}</h2>
      <p className="subtitle">{t('admin.billing.conflictsHint')}</p>
      {conflictsFailed && <p className="auth-message error" role="alert">{t('msg.billing.unavailable')}</p>}
      {!conflictsFailed && !conflicts.length && <p role="status">{t('admin.billing.conflictsEmpty')}</p>}
      <div className="migration-list">
        {conflicts.map(conflict => <article key={conflict.id}>
          <b>{conflict.user_email ?? conflict.user_id}</b>
          <span>{t('admin.billing.conflictExisting')}: {conflict.existing_provider} {conflict.existing_subscription_id}</span>
          <span>{t('admin.billing.conflictIncoming')}: {conflict.incoming_subscription_id} · {conflict.incoming_plan} · {conflict.incoming_status}</span>
          <span>{format.format(new Date(conflict.created_at))}</span>
        </article>)}
      </div>
    </section>
  </main>;
}
