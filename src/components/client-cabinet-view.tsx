import Link from 'next/link';
import type { Route } from 'next';
import type { MessageKey } from '@/lib/i18n/messages';
import { requestVideoRevision } from '@/actions/agency-client';
import { canRequestRevision, noClientStatus, type CabinetNotice, type ClientDeal, type ClientDealDetail, type ClientStatus } from '@/lib/agency-client';
import { CabinetRequest } from '@/components/cabinet-request';
import type { AgencyDeliverable, DealStatus } from '@/lib/agency';
import { PendingButton } from '@/components/pending-button';

type Translate = (key: MessageKey, vars?: Record<string, string | number>) => string;
export type CabinetState = 'ok' | 'notReady' | 'failed';

function formats(locale: string) {
  const int = new Intl.NumberFormat(locale);
  const kzt = (n: number) => `${new Intl.NumberFormat(locale, { maximumFractionDigits: 0 }).format(n)} ₸`;
  const dateFormat = new Intl.DateTimeFormat(locale, { day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'UTC' });
  const date = (iso: string) => dateFormat.format(new Date(`${iso.slice(0, 10)}T00:00:00Z`));
  const timeFormat = new Intl.DateTimeFormat(locale, { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Almaty' });
  const time = (iso: string) => (Number.isNaN(Date.parse(iso)) ? '' : timeFormat.format(new Date(iso)));
  return { int, kzt, date, time };
}

const statusKey = (status: DealStatus): MessageKey => `cabinet.status.${status}`;

function Notice({ t, notice }: { t: Translate; notice: CabinetNotice | null }) {
  if (!notice) return null;
  const ok = notice === 'revision' || notice === 'requested' || notice === 'ordered' || notice === 'withdrawn';
  return <div className={`billing-notice ${ok ? 'ok' : 'error'}`} role={ok ? 'status' : 'alert'}><p>{t(`cabinet.notice.${notice}`)}</p></div>;
}

/** /cabinet: the client's deals with PopLab and the request form for a new package. */
export function CabinetListView({ t, locale, state, deals, notice, status = noClientStatus }: {
  t: Translate; locale: string; state: CabinetState; deals: ClientDeal[]; notice: CabinetNotice | null; status?: ClientStatus;
}) {
  const { int, kzt, date } = formats(locale);
  return <main className="page migration-page admin-metrics admin-agency client-cabinet">
    <small>{t('cabinet.eyebrow')}</small>
    <h1>{t('cabinet.title')}</h1>
    <p className="subtitle">{t('cabinet.subtitle')}</p>
    <Notice t={t} notice={notice} />
    {state !== 'ok' ? <div className="billing-notice error" role="alert"><p>{t(state === 'notReady' ? 'cabinet.notReady' : 'cabinet.loadFailed')}</p></div>
      : deals.length === 0 ? <section className="metrics-section">
        <p className="metrics-note">{t('cabinet.empty')}</p>
      </section>
      : <section className="metrics-section">
        <ul className="agency-deals">{deals.map(deal => <li key={deal.id}>
          <Link href={`/cabinet/${deal.id}` as Route} className="agency-deal">
            <span className="agency-deal-head">
              <strong>{t('cabinet.dealTitle', { name: deal.packageName })}</strong>
              <span className={`agency-badge agency-badge-${deal.status}`}>{t(statusKey(deal.status))}</span>
              {deal.videosRevisions > 0 && <span className="agency-badge agency-badge-video-revisions">{t('cabinet.row.revisions', { count: int.format(deal.videosRevisions) })}</span>}
            </span>
            <span className="agency-deal-meta">
              {deal.organizationName && <span>{deal.organizationName}</span>}
              <span>{t('cabinet.row.created', { date: date(deal.createdAt) })}</span>
              {deal.deadline && <span>{t('cabinet.row.deadline', { date: date(deal.deadline) })}</span>}
              {deal.budgetKzt > 0 && <span>{t('cabinet.row.paid', { paid: kzt(deal.paidKzt), budget: kzt(deal.budgetKzt) })}</span>}
              {deal.videosAgreed > 0 && <span>{t('cabinet.row.videos', { done: int.format(deal.videosDelivered), agreed: int.format(deal.videosAgreed) })}</span>}
            </span>
          </Link>
        </li>)}</ul>
      </section>}
    {state === 'ok' && <CabinetRequest t={t} locale={locale} status={status} />}
  </main>;
}

function VideoItem({ t, locale, deal, video }: { t: Translate; locale: string; deal: ClientDealDetail; video: AgencyDeliverable }) {
  const { int, date, time } = formats(locale);
  const open = canRequestRevision(deal, video);
  return <li className="cabinet-video">
    <div className="cabinet-video-head">
      <strong>{video.title}</strong>
      <small>
        <span className={`agency-badge agency-badge-video-${video.status}`}>{t(`cabinet.video.status.${video.status}`)}</span>
        {video.revisions > 0 && ` ${t('cabinet.video.revisions', { count: int.format(video.revisions) })}`}
        {video.deadline && ` · ${t('cabinet.row.deadline', { date: date(video.deadline) })}`}
      </small>
    </div>
    {video.videoUrl
      ? <a className="ghost-button cabinet-video-link" href={video.videoUrl} target="_blank" rel="noopener noreferrer nofollow">{t('cabinet.video.open')}</a>
      : <p className="metrics-note">{t('cabinet.video.noLink')}</p>}
    {video.notes.length > 0 && <ol className="cabinet-notes" aria-label={t('cabinet.video.comments')}>
      {video.notes.map(note => <li key={note.id} className={`cabinet-note cabinet-note-${note.authorKind}`}>
        <small>{t(note.authorKind === 'client' ? 'cabinet.note.client' : 'cabinet.note.team')}{note.createdAt ? ` · ${time(note.createdAt)}` : ''}</small>
        <p>{note.body}</p>
      </li>)}
    </ol>}
    {open && <form className="cabinet-revision" action={requestVideoRevision}>
      <input type="hidden" name="dealId" value={deal.id} /><input type="hidden" name="deliverableId" value={video.id} />
      <label>{t('cabinet.revision.label')}<textarea name="comment" required maxLength={2000} rows={3} placeholder={t('cabinet.revision.placeholder')} /></label>
      <PendingButton className="ghost-button">{t(video.status === 'revisions' ? 'cabinet.revision.more' : 'cabinet.revision.submit')}</PendingButton>
    </form>}
  </li>;
}

/** /cabinet/[id]: one deal with its payments and videos, and the revision form under each video. */
export function CabinetDealView({ t, locale, deal, notice }: { t: Translate; locale: string; deal: ClientDealDetail; notice: CabinetNotice | null }) {
  const { int, kzt, date } = formats(locale);
  const left = Math.max(deal.budgetKzt - deal.paidKzt, 0);
  return <main className="page migration-page admin-metrics admin-agency client-cabinet">
    <small>{t('cabinet.eyebrow')}</small>
    <h1>{t('cabinet.dealTitle', { name: deal.packageName })}</h1>
    <p className="subtitle">
      <span className={`agency-badge agency-badge-${deal.status}`}>{t(statusKey(deal.status))}</span>
      {' '}{deal.organizationName ?? ''}{deal.deadline ? ` · ${t('cabinet.row.deadline', { date: date(deal.deadline) })}` : ''}
    </p>
    <p className="metrics-links"><Link className="text-button" href={'/cabinet' as Route}>{t('cabinet.toList')}</Link></p>
    <Notice t={t} notice={notice} />

    {deal.status === 'negotiation' && <section className="metrics-section">
      <p className="metrics-note">{t('cabinet.negotiation')}</p>
    </section>}
    {deal.status === 'cancelled' && <section className="metrics-section">
      <p className="metrics-note">{t('cabinet.cancelledNote')}</p>
      <p><Link className="ghost-button" href={'/cabinet#start-request' as Route}>{t('cabinet.newRequest')}</Link></p>
    </section>}

    {(deal.budgetKzt > 0 || deal.videosAgreed > 0) && <section className="metrics-cards" aria-label={t('cabinet.dealTitle', { name: deal.packageName })}>
      {deal.budgetKzt > 0 && <article className="metrics-card"><h2>{t('cabinet.card.budget')}</h2><strong>{kzt(deal.budgetKzt)}</strong></article>}
      {deal.budgetKzt > 0 && <article className="metrics-card"><h2>{t('cabinet.card.paid')}</h2><strong>{kzt(deal.paidKzt)}</strong>
        <p>{t('cabinet.card.left', { amount: kzt(left) })}</p></article>}
      {deal.videosAgreed > 0 && <article className="metrics-card"><h2>{t('cabinet.card.videos')}</h2>
        <strong>{t('cabinet.card.videosValue', { done: int.format(deal.videosDelivered), agreed: int.format(deal.videosAgreed) })}</strong></article>}
    </section>}

    {deal.status !== 'negotiation' && deal.status !== 'cancelled' && <section className="metrics-section">
      <h2>{t('cabinet.videos')}</h2>
      {deal.deliverables.length === 0 ? <p className="metrics-note">{t('cabinet.videos.empty')}</p>
        : <ul className="agency-items cabinet-videos">{deal.deliverables.map(video => <VideoItem key={video.id} t={t} locale={locale} deal={deal} video={video} />)}</ul>}
    </section>}

    {deal.payments.length > 0 && <section className="metrics-section">
      <h2>{t('cabinet.payments')}</h2>
      <ul className="agency-items">{deal.payments.map(payment => <li key={payment.id}>
        <div><strong>{kzt(payment.amountKzt)}</strong> <small>{date(payment.paidOn)}</small></div>
      </li>)}</ul>
    </section>}
  </main>;
}
