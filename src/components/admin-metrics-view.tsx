import Link from 'next/link';
import type { Route } from 'next';
import type { MessageKey } from '@/lib/i18n/messages';
import { AgencyMetricsSection, type AgencyState } from '@/components/admin-agency-view';
import type { AgencySummary } from '@/lib/agency';
import { barHeights, formatDuration, marginKzt, microUsdToUsd, percent, type DailyPoint, type MetricsSummary } from '@/lib/admin-metrics';

type Translate = (key: MessageKey, vars?: Record<string, string | number>) => string;

export type MetricsState = 'ok' | 'notReady' | 'failed';

/** One small bar chart per measure: one series, so no legend; each bar names its day and value on hover; a table below repeats the data. */
function DailyChart({ title, points, value, format, totalLabel }: {
  title: string; points: DailyPoint[]; value: (point: DailyPoint) => number; format: (n: number) => string; totalLabel: (total: string) => string;
}) {
  const width = 300; const height = 96; const plot = 80;
  const values = points.map(value);
  const heights = barHeights(values, plot);
  const step = points.length ? width / points.length : width;
  const barWidth = Math.max(2, step - 2);
  const total = values.reduce((sum, n) => sum + n, 0);
  return <figure className="metrics-chart">
    <figcaption><span>{title}</span><small>{totalLabel(format(total))}</small></figcaption>
    <svg viewBox={`0 0 ${width} ${height}`} role="img" aria-label={`${title}: ${totalLabel(format(total))}`} preserveAspectRatio="none">
      <line className="metrics-chart-base" x1="0" x2={width} y1={plot + 0.5} y2={plot + 0.5} />
      {points.map((point, index) => <g key={point.day}>
        <rect className="metrics-chart-hit" x={index * step} y="0" width={step} height={height} />
        {heights[index] > 0 && <rect className="metrics-chart-bar" x={index * step + 1} y={plot - heights[index]} width={barWidth} height={heights[index]} rx="1" />}
        <title>{`${point.day}: ${format(values[index])}`}</title>
      </g>)}
    </svg>
    <div className="metrics-chart-axis"><span>{points[0]?.day.slice(5)}</span><span>{points[points.length - 1]?.day.slice(5)}</span></div>
  </figure>;
}

