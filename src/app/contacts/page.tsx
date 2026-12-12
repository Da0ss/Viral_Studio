import type { Metadata } from 'next';
import { LegalPage } from '@/components/legal-document';
import { ContactsText } from '@/content/legal/contacts';
import { getServerTranslator } from '@/lib/i18n/server';
import { isCompanyDetailsComplete } from '@/lib/legal';
import { baseOpenGraph, baseTwitter } from '@/lib/site';

export async function generateMetadata(): Promise<Metadata> {
  const { t } = await getServerTranslator();
  // The page stays out of search results until every company detail is filled in src/lib/legal.ts.
  const indexable = isCompanyDetailsComplete();
  return {
    title: t('legal.contacts.metaTitle'),
    description: t('legal.contacts.metaDescription'),
    alternates: { canonical: '/contacts' },
    robots: { index: indexable, follow: true },
    openGraph: { ...baseOpenGraph, title: t('legal.contacts.metaTitle'), description: t('legal.contacts.metaDescription'), url: '/contacts' },
    twitter: { ...baseTwitter, title: t('legal.contacts.metaTitle'), description: t('legal.contacts.metaDescription') },
  };
}

export default async function ContactsPage() {
  const { t, locale } = await getServerTranslator();
  return <LegalPage eyebrow="POPLAB" title={t('legal.contacts.title')} languageNote={locale === 'ru' ? undefined : t('legal.languageNote')}>
    <ContactsText />
  </LegalPage>;
}
