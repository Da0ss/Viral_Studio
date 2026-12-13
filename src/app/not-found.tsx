import type { Metadata } from 'next';
import Link from 'next/link';
import { getServerTranslator } from '@/lib/i18n/server';

export const metadata: Metadata = { title: '404', robots: { index: false, follow: false } };

// A missing page or a notFound() call. Guests on unknown paths go to /login first (proxy.ts),
// so this page is mostly seen by signed-in users: it gives them a way back.
export default async function NotFound() {
  const { t } = await getServerTranslator();
  return <main className="page auth-page not-found-page"><section>
    <small>{t('notFound.eyebrow')}</small>
    <h1>{t('notFound.titleLine1')}<br />{t('notFound.titleLine2')}</h1>
    <p className="subtitle">{t('notFound.subtitle')}</p>
    <div className="page-actions">
      <Link className="cta" href="/"><span>{t('common.home')}</span><i className="icon ph ph-arrow-right" aria-hidden="true" /></Link>
      <Link className="ghost-button" href="/projects">{t('common.toProjects')}</Link>
    </div>
  </section></main>;
}
