import type { Metadata } from 'next';
import { LegalPage } from '@/components/legal-document';
import { OfertaText } from '@/content/legal/oferta';
import { getServerTranslator } from '@/lib/i18n/server';
import { isCompanyDetailsComplete } from '@/lib/legal';
import { baseOpenGraph, baseTwitter, getSiteUrl } from '@/lib/site';

export async function generateMetadata(): Promise<Metadata> {
  const { t } = await getServerTranslator();
  // The draft stays out of search results until every company detail is filled in src/lib/legal.ts.
  const indexable = isCompanyDetailsComplete();
  return {
    title: t('legal.oferta.metaTitle'),
    description: t('legal.oferta.metaDescription'),
    alternates: { canonical: '/oferta' },
    robots: { index: indexable, follow: true },
    openGraph: { ...baseOpenGraph, title: t('legal.oferta.metaTitle'), description: t('legal.oferta.metaDescription'), url: '/oferta' },
    twitter: { ...baseTwitter, title: t('legal.oferta.metaTitle'), description: t('legal.oferta.metaDescription') },
  };
}

export default async function OfertaPage() {
  const { t, locale } = await getServerTranslator();
  return <LegalPage eyebrow={t('legal.eyebrow')} title={t('legal.oferta.title')} languageNote={locale === 'ru' ? undefined : t('legal.languageNote')}>
    <OfertaText siteUrl={getSiteUrl()} />
  </LegalPage>;
}
