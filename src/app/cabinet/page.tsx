import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { createClient, getCurrentUser } from '@/lib/supabase/server';
import { getServerTranslator } from '@/lib/i18n/server';
import { parseCabinetNotice, parseClientDeals } from '@/lib/agency-client';
import { getClientStatus } from '@/lib/agency-status';
import { CabinetListView, type CabinetState } from '@/components/client-cabinet-view';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'Cabinet', robots: { index: false, follow: false } };

const isMissingFunction = (error: { code?: string } | null) => error?.code === 'PGRST202' || error?.code === '42883';

// The client's deals with the agency and the request form for the «Старт» package. Read with the user's own
// session: the database returns only the deals of organizations the user belongs to.
export default async function CabinetPage({ searchParams }: { searchParams: Promise<{ msg?: string | string[] }> }) {
  const user = await getCurrentUser();
  if (!user) redirect('/login?next=%2Fcabinet');
  const [{ t, locale }, query, status] = await Promise.all([getServerTranslator(), searchParams, getClientStatus()]);
  let state: CabinetState = 'ok';
  let data: unknown = null;
  try {
    const { data: deals, error } = await (await createClient({ requestTimeoutMs: 8_000 })).rpc('agency_my_deals');
    if (isMissingFunction(error)) state = 'notReady';
    else if (error) state = 'failed';
    data = deals;
  } catch {
    state = 'failed';
  }
  return <CabinetListView t={t} locale={locale} state={state} deals={state === 'ok' ? parseClientDeals(data) : []} notice={parseCabinetNotice(query.msg)} status={status} />;
}
