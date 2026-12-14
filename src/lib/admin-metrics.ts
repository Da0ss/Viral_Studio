// Shapes and helpers for /admin/metrics. The data comes from public.admin_metrics_summary() and public.admin_metrics_daily().
// Everything here is pure, so it can be tested without a database.

export interface ModelMetrics { model: string; total: number; completed: number; failed: number; spendMicroUsd: number }
export interface PlanCount { plan: string; provider: string; count: number }

export interface MetricsSummary {
  users: { total: number; newToday: number; new7d: number; new30d: number; active7d: number; active30d: number; confirmed: number };
  jobs: { total: number; today: number; thisMonth: number; queued: number; running: number; completed: number; failed: number; cancelled: number;
    avgSeconds: number | null; spendTotal: number; spendToday: number; spendMonth: number };
  models: ModelMetrics[];
  kaspi: { pending: number; approved: number; rejected: number; createdToday: number; revenueTotal: number; revenueToday: number; revenueMonth: number;
    avgDecisionSeconds: number | null };
  /** Subscriptions granted by hand (paid outside the Kaspi request flow). */
  manual: { grants: number; revenueTotal: number; revenueToday: number; revenueMonth: number };
  /** Kaspi requests plus manual grants. */
  revenue: { total: number; today: number; month: number };
  subscriptions: { active: number; expiring7d: number; mrrKzt: number; byPlan: PlanCount[] };
  funnel: { registered: number; confirmed: number; withProject: number; withVideo: number; paid: number };
  emails: { sent: number; queued: number; failed: number };
}

export interface DailyPoint { day: string; newUsers: number; videos: number; kaspiRequests: number; revenueKzt: number; spendMicroUsd: number }

type Row = Record<string, unknown>;

const asRow = (value: unknown): Row => (value && typeof value === 'object' && !Array.isArray(value) ? value as Row : {});
/** Postgres bigint can arrive as a string; anything that is not a finite number becomes 0. */
export function num(value: unknown): number {
  const parsed = typeof value === 'string' ? Number(value) : value;
  return typeof parsed === 'number' && Number.isFinite(parsed) ? parsed : 0;
}
const numOrNull = (value: unknown) => (value === null || value === undefined ? null : num(value));
const text = (value: unknown, fallback = '') => (typeof value === 'string' && value ? value : fallback);

/** Turns the JSON of admin_metrics_summary() into typed numbers. Missing parts read as zero. */
export function parseSummary(raw: unknown): MetricsSummary {
  const root = asRow(raw);
  const u = asRow(root.users); const j = asRow(root.jobs); const k = asRow(root.kaspi);
  const s = asRow(root.subscriptions); const f = asRow(root.funnel); const e = asRow(root.emails);
  const g = asRow(root.manual); const r = asRow(root.revenue);
  return {
    users: { total: num(u.total), newToday: num(u.new_today), new7d: num(u.new_7d), new30d: num(u.new_30d), active7d: num(u.active_7d), active30d: num(u.active_30d), confirmed: num(u.confirmed) },
    jobs: { total: num(j.total), today: num(j.today), thisMonth: num(j.this_month), queued: num(j.queued), running: num(j.running), completed: num(j.completed),
      failed: num(j.failed), cancelled: num(j.cancelled), avgSeconds: numOrNull(j.avg_seconds), spendTotal: num(j.spend_total), spendToday: num(j.spend_today), spendMonth: num(j.spend_month) },
    models: (Array.isArray(root.models) ? root.models : []).map(item => {
      const m = asRow(item);
      return { model: text(m.model, '—'), total: num(m.total), completed: num(m.completed), failed: num(m.failed), spendMicroUsd: num(m.spend_micro_usd) };
    }),
    kaspi: { pending: num(k.pending), approved: num(k.approved), rejected: num(k.rejected), createdToday: num(k.created_today), revenueTotal: num(k.revenue_total),
      revenueToday: num(k.revenue_today), revenueMonth: num(k.revenue_month), avgDecisionSeconds: numOrNull(k.avg_decision_seconds) },
    manual: { grants: num(g.grants), revenueTotal: num(g.revenue_total), revenueToday: num(g.revenue_today), revenueMonth: num(g.revenue_month) },
    // Before migration 20261214050000 there is no 'revenue' object: fall back to Kaspi plus grants.
    revenue: {
      total: r.total === undefined ? num(k.revenue_total) + num(g.revenue_total) : num(r.total),
      today: r.today === undefined ? num(k.revenue_today) + num(g.revenue_today) : num(r.today),
      month: r.month === undefined ? num(k.revenue_month) + num(g.revenue_month) : num(r.month),
    },
    subscriptions: { active: num(s.active), expiring7d: num(s.expiring_7d), mrrKzt: num(s.mrr_kzt),
      byPlan: (Array.isArray(s.by_plan) ? s.by_plan : []).map(item => { const p = asRow(item); return { plan: text(p.plan, '—'), provider: text(p.provider, '—'), count: num(p.count) }; }) },
    funnel: { registered: num(f.registered), confirmed: num(f.confirmed), withProject: num(f.with_project), withVideo: num(f.with_video), paid: num(f.paid) },
    emails: { sent: num(e.sent), queued: num(e.queued), failed: num(e.failed) },
  };
}