/** /admin/metrics: summary cards, five daily charts, then the details by area. */
export function AdminMetricsView({ t, locale, state, summary, daily, generatedAt, usdKztRate, agencyState = 'notReady', agencySummary = null }: {
  t: Translate; locale: string; state: MetricsState; summary: MetricsSummary | null; daily: DailyPoint[]; generatedAt: string | null; usdKztRate: number | null;
  agencyState?: AgencyState; agencySummary?: AgencySummary | null;
}) {
  const int = new Intl.NumberFormat(locale);
  const kzt = (n: number) => `${new Intl.NumberFormat(locale, { maximumFractionDigits: 0 }).format(n)} ₸`;
  const usd = (micro: number) => `$${new Intl.NumberFormat(locale, { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(microUsdToUsd(micro))}`;
  const time = new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Almaty' });
  const units = { h: t('admin.metrics.unit.h'), m: t('admin.metrics.unit.m'), s: t('admin.metrics.unit.s') };

  const header = <>
    <small>{t('admin.metrics.title')}</small>
    <h1>{t('admin.metrics.title')}</h1>
    <p className="subtitle">{t('admin.metrics.subtitle')}</p>
    <p className="metrics-links agency-links"><Link className="text-button" href={'/admin/clients' as Route}>{t('admin.agency.toClients')}</Link>
      <Link className="text-button" href={'/admin/billing' as Route}>{t('admin.metrics.toKaspi')}</Link></p>
  </>;

  if (state !== 'ok' || !summary) {
    return <main className="page migration-page admin-metrics">
      {header}
      <div className="billing-notice error" role="alert"><p>{t(state === 'notReady' ? 'admin.metrics.notReady' : 'admin.metrics.loadFailed')}</p></div>
    </main>;
  }

  const { users, jobs, kaspi, subscriptions, funnel, emails, models } = summary;
  const margin = marginKzt(kaspi.revenueMonth, jobs.spendMonth, usdKztRate);
  const perVideo = jobs.completed > 0 ? Math.round(jobs.spendTotal / jobs.completed) : null;
  const funnelSteps: { key: MessageKey; value: number }[] = [
    { key: 'admin.metrics.funnel.registered', value: funnel.registered },
    { key: 'admin.metrics.funnel.confirmed', value: funnel.confirmed },
    { key: 'admin.metrics.funnel.withProject', value: funnel.withProject },
    { key: 'admin.metrics.funnel.withVideo', value: funnel.withVideo },
    { key: 'admin.metrics.funnel.paid', value: funnel.paid },
  ];
  const planName = (plan: string) => (plan === 'studio' ? t('pricing.plan.studio') : plan === 'pro' ? t('pricing.plan.pro') : plan);

  return <main className="page migration-page admin-metrics">
    {header}
    {generatedAt && <p className="metrics-updated">{t('admin.metrics.updated', { time: time.format(new Date(generatedAt)) })}</p>}

    <section className="metrics-cards" aria-label={t('admin.metrics.title')}>
      <article className="metrics-card"><h2>{t('admin.metrics.card.users')}</h2><strong>{int.format(users.total)}</strong>
        <p>{t('admin.metrics.card.usersHint', { today: int.format(users.newToday), week: int.format(users.new7d) })}</p></article>
      <article className="metrics-card"><h2>{t('admin.metrics.card.videos')}</h2><strong>{int.format(jobs.total)}</strong>
        <p>{t('admin.metrics.card.videosHint', { today: int.format(jobs.today), month: int.format(jobs.thisMonth) })}</p></article>
      <article className="metrics-card"><h2>{t('admin.metrics.card.kaspi')}</h2><strong>{int.format(kaspi.pending + kaspi.approved + kaspi.rejected)}</strong>
        <p>{t('admin.metrics.card.kaspiHint', { pending: int.format(kaspi.pending), approved: int.format(kaspi.approved), rejected: int.format(kaspi.rejected) })}</p></article>
      <article className="metrics-card"><h2>{t('admin.metrics.card.revenue')}</h2><strong>{kzt(kaspi.revenueMonth)}</strong>
        <p>{t('admin.metrics.card.revenueHint', { today: kzt(kaspi.revenueToday), total: kzt(kaspi.revenueTotal) })}</p></article>
      <article className="metrics-card"><h2>{t('admin.metrics.card.spend')}</h2><strong>{usd(jobs.spendMonth)}</strong>
        <p>{t('admin.metrics.card.spendHint', { today: usd(jobs.spendToday), total: usd(jobs.spendTotal) })}</p></article>
      <article className="metrics-card metrics-card-wide"><h2>{t('admin.metrics.card.margin')}</h2>
        {margin === null ? <p>{t('admin.metrics.card.marginNoRate')}</p>
          : <><strong className={margin < 0 ? 'negative' : undefined}>{kzt(margin)}</strong><p>{t('admin.metrics.card.marginHint', { rate: int.format(usdKztRate ?? 0) })}</p></>}
      </article>
    </section>

    <AgencyMetricsSection t={t} locale={locale} state={agencyState} summary={agencySummary} usdKztRate={usdKztRate} />

    <section className="metrics-section">
      <h2>{t('admin.metrics.chart.title')}</h2>
      {daily.length === 0 ? <p>{t('admin.metrics.empty')}</p> : <>
        <div className="metrics-charts">
          <DailyChart title={t('admin.metrics.chart.newUsers')} points={daily} value={p => p.newUsers} format={n => int.format(n)} totalLabel={v => t('admin.metrics.chart.total', { value: v })} />
          <DailyChart title={t('admin.metrics.chart.videos')} points={daily} value={p => p.videos} format={n => int.format(n)} totalLabel={v => t('admin.metrics.chart.total', { value: v })} />
          <DailyChart title={t('admin.metrics.chart.kaspi')} points={daily} value={p => p.kaspiRequests} format={n => int.format(n)} totalLabel={v => t('admin.metrics.chart.total', { value: v })} />
          <DailyChart title={t('admin.metrics.chart.revenue')} points={daily} value={p => p.revenueKzt} format={kzt} totalLabel={v => t('admin.metrics.chart.total', { value: v })} />
          <DailyChart title={t('admin.metrics.chart.spend')} points={daily} value={p => p.spendMicroUsd} format={usd} totalLabel={v => t('admin.metrics.chart.total', { value: v })} />
        </div>
        <details className="metrics-table">
          <summary>{t('admin.metrics.chart.table')}</summary>
          <table>
            <thead><tr><th>{t('admin.metrics.chart.day')}</th><th>{t('admin.metrics.chart.newUsers')}</th><th>{t('admin.metrics.chart.videos')}</th>
              <th>{t('admin.metrics.chart.kaspi')}</th><th>{t('admin.metrics.chart.revenue')}</th><th>{t('admin.metrics.chart.spend')}</th></tr></thead>
            <tbody>{[...daily].reverse().map(p => <tr key={p.day}><td>{p.day}</td><td>{int.format(p.newUsers)}</td><td>{int.format(p.videos)}</td>
              <td>{int.format(p.kaspiRequests)}</td><td>{kzt(p.revenueKzt)}</td><td>{usd(p.spendMicroUsd)}</td></tr>)}</tbody>
          </table>
        </details>
      </>}
    </section>

    <section className="metrics-section">
      <h2>{t('admin.metrics.section.users')}</h2>
      <dl className="metrics-list">
        <div><dt>{t('admin.metrics.users.active7d')}</dt><dd>{int.format(users.active7d)}</dd></div>
        <div><dt>{t('admin.metrics.users.active30d')}</dt><dd>{int.format(users.active30d)}</dd></div>
        <div><dt>{t('admin.metrics.users.new30d')}</dt><dd>{int.format(users.new30d)}</dd></div>
        <div><dt>{t('admin.metrics.users.confirmed')}</dt><dd>{int.format(users.confirmed)}</dd></div>
      </dl>
    </section>

    <section className="metrics-section">
      <h2>{t('admin.metrics.section.funnel')}</h2>
      <ol className="metrics-funnel">
        {funnelSteps.map(step => <li key={step.key}>
          <span>{t(step.key)}</span>
          <span className="metrics-funnel-track"><span style={{ width: `${Math.min(100, percent(step.value, funnel.registered))}%` }} /></span>
          <strong>{int.format(step.value)} · {percent(step.value, funnel.registered)}%</strong>
        </li>)}
      </ol>
      <p className="metrics-note">{t('admin.metrics.funnel.note')}</p>
    </section>

    <section className="metrics-section">
      <h2>{t('admin.metrics.section.videos')}</h2>
      <dl className="metrics-list">
        <div><dt>{t('admin.metrics.videos.completed')}</dt><dd>{int.format(jobs.completed)}</dd></div>
        <div><dt>{t('admin.metrics.videos.failed')}</dt><dd>{int.format(jobs.failed)}</dd></div>
        <div><dt>{t('admin.metrics.videos.cancelled')}</dt><dd>{int.format(jobs.cancelled)}</dd></div>
        <div><dt>{t('admin.metrics.videos.inProgress')}</dt><dd>{int.format(jobs.queued + jobs.running)}</dd></div>
        <div><dt>{t('admin.metrics.videos.avg')}</dt><dd>{formatDuration(jobs.avgSeconds, units)}</dd></div>
        <div><dt>{t('admin.metrics.videos.perVideo')}</dt><dd>{perVideo === null ? '—' : usd(perVideo)}</dd></div>
      </dl>
      {models.length > 0 && <div className="metrics-table-wrap"><table>
        <thead><tr><th>{t('admin.metrics.models.model')}</th><th>{t('admin.metrics.models.total')}</th><th>{t('admin.metrics.models.completed')}</th>
          <th>{t('admin.metrics.models.failed')}</th><th>{t('admin.metrics.models.spend')}</th></tr></thead>
        <tbody>{models.map(m => <tr key={m.model}><td>{m.model}</td><td>{int.format(m.total)}</td><td>{int.format(m.completed)}</td>
          <td>{int.format(m.failed)}</td><td>{usd(m.spendMicroUsd)}</td></tr>)}</tbody>
      </table></div>}
    </section>

    <section className="metrics-section">
      <h2>{t('admin.metrics.section.kaspi')}</h2>
      <dl className="metrics-list">
        <div><dt>{t('admin.metrics.kaspi.avgDecision')}</dt><dd>{formatDuration(kaspi.avgDecisionSeconds, units)}</dd></div>
        <div><dt>{t('admin.metrics.subs.active')}</dt><dd>{int.format(subscriptions.active)}</dd></div>
        <div><dt>{t('admin.metrics.subs.mrr')}</dt><dd>{kzt(subscriptions.mrrKzt)}</dd></div>
        <div><dt>{t('admin.metrics.subs.expiring')}</dt><dd>{int.format(subscriptions.expiring7d)}</dd></div>
      </dl>
      {subscriptions.byPlan.length === 0 ? <p className="metrics-note">{t('admin.metrics.subs.none')}</p>
        : <ul className="metrics-plans">{subscriptions.byPlan.map(p => <li key={`${p.plan}-${p.provider}`}>{planName(p.plan)} · {p.provider === 'kaspi' ? 'Kaspi' : p.provider}: <strong>{int.format(p.count)}</strong></li>)}</ul>}
    </section>

    <section className="metrics-section">
      <h2>{t('admin.metrics.section.emails')}</h2>
      <dl className="metrics-list">
        <div><dt>{t('admin.metrics.emails.sent')}</dt><dd>{int.format(emails.sent)}</dd></div>
        <div><dt>{t('admin.metrics.emails.queued')}</dt><dd>{int.format(emails.queued)}</dd></div>
        <div><dt>{t('admin.metrics.emails.failed')}</dt><dd>{int.format(emails.failed)}</dd></div>
      </dl>
    </section>
  </main>;
}
