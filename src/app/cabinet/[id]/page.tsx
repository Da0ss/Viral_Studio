import type { Metadata } from 'next';
import { notFound, redirect } from 'next/navigation';
import { createClient, getCurrentUser } from '@/lib/supabase/server';
import { getServerTranslator } from '@/lib/i18n/server';
import { parseCabinetNotice, parseClientDealDetail } from '@/lib/agency-client';
import { CabinetDealView } from '@/components/client-cabinet-view';
import { isUuid } from '@/lib/uuid';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'Contract', robots: { index: false, follow: false } };

// One deal of the client. Another client's deal reads as not found.
export default async function CabinetDealPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ msg?: string | string[] }> }) {
  const [{ id }, query] = await Promise.all([params, searchParams]);
  const user = await getCurrentUser();
  if (!user) redirect(`/login?next=${encodeURIComponent(`/cabinet/${id}`)}`);
  if (!isUuid(id)) notFound();
  const { t, locale } = await getServerTranslator();
  const { data, error } = await (await createClient({ requestTimeoutMs: 8_000 })).rpc('agency_my_deal', { target: id });
  if (error) throw new Error('Cabinet deal load failed');
  const deal = parseClientDealDetail(data);
  if (!deal) notFound();
  return <CabinetDealView t={t} locale={locale} deal={deal} notice={parseCabinetNotice(query.msg)} />;
}