/** Rows of admin_metrics_daily(), oldest first. Rows without a day are dropped. */
export function parseDaily(raw: unknown): DailyPoint[] {
  if (!Array.isArray(raw)) return [];
  return raw.map(asRow).filter(row => typeof row.day === 'string' && row.day).map(row => ({
    day: String(row.day).slice(0, 10), newUsers: num(row.new_users), videos: num(row.videos), kaspiRequests: num(row.kaspi_requests),
    revenueKzt: num(row.revenue_kzt), spendMicroUsd: num(row.spend_micro_usd),
  })).sort((a, b) => a.day.localeCompare(b.day));
}

/** fal.ai spend is stored in micro-dollars. */
export const microUsdToUsd = (micro: number) => micro / 1_000_000;

/** Optional exchange rate (tenge per dollar) from ADMIN_METRICS_USD_KZT. Without it the page does not guess a margin. */
export function parseUsdKztRate(value: string | undefined): number | null {
  const rate = Number(value?.trim());
  return Number.isFinite(rate) && rate > 0 && rate < 100_000 ? rate : null;
}

/** Revenue minus fal.ai spend in tenge, or null when no rate is set. */
export function marginKzt(revenueKzt: number, spendMicroUsd: number, rate: number | null): number | null {
  return rate === null ? null : Math.round(revenueKzt - microUsdToUsd(spendMicroUsd) * rate);
}

/** Share as a whole percent; 0 when the base is 0. */
export const percent = (part: number, whole: number) => (whole > 0 ? Math.round((part / whole) * 100) : 0);

/** Short duration such as "2 мин 28 с" or "1 ч 5 мин", built from translated unit words. */
export function formatDuration(seconds: number | null, units: { h: string; m: string; s: string }, empty = '—'): string {
  if (seconds === null || !Number.isFinite(seconds) || seconds < 0) return empty;
  const total = Math.round(seconds);
  const h = Math.floor(total / 3600); const m = Math.floor((total % 3600) / 60); const s = total % 60;
  if (h > 0) return m > 0 ? `${h} ${units.h} ${m} ${units.m}` : `${h} ${units.h}`;
  if (m > 0) return s > 0 ? `${m} ${units.m} ${s} ${units.s}` : `${m} ${units.m}`;
  return `${s} ${units.s}`;
}

/** Bar geometry for one small daily chart: heights scaled to the largest value; a zero day keeps no bar. */
export function barHeights(values: number[], plotHeight: number): number[] {
  const max = Math.max(0, ...values);
  return values.map(value => (max > 0 && value > 0 ? Math.max(2, Math.round((value / max) * plotHeight)) : 0));
}
