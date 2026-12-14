import { beforeEach, describe, expect, it, vi } from 'vitest';
import { barHeights, formatDuration, marginKzt, num, parseDaily, parseSummary, parseUsdKztRate, percent } from '@/lib/admin-metrics';

const mocks = vi.hoisted(() => ({ rpc: vi.fn(), access: vi.fn(), notFound: vi.fn(() => { throw new Error('NOT_FOUND'); }), redirect: vi.fn((path: string) => { throw new Error(`REDIRECT ${path}`); }) }));
vi.mock('server-only', () => ({}));
vi.mock('next/navigation', () => ({ notFound: mocks.notFound, redirect: mocks.redirect }));
vi.mock('@/lib/billing-admin-auth', () => ({ getBillingAdminAccess: mocks.access }));
vi.mock('@/lib/supabase/admin', () => ({ createAdminClient: () => ({ rpc: mocks.rpc }) }));
vi.mock('@/lib/i18n/server', () => ({ getServerTranslator: async () => ({ locale: 'ru', t: (key: string) => key }) }));
import AdminMetricsPage from '@/app/admin/metrics/page';

const summary = {
  users: { total: 39, new_today: 0, new_7d: 4, new_30d: 23, active_7d: 5, active_30d: 5, confirmed: 38 },
  jobs: { total: 20, today: 0, this_month: 5, queued: 0, running: 0, completed: 12, failed: 2, cancelled: 6, avg_seconds: 148, spend_total: '3450000', spend_today: 0, spend_month: 0 },
  models: [{ model: 'minimax', total: 4, completed: 3, failed: 0, spend_micro_usd: 1500000 }],
  kaspi: { pending: 1, approved: 3, rejected: 1, created_today: 0, revenue_total: 25000, revenue_today: 0, revenue_month: 25000, avg_decision_seconds: 706 },
  subscriptions: { active: 3, expiring_7d: 0, mrr_kzt: 25000, by_plan: [{ plan: 'pro', provider: 'kaspi', count: 1 }] },
  funnel: { registered: 39, confirmed: 38, with_project: 5, with_video: 6, paid: 3 },
  emails: { sent: 0, queued: 0, failed: 0 },
  generated_at: '2026-12-12T18:09:40Z',
};

describe('admin metrics parsing', () => {
  it('reads numbers, including bigint strings, and keeps missing parts at zero', () => {
    const parsed = parseSummary(summary);
    expect(parsed.jobs.spendTotal).toBe(3_450_000);
    expect(parsed.users.total).toBe(39);
    expect(parsed.subscriptions.byPlan).toEqual([{ plan: 'pro', provider: 'kaspi', count: 1 }]);
    expect(parsed.revenue).toEqual({ total: 25000, today: 0, month: 25000 });
    expect(parseSummary({ ...summary, manual: { grants: 1, revenue_total: 5000, revenue_today: 5000, revenue_month: 5000 }, revenue: { total: 30000, today: 5000, month: 30000 } }).revenue)
      .toEqual({ total: 30000, today: 5000, month: 30000 });
    const empty = parseSummary(null);
    expect(empty.users.total).toBe(0);
    expect(empty.jobs.avgSeconds).toBeNull();
    expect(empty.models).toEqual([]);
    expect(num('abc')).toBe(0);
    expect(num(Number.NaN)).toBe(0);
  });

  it('sorts daily rows by day and drops rows without a day', () => {
    const rows = parseDaily([{ day: '2026-12-12', new_users: 1, videos: 0, kaspi_requests: 0, revenue_kzt: '5000', spend_micro_usd: 0 }, { day: null }, { day: '2026-12-11', videos: 2 }]);
    expect(rows.map(r => r.day)).toEqual(['2026-12-11', '2026-12-12']);
    expect(rows[1].revenueKzt).toBe(5000);
    expect(parseDaily('nope')).toEqual([]);
  });

  it('computes the margin only with a valid exchange rate', () => {
    expect(parseUsdKztRate(undefined)).toBeNull();
    expect(parseUsdKztRate('abc')).toBeNull();
    expect(parseUsdKztRate('-5')).toBeNull();
    expect(parseUsdKztRate(' 500 ')).toBe(500);
    expect(marginKzt(25_000, 3_450_000, null)).toBeNull();
    expect(marginKzt(25_000, 3_450_000, 500)).toBe(23_275);
  });

  it('formats helpers', () => {
    const units = { h: 'ч', m: 'мин', s: 'с' };
    expect(formatDuration(148, units)).toBe('2 мин 28 с');
    expect(formatDuration(3_900, units)).toBe('1 ч 5 мин');
    expect(formatDuration(45, units)).toBe('45 с');
    expect(formatDuration(null, units)).toBe('—');
    expect(percent(5, 39)).toBe(13);
    expect(percent(1, 0)).toBe(0);
    expect(barHeights([0, 5, 10], 80)).toEqual([0, 40, 80]);
    expect(barHeights([0, 0], 80)).toEqual([0, 0]);
    expect(barHeights([1, 1000], 80)[0]).toBe(2);
  });
});

describe('/admin/metrics page', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.access.mockResolvedValue({ status: 'ok', user: { id: 'admin-1' }, operator: 'admin@example.test' });
  });
  const load = () => AdminMetricsPage() as Promise<{ props: Record<string, unknown> }>;

  it('shows 404 to a non-admin and sends an admin without aal2 to /admin/mfa, without loading data', async () => {
    mocks.access.mockResolvedValue({ status: 'denied' });
    await expect(load()).rejects.toThrow('NOT_FOUND');
    mocks.access.mockResolvedValue({ status: 'needs_mfa', user: { id: 'admin-1' } });
    await expect(load()).rejects.toThrow('REDIRECT /admin/mfa');
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it('loads both RPCs and passes parsed data to the view', async () => {
    mocks.rpc.mockImplementation(async (name: string) => ({ data: name === 'admin_metrics_summary' ? summary : [{ day: '2026-12-12', videos: 1 }], error: null }));
    const element = await load();
    expect(mocks.rpc).toHaveBeenCalledWith('admin_metrics_summary');
    expect(mocks.rpc).toHaveBeenCalledWith('admin_metrics_daily', { days: 30 });
    expect(element.props.state).toBe('ok');
    expect((element.props.summary as { users: { total: number } }).users.total).toBe(39);
    expect(element.props.daily).toHaveLength(1);
    expect(element.props.generatedAt).toBe('2026-12-12T18:09:40Z');
  });

  it('says the migration is missing when the functions do not exist', async () => {
    mocks.rpc.mockResolvedValue({ data: null, error: { code: 'PGRST202' } });
    const element = await load();
    expect(element.props.state).toBe('notReady');
    expect(element.props.summary).toBeNull();
  });

  it('reports a failure on any other error', async () => {
    mocks.rpc.mockResolvedValue({ data: null, error: { code: 'PGRST500' } });
    expect((await load()).props.state).toBe('failed');
    mocks.rpc.mockRejectedValue(new Error('timeout'));
    expect((await load()).props.state).toBe('failed');
  });
});
