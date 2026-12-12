import type { Metadata } from 'next';
import { notFound, redirect } from 'next/navigation';
import { getBillingAdminAccess } from '@/lib/billing-admin-auth';
import { createAdminClient } from '@/lib/supabase/admin';
import { getServerTranslator } from '@/lib/i18n/server';
import { parseDaily, parseSummary, parseUsdKztRate } from '@/lib/admin-metrics';
import { AdminMetricsView, type MetricsState } from '@/components/admin-metrics-view';
import type { AgencyState } from '@/components/admin-agency-view';
import { parseOverview, type AgencySummary } from '@/lib/agency';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'Metrics', robots: { index: false, follow: false } };

// PostgREST answers PGRST202 when the function does not exist yet (migration not applied).
const isMissingFunction = (error: { code?: string } | null) => error?.code === 'PGRST202' || error?.code === '42883';

// Operator page with read-only totals. Same access as /admin/billing: 404 for non-admins, admins need an aal2 session.
// Data is read on the server through service-role-only RPCs; nothing reaches the browser but the rendered numbers.
export default async function AdminMetricsPage() {
  const access = await getBillingAdminAccess();
  if (access.status === 'denied') notFound();
  if (access.status === 'needs_mfa') redirect('/admin/mfa');
  const { t, locale } = await getServerTranslator();
  const usdKztRate = parseUsdKztRate(process.env.ADMIN_METRICS_USD_KZT);

  let state: MetricsState = 'ok';
  let summaryData: unknown = null;
  let dailyData: unknown = null;
  let agencyState: AgencyState = 'ok';
  let agencySummary: AgencySummary | null = null;
  try {
    const admin = createAdminClient({ requestTimeoutMs: 8_000 });
    const [summary, daily, agency] = await Promise.all([
      admin.rpc('admin_metrics_summary'),
      admin.rpc('admin_metrics_daily', { days: 30 }),
      admin.rpc('admin_agency_overview'),
    ]);
    if (isMissingFunction(summary.error) || isMissingFunction(daily.error)) state = 'notReady';
    else if (summary.error || !summary.data) state = 'failed';
    summaryData = summary.data;
    dailyData = daily.error ? [] : daily.data;
    // The agency block has its own state, so the rest of the page works before its migration is applied.
    if (isMissingFunction(agency.error)) agencyState = 'notReady';
    else if (agency.error || !agency.data) agencyState = 'failed';
    else agencySummary = parseOverview(agency.data).summary;
  } catch {
    state = 'failed';
    agencyState = 'failed';
  }
  const generatedAt = summaryData && typeof summaryData === 'object' && typeof (summaryData as { generated_at?: unknown }).generated_at === 'string'
    ? (summaryData as { generated_at: string }).generated_at : null;
  return <AdminMetricsView t={t} locale={locale} state={state}
    summary={state === 'ok' ? parseSummary(summaryData) : null}
    daily={state === 'ok' ? parseDaily(dailyData) : []}
    generatedAt={state === 'ok' ? generatedAt : null}
    usdKztRate={usdKztRate} agencyState={agencyState} agencySummary={agencySummary} />;
}
