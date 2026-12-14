import Link from 'next/link';
import type { Route } from 'next';
import type { MessageKey } from '@/lib/i18n/messages';
import { addAgencyDeliverable, addAgencyPayment, addAgencyVideoNote, deleteAgencyItem, saveAgencyDeal, setAgencyDeliverableStatus, setAgencyVideoUrl } from '@/actions/agency';
import { AccountPicker } from '@/components/agency-account-picker';
import { averageCheck, dealStatuses, debtOf, deliverableStatuses, packagePresets, winRate,
  type AgencyDeal, type AgencyDealDetail, type AgencyNotice, type AgencyOrganization, type AgencyPerson, type AgencySummary, type DealStatus } from '@/lib/agency';
import { marginKzt, microUsdToUsd, percent } from '@/lib/admin-metrics';
import { PendingButton } from '@/components/pending-button';

/** A fresh key for each rendered form: the database keeps one row per key, so a repeated send does not add a second one. */
const requestKey = () => crypto.randomUUID();

type Translate = (key: MessageKey, vars?: Record<string, string | number>) => string;
export type AgencyState = 'ok' | 'notReady' | 'failed';

function formats(locale: string) {
  const int = new Intl.NumberFormat(locale);
  const kzt = (n: number) => `${new Intl.NumberFormat(locale, { maximumFractionDigits: 0 }).format(n)} ₸`;
  const usd = (micro: number) => `$${new Intl.NumberFormat(locale, { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(microUsdToUsd(micro))}`;
  const dateFormat = new Intl.DateTimeFormat(locale, { day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'UTC' });
  const date = (iso: string) => dateFormat.format(new Date(`${iso.slice(0, 10)}T00:00:00Z`));
  const timeFormat = new Intl.DateTimeFormat(locale, { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Almaty' });
  const time = (iso: string) => (Number.isNaN(Date.parse(iso)) ? '' : timeFormat.format(new Date(iso)));
  return { int, kzt, usd, date, time };
}

const statusKey = (status: DealStatus): MessageKey => `admin.agency.status.${status}`;

function Notice({ t, notice }: { t: Translate; notice: AgencyNotice | null }) {
  if (!notice) return null;
  const ok = notice === 'saved' || notice === 'deleted';
  return <div className={`billing-notice ${ok ? 'ok' : 'error'}`} role={ok ? 'status' : 'alert'}><p>{t(`admin.agency.notice.${notice}`)}</p></div>;
}

function Links({ t, list = false }: { t: Translate; list?: boolean }) {
  return <p className="metrics-links agency-links">
    {list && <Link className="text-button" href={'/admin/clients' as Route}>{t('admin.agency.toList')}</Link>}
    <Link className="text-button" href={'/admin/metrics' as Route}>{t('admin.agency.toMetrics')}</Link>
    <Link className="text-button" href={'/admin/billing' as Route}>{t('admin.agency.toKaspi')}</Link>
  </p>;
}

/** The deal form, empty for a new deal or filled for an existing one. */
function DealForm({ t, deal, organizations, withoutStudio }: { t: Translate; deal?: AgencyDeal; organizations: AgencyOrganization[]; withoutStudio: AgencyPerson[] }) {
  return <form className="agency-form" action={saveAgencyDeal}>
    {deal ? <input type="hidden" name="dealId" value={deal.id} /> : <input type="hidden" name="requestKey" value={requestKey()} />}
    <label>{t('admin.agency.field.client')}<input name="clientName" required maxLength={120} defaultValue={deal?.clientName ?? ''} /></label>
    <label>{t('admin.agency.field.contact')}<input name="contact" maxLength={200} defaultValue={deal?.contact ?? ''} /></label>
    <label>{t('admin.agency.field.package')}<input name="packageName" required maxLength={60} list="agency-packages" defaultValue={deal?.packageName ?? packagePresets[0]} /></label>
    <datalist id="agency-packages">{packagePresets.map(name => <option key={name} value={name} />)}</datalist>
    <label>{t('admin.agency.field.budget')}<input name="budgetKzt" required inputMode="numeric" pattern="[0-9 ]*" defaultValue={deal ? String(deal.budgetKzt) : ''} /></label>
    <label>{t('admin.agency.field.videos')}<input name="videosAgreed" required type="number" min={0} max={1000} step={1} defaultValue={deal ? deal.videosAgreed : 5} /></label>
    <label>{t('admin.agency.field.status')}<select name="status" defaultValue={deal?.status ?? 'negotiation'}>
      {dealStatuses.map(status => <option key={status} value={status}>{t(statusKey(status))}</option>)}
    </select></label>
    <label>{t('admin.agency.field.startsOn')}<input name="startsOn" type="date" defaultValue={deal?.startsOn ?? ''} /></label>
    <label>{t('admin.agency.field.deadline')}<input name="deadline" type="date" defaultValue={deal?.deadline ?? ''} /></label>
    <div className="agency-form-wide agency-form-field" role="group" aria-label={t('admin.agency.field.organization')}>
      <span>{t('admin.agency.field.organization')}</span>
      <AccountPicker organizations={organizations} withoutStudio={withoutStudio} defaultValue={deal?.organizationId ?? null} />
      <small>{t('admin.agency.field.organizationHint')}</small>
    </div>
    <label className="agency-form-wide">{t('admin.agency.field.notes')}<textarea name="notes" rows={3} maxLength={2000} defaultValue={deal?.notes ?? ''} /></label>
    <div className="billing-actions agency-form-wide"><PendingButton className="ghost-button">{t(deal ? 'admin.agency.save' : 'admin.agency.create')}</PendingButton></div>
  </form>;
}

/** Four headline cards about the agency's deals, shared by /admin/clients and /admin/metrics. */
export function AgencyCards({ t, locale, summary }: { t: Translate; locale: string; summary: AgencySummary }) {
  const { int, kzt } = formats(locale);
  return <section className="metrics-cards" aria-label={t('admin.agency.title')}>
    <article className="metrics-card"><h2>{t('admin.agency.summary.active')}</h2><strong>{int.format(summary.active)}</strong>
      <p>{t('admin.agency.summary.activeHint', { negotiation: int.format(summary.negotiation), done: int.format(summary.done) })}</p></article>
    <article className="metrics-card"><h2>{t('admin.agency.summary.budget')}</h2><strong>{kzt(summary.budgetActive)}</strong>
      <p>{t('admin.agency.summary.budgetHint', { amount: kzt(summary.budgetPipeline) })}</p></article>
    <article className="metrics-card"><h2>{t('admin.agency.summary.debt')}</h2><strong className={summary.debtKzt > 0 ? 'negative' : undefined}>{kzt(summary.debtKzt)}</strong>
      <p>{t('admin.agency.summary.debtHint', { amount: kzt(summary.paidMonth) })}</p></article>
    <article className="metrics-card"><h2>{t('admin.agency.summary.videos')}</h2>
      <strong>{t('admin.agency.summary.videosValue', { done: int.format(summary.videosDeliveredActive), agreed: int.format(summary.videosAgreedActive) })}</strong>
      <p>{t('admin.agency.summary.videosHint', { count: int.format(summary.overdue) })}</p></article>
  </section>;
}

/** Agency block on /admin/metrics: the cards, then sales, money and work measures. */
export function AgencyMetricsSection({ t, locale, state, summary, usdKztRate }: {
  t: Translate; locale: string; state: AgencyState; summary: AgencySummary | null; usdKztRate: number | null;
}) {
  const { int, kzt, usd } = formats(locale);
  const heading = <h2>{t('admin.metrics.section.agency')}</h2>;
  const link = <p className="metrics-links"><Link className="text-button" href={'/admin/clients' as Route}>{t('admin.agency.toClients')}</Link></p>;
  if (state !== 'ok' || !summary) {
    return <section className="metrics-section">{heading}<p className="metrics-note">{t(state === 'notReady' ? 'admin.agency.notReady' : 'admin.agency.loadFailed')}</p>{link}</section>;
  }
  const total = summary.negotiation + summary.active + summary.done + summary.cancelled;
  const rate = winRate(summary);
  const check = averageCheck(summary);
  const margin = marginKzt(summary.budgetWon, summary.spendWonMicroUsd, usdKztRate);
  return <section className="metrics-section">
    {heading}
    {total === 0 ? <p className="metrics-note">{t('admin.agency.m.empty')}</p> : <>
      <AgencyCards t={t} locale={locale} summary={summary} />
      <dl className="metrics-list agency-metrics-list">
        <div><dt>{t('admin.agency.m.pipeline')}</dt><dd>{t('admin.agency.m.pipelineValue', { count: int.format(summary.negotiation), amount: kzt(summary.budgetPipeline) })}</dd></div>
        <div><dt>{t('admin.agency.m.winRate')}</dt><dd>{rate === null ? '—' : `${rate}%`}</dd></div>
        <div><dt>{t('admin.agency.m.avgCheck')}</dt><dd>{check === null ? '—' : kzt(check)}</dd></div>
        <div><dt>{t('admin.agency.m.paidMonth')}</dt><dd>{kzt(summary.paidMonth)}</dd></div>
        <div><dt>{t('admin.agency.m.paidTotal')}</dt><dd>{kzt(summary.paidTotal)}</dd></div>
        <div><dt>{t('admin.agency.m.spend')}</dt><dd>{usd(summary.spendWonMicroUsd)}</dd></div>
        <div><dt>{t('admin.agency.m.margin')}</dt><dd>{margin === null ? '—' : kzt(margin)}</dd></div>
        <div><dt>{t('admin.agency.m.overdue')}</dt><dd>{int.format(summary.overdue)}</dd></div>
        <div><dt>{t('admin.agency.m.avgRevisions')}</dt><dd>{summary.avgRevisions === null ? '—' : new Intl.NumberFormat(locale, { maximumFractionDigits: 1 }).format(summary.avgRevisions)}</dd></div>
        <div><dt>{t('admin.agency.m.repeat')}</dt><dd>{t('admin.agency.m.repeatValue', { count: int.format(summary.repeatClients), total: int.format(summary.clientsWon) })}</dd></div>
      </dl>
      {margin === null && <p className="metrics-note">{t('admin.agency.card.marginNoRate')}</p>}
    </>}
    {link}
  </section>;
}

/** /admin/clients: the agency totals, the deal list with a status filter, and the new deal form. */
export function AgencyListView({ t, locale, state, deals, summary, organizations, withoutStudio = [], filter, notice }: {
  t: Translate; locale: string; state: AgencyState; deals: AgencyDeal[]; summary: AgencySummary | null; organizations: AgencyOrganization[]; withoutStudio?: AgencyPerson[];
  filter: DealStatus | null; notice: AgencyNotice | null;
}) {
  const { int, kzt, date } = formats(locale);
  const header = <>
    <small>{t('admin.agency.title')}</small>
    <h1>{t('admin.agency.title')}</h1>
    <p className="subtitle">{t('admin.agency.subtitle')}</p>
    <Links t={t} />
  </>;
  if (state !== 'ok' || !summary) {
    return <main className="page migration-page admin-metrics admin-agency">{header}
      <div className="billing-notice error" role="alert"><p>{t(state === 'notReady' ? 'admin.agency.notReady' : 'admin.agency.loadFailed')}</p></div></main>;
  }
  const counts: Record<DealStatus, number> = { negotiation: summary.negotiation, active: summary.active, done: summary.done, cancelled: summary.cancelled };
  const shown = filter ? deals.filter(deal => deal.status === filter) : deals;
  return <main className="page migration-page admin-metrics admin-agency">
    {header}
    <Notice t={t} notice={notice} />
    {deals.length > 0 && <AgencyCards t={t} locale={locale} summary={summary} />}

    <section className="metrics-section">
      <h2>{t('admin.agency.list')}</h2>
      <nav className="agency-filter" aria-label={t('admin.agency.field.status')}>
        <Link href={'/admin/clients' as Route} aria-current={filter === null ? 'page' : undefined}>{t('admin.agency.filter.all')} {int.format(deals.length)}</Link>
        {dealStatuses.map(status => <Link key={status} href={`/admin/clients?status=${status}` as Route} aria-current={filter === status ? 'page' : undefined}>
          {t(statusKey(status))} {int.format(counts[status])}</Link>)}
      </nav>
      {shown.length === 0 ? <p className="metrics-note">{t(deals.length === 0 ? 'admin.agency.empty' : 'admin.agency.emptyFilter')}</p>
        : <ul className="agency-deals">{shown.map(deal => {
          const debt = debtOf(deal);
          const progress = Math.min(100, percent(deal.videosDelivered, deal.videosAgreed));
          return <li key={deal.id}>
            <Link href={`/admin/clients/${deal.id}` as Route} className="agency-deal">
              <span className="agency-deal-head">
                <strong>{deal.clientName}</strong>
                <span className={`agency-badge agency-badge-${deal.status}`}>{t(statusKey(deal.status))}</span>
                {deal.source === 'site' && <span className="agency-badge">{t(deal.withdrawnAt ? 'admin.agency.row.withdrawn' : 'admin.agency.row.fromSite')}</span>}
                {deal.videosRevisions > 0 && <span className="agency-badge agency-badge-video-revisions">{t('admin.agency.row.revisions', { count: int.format(deal.videosRevisions) })}</span>}
                {deal.overdue && <span className="agency-badge agency-badge-alert">{t('admin.agency.row.overdue')}</span>}
                {debt > 0 && deal.status !== 'negotiation' && deal.status !== 'cancelled' && <span className="agency-badge agency-badge-alert">{t('admin.agency.row.debt', { amount: kzt(debt) })}</span>}
              </span>
              <span className="agency-deal-meta">{deal.packageName} · {kzt(deal.budgetKzt)}{deal.deadline ? ` · ${t('admin.agency.row.deadline', { date: date(deal.deadline) })}` : ''}</span>
              {deal.videosAgreed > 0 && <span className="agency-progress">
                <span className="metrics-funnel-track"><span style={{ width: `${progress}%` }} /></span>
                <small>{t('admin.agency.row.videos', { done: int.format(deal.videosDelivered), agreed: int.format(deal.videosAgreed) })}</small>
              </span>}
            </Link>
          </li>;
        })}</ul>}
    </section>

    <section className="metrics-section">
      <details className="agency-new" open={deals.length === 0}>
        <summary>{t('admin.agency.new')}</summary>
        <DealForm t={t} organizations={organizations} withoutStudio={withoutStudio} />
      </details>
    </section>
  </main>;
}

/** /admin/clients/[id]: one deal with its money, its videos and the edit form. */
export function AgencyDealView({ t, locale, deal, organizations, withoutStudio = [], notice, usdKztRate }: {
  t: Translate; locale: string; deal: AgencyDealDetail; organizations: AgencyOrganization[]; withoutStudio?: AgencyPerson[]; notice: AgencyNotice | null; usdKztRate: number | null;
}) {
  const { int, kzt, usd, date, time } = formats(locale);
  const debt = debtOf(deal);
  const margin = deal.organizationId ? marginKzt(deal.budgetKzt, deal.spendMicroUsd, usdKztRate) : null;
  const deleteForm = (kind: 'payment' | 'deliverable', id: string) => <form action={deleteAgencyItem}>
    <input type="hidden" name="kind" value={kind} /><input type="hidden" name="itemId" value={id} /><input type="hidden" name="dealId" value={deal.id} />
    <button className="text-button agency-delete" type="submit">{t('admin.agency.delete')}</button>
  </form>;

  return <main className="page migration-page admin-metrics admin-agency">
    <small>{t('admin.agency.title')}</small>
    <h1>{deal.clientName}</h1>
    <p className="subtitle">
      <span className={`agency-badge agency-badge-${deal.status}`}>{t(statusKey(deal.status))}</span>
      {deal.source === 'site' && <span className="agency-badge">{t(deal.withdrawnAt ? 'admin.agency.row.withdrawn' : 'admin.agency.row.fromSite')}</span>}
      {deal.overdue && <span className="agency-badge agency-badge-alert">{t('admin.agency.row.overdue')}</span>}
      {' '}{deal.packageName}{deal.deadline ? ` · ${t('admin.agency.row.deadline', { date: date(deal.deadline) })}` : ''}{deal.contact ? ` · ${deal.contact}` : ''}
    </p>
    <Links t={t} list />
    <Notice t={t} notice={notice} />

    <section className="metrics-cards" aria-label={deal.clientName}>
      <article className="metrics-card"><h2>{t('admin.agency.card.budget')}</h2><strong>{kzt(deal.budgetKzt)}</strong></article>
      <article className="metrics-card"><h2>{t('admin.agency.card.paid')}</h2><strong>{kzt(deal.paidKzt)}</strong>
        <p>{t('admin.agency.card.debt', { amount: kzt(debt) })}</p></article>
      <article className="metrics-card"><h2>{t('admin.agency.card.videos')}</h2>
        <strong>{t('admin.agency.summary.videosValue', { done: int.format(deal.videosDelivered), agreed: int.format(deal.videosAgreed) })}</strong>
        <p>{t('admin.agency.card.videosHint', { count: int.format(deal.videosRevisions) })}</p></article>
      <article className="metrics-card"><h2>{t('admin.agency.card.spend')}</h2>
        {deal.organizationId ? <><strong>{usd(deal.spendMicroUsd)}</strong>
          <p>{margin === null ? t('admin.agency.card.marginNoRate') : t('admin.agency.card.margin', { amount: kzt(margin) })}</p></>
          : <p>{t('admin.agency.card.spendNoOrg')}</p>}
      </article>
    </section>

    <section className="metrics-section">
      <h2>{t('admin.agency.videos')}</h2>
      {deal.deliverables.length === 0 ? <p className="metrics-note">{t('admin.agency.videos.empty')}</p>
        : <ul className="agency-items">{deal.deliverables.map(video => <li key={video.id}>
          <div>
            <strong>{video.title}</strong>
            <small>
              <span className={`agency-badge agency-badge-video-${video.status}`}>{t(`admin.agency.video.status.${video.status}`)}</span>
              {video.revisions > 0 && ` ${t('admin.agency.video.revisions', { count: int.format(video.revisions) })}`}
              {video.deadline && ` · ${t('admin.agency.row.deadline', { date: date(video.deadline) })}`}
            </small>
          </div>
          <div className="agency-item-actions">
            {deliverableStatuses.filter(status => status !== video.status).map(status => <form key={status} action={setAgencyDeliverableStatus}>
              <input type="hidden" name="dealId" value={deal.id} /><input type="hidden" name="deliverableId" value={video.id} /><input type="hidden" name="status" value={status} />
              <button className="ghost-button" type="submit">{t(`admin.agency.video.to.${status}`)}</button>
            </form>)}
            {deleteForm('deliverable', video.id)}
          </div>
          <div className="agency-video-extra">
            {video.videoUrl && <a className="text-button" href={video.videoUrl} target="_blank" rel="noopener noreferrer nofollow">{t('admin.agency.video.openLink')}</a>}
            <form className="agency-inline-form" action={setAgencyVideoUrl}>
              <input type="hidden" name="dealId" value={deal.id} /><input type="hidden" name="deliverableId" value={video.id} />
              <label>{t('admin.agency.video.link')}<input name="videoUrl" type="url" inputMode="url" maxLength={500} pattern="https://.*" placeholder="https://" defaultValue={video.videoUrl ?? ''} /></label>
              <PendingButton className="ghost-button">{t('admin.agency.video.saveLink')}</PendingButton>
            </form>
            {video.notes.length > 0 && <ol className="cabinet-notes" aria-label={t('admin.agency.video.comments')}>
              {video.notes.map(note => <li key={note.id} className={`cabinet-note cabinet-note-${note.authorKind}`}>
                <small>{t(note.authorKind === 'client' ? 'admin.agency.note.client' : 'admin.agency.note.team')}{note.createdAt ? ` · ${time(note.createdAt)}` : ''}</small>
                <p>{note.body}</p>
              </li>)}
            </ol>}
            <form className="agency-inline-form" action={addAgencyVideoNote}>
              <input type="hidden" name="dealId" value={deal.id} /><input type="hidden" name="deliverableId" value={video.id} />
              <label>{t('admin.agency.video.reply')}<input name="body" required maxLength={2000} /></label>
              <PendingButton className="ghost-button">{t('admin.agency.video.sendReply')}</PendingButton>
            </form>
          </div>
        </li>)}</ul>}
      <form className="agency-inline-form" action={addAgencyDeliverable}>
        <input type="hidden" name="dealId" value={deal.id} /><input type="hidden" name="requestKey" value={requestKey()} />
        <label>{t('admin.agency.video.title')}<input name="title" required maxLength={120} /></label>
        <label>{t('admin.agency.video.deadline')}<input name="deadline" type="date" /></label>
        <PendingButton className="ghost-button">{t('admin.agency.video.add')}</PendingButton>
      </form>
    </section>

    <section className="metrics-section">
      <h2>{t('admin.agency.payments')}</h2>
      {deal.payments.length === 0 ? <p className="metrics-note">{t('admin.agency.payments.empty')}</p>
        : <ul className="agency-items">{deal.payments.map(payment => <li key={payment.id}>
          <div><strong>{kzt(payment.amountKzt)}</strong><small>{date(payment.paidOn)}{payment.note ? ` · ${payment.note}` : ''}</small></div>
          <div className="agency-item-actions">{deleteForm('payment', payment.id)}</div>
        </li>)}</ul>}
      <form className="agency-inline-form" action={addAgencyPayment}>
        <input type="hidden" name="dealId" value={deal.id} /><input type="hidden" name="requestKey" value={requestKey()} />
        <label>{t('admin.agency.payment.amount')}<input name="amountKzt" required inputMode="numeric" pattern="[0-9 ]*" /></label>
        <label>{t('admin.agency.payment.date')}<input name="paidOn" type="date" /></label>
        <label>{t('admin.agency.payment.note')}<input name="note" maxLength={200} /></label>
        <PendingButton className="ghost-button">{t('admin.agency.payment.add')}</PendingButton>
      </form>
    </section>

    <section className="metrics-section">
      <details className="agency-new">
        <summary>{t('admin.agency.edit')}</summary>
        <DealForm t={t} deal={deal} organizations={organizations} withoutStudio={withoutStudio} />
      </details>
    </section>

    <section className="metrics-section">
      <details className="agency-new">
        <summary>{t('admin.agency.deleteDeal')}</summary>
        <form className="agency-inline-form" action={deleteAgencyItem}>
          <input type="hidden" name="kind" value="deal" /><input type="hidden" name="itemId" value={deal.id} /><input type="hidden" name="dealId" value={deal.id} />
          <label className="check"><input type="checkbox" name="confirm" value="yes" required />{t('admin.agency.deleteConfirm')}</label>
          <button className="ghost-button agency-delete" type="submit">{t('admin.agency.deleteDeal')}</button>
        </form>
      </details>
    </section>
  </main>;
}
