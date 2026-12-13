import type { Metadata } from 'next';
import Link from 'next/link';
import { getServerTranslator } from '@/lib/i18n/server';
import { UnsubscribeForm } from '@/components/unsubscribe-form';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'Unsubscribe', robots: { index: false, follow: false } };

// Public page from the link in the onboarding email. Opening it changes nothing; only the button unsubscribes,
// so mail scanners that open links do not unsubscribe people.
export default async function UnsubscribePage({ searchParams }: { searchParams: Promise<{ u?: string | string[]; t?: string | string[] }> }) {
  const [{ t }, params] = await Promise.all([getServerTranslator(), searchParams]);
  const userId = typeof params.u === 'string' ? params.u : '';
  const token = typeof params.t === 'string' ? params.t : '';
  return <main className="page auth-page unsubscribe-page"><section>
    <small>{t('unsubscribe.eyebrow')}</small>
    <h1>{t('unsubscribe.title')}</h1>
    {userId && token ? <>
      <p className="subtitle">{t('unsubscribe.text')}</p>
      <UnsubscribeForm userId={userId} token={token} />
    </> : <>
      <p className="auth-message error" role="alert">{t('unsubscribe.invalid')}</p>
      <div className="page-actions"><Link className="cta" href="/"><span>{t('common.home')}</span><i className="icon ph ph-arrow-right" aria-hidden="true" /></Link></div>
    </>}
  </section></main>;
}
