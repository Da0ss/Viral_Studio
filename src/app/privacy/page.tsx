import type { Metadata } from 'next';
import { LegalPage } from '@/components/legal-document';
import { PrivacyText } from '@/content/legal/privacy';
import { getServerTranslator } from '@/lib/i18n/server';
import { isCompanyDetailsComplete } from '@/lib/legal';
import { baseOpenGraph, baseTwitter, getSiteUrl } from '@/lib/site';

export async function generateMetadata(): Promise<Metadata> {
  const { t } = await getServerTranslator();
  // The draft stays out of search results until every company detail is filled in src/lib/legal.ts.
  const indexable = isCompanyDetailsComplete();
  return {
    title: t('legal.privacy.metaTitle'),
    description: t('legal.privacy.metaDescription'),
    alternates: { canonical: '/privacy' },
    robots: { index: indexable, follow: true },
    openGraph: { ...baseOpenGraph, title: t('legal.privacy.metaTitle'), description: t('legal.privacy.metaDescription'), url: '/privacy' },
    twitter: { ...baseTwitter, title: t('legal.privacy.metaTitle'), description: t('legal.privacy.metaDescription') },
  };
}

export default async function PrivacyPage() {
  const { t, locale } = await getServerTranslator();
  return <LegalPage eyebrow={t('legal.eyebrow')} title={t('legal.privacy.title')} languageNote={locale === 'ru' ? undefined : t('legal.languageNote')}>
    <PrivacyText siteUrl={getSiteUrl()} />
  </LegalPage>;
}
