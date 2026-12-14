import type { Metadata } from 'next';
import { notFound, redirect } from 'next/navigation';
import { getBillingAdminAccess } from '@/lib/billing-admin-auth';
import { createAdminClient } from '@/lib/supabase/admin';
import { getServerTranslator } from '@/lib/i18n/server';
import { parseAgencyNotice, parseDealDetail, parseOverview } from '@/lib/agency';
import { loadAccountDirectory } from '@/lib/agency-accounts';
import { parseUsdKztRate } from '@/lib/admin-metrics';
import { AgencyDealView } from '@/components/admin-agency-view';
import { isUuid } from '@/lib/uuid';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'Client', robots: { index: false, follow: false } };

// One agency deal with its payments and videos. Same access as /admin/billing.
export default async function AgencyDealPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ msg?: string | string[] }> }) {
  const access = await getBillingAdminAccess();
  if (access.status === 'denied') notFound();
  if (access.status === 'needs_mfa') redirect('/admin/mfa');
  const [{ t, locale }, { id }, query] = await Promise.all([getServerTranslator(), params, searchParams]);
  if (!isUuid(id)) notFound();
  const admin = createAdminClient({ requestTimeoutMs: 8_000 });
  const [deal, overview] = await Promise.all([
    admin.rpc('admin_agency_deal', { target: id }),
    admin.rpc('admin_agency_overview'),
  ]);
  if (deal.error) throw new Error('Agency deal load failed');
  const detail = parseDealDetail(deal.data);
  if (!detail) notFound();
  const parsed = overview.error ? null : parseOverview(overview.data);
  const accounts = parsed ? await loadAccountDirectory(admin, parsed.organizations, parsed.deals) : { organizations: [], withoutStudio: [] };
  return <AgencyDealView t={t} locale={locale} deal={detail} organizations={accounts.organizations} withoutStudio={accounts.withoutStudio}
    notice={parseAgencyNotice(query.msg)} usdKztRate={parseUsdKztRate(process.env.ADMIN_METRICS_USD_KZT)} />;
}
