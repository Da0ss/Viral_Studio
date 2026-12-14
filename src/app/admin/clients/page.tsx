import type { Metadata } from 'next';
import { notFound, redirect } from 'next/navigation';
import { getBillingAdminAccess } from '@/lib/billing-admin-auth';
import { createAdminClient } from '@/lib/supabase/admin';
import { getServerTranslator } from '@/lib/i18n/server';
import { isDealStatus, parseAgencyNotice, parseOverview } from '@/lib/agency';
import { loadAccountDirectory } from '@/lib/agency-accounts';
import { AgencyListView, type AgencyState } from '@/components/admin-agency-view';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'Clients', robots: { index: false, follow: false } };

const isMissingFunction = (error: { code?: string } | null) => error?.code === 'PGRST202' || error?.code === '42883';

// Agency deals. Same access as /admin/billing: 404 for non-admins, admins need an aal2 session.
export default async function AgencyClientsPage({ searchParams }: { searchParams: Promise<{ status?: string | string[]; msg?: string | string[] }> }) {
  const access = await getBillingAdminAccess();
  if (access.status === 'denied') notFound();
  if (access.status === 'needs_mfa') redirect('/admin/mfa');
  const [{ t, locale }, query] = await Promise.all([getServerTranslator(), searchParams]);

  let state: AgencyState = 'ok';
  let data: unknown = null;
  let admin: ReturnType<typeof createAdminClient> | null = null;
  try {
    admin = createAdminClient({ requestTimeoutMs: 8_000 });
    const { data: overview, error } = await admin.rpc('admin_agency_overview');
    if (isMissingFunction(error)) state = 'notReady';
    else if (error || !overview) state = 'failed';
    data = overview;
  } catch {
    state = 'failed';
  }
  const overview = state === 'ok' ? parseOverview(data) : null;
  const accounts = overview && admin ? await loadAccountDirectory(admin, overview.organizations, overview.deals) : { organizations: [], withoutStudio: [] };
  return <AgencyListView t={t} locale={locale} state={state}
    deals={overview?.deals ?? []} summary={overview?.summary ?? null} organizations={accounts.organizations} withoutStudio={accounts.withoutStudio}
    filter={isDealStatus(query.status) ? query.status : null} notice={parseAgencyNotice(query.msg)} />;
}
