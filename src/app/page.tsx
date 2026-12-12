import type { Metadata } from 'next';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { getCurrentUser } from '@/lib/supabase/server';
import { getServerTranslator } from '@/lib/i18n/server';
import { baseOpenGraph, baseTwitter } from '@/lib/site';
import { ServicePackage } from '@/components/service-package';

export async function generateMetadata(): Promise<Metadata> {
  const { t, locale } = await getServerTranslator();
  const ogLocale = { ru: 'ru_RU', en: 'en_US', kk: 'kk_KZ' }[locale];
  return {
    // absolute: the home page title skips the "%s · PopLab" template.
    title: { absolute: t('landing.metaTitle') },
    description: t('landing.metaDescription'),
    alternates: { canonical: '/' },
    robots: { index: true, follow: true },
    openGraph: { ...baseOpenGraph, locale: ogLocale, title: t('landing.metaTitle'), description: t('landing.metaDescription'), url: '/' },
    twitter: { ...baseTwitter, title: t('landing.metaTitle'), description: t('landing.metaDescription') },
  };
}

const steps = ['step1', 'step2', 'step3', 'step4'] as const;

// Public landing page for guests. Signed-in users go straight to the studio.
export default async function Home() {
  if (await getCurrentUser()) redirect('/create');
  const { t } = await getServerTranslator();
  return (
    <main className="page landing-page">
      <section className="landing-hero">
        <small>{t('landing.eyebrow')}</small>
        <h1>{t('landing.title')}</h1>
        <p className="subtitle">{t('landing.subtitle')}</p>
        <div className="landing-actions">
          <Link className="cta" href="/register"><span>{t('landing.register')}</span><i className="icon ph ph-arrow-right" aria-hidden="true" /></Link>
          <Link className="landing-login" href="/pricing">{t('landing.pricing')}</Link>
          <Link className="landing-login" href="/login">{t('landing.login')}</Link>
        </div>
      </section>
      <section className="landing-steps" aria-labelledby="landing-steps-title">
        <h2 id="landing-steps-title">{t('landing.stepsTitle')}</h2>
        <ol>
          {steps.map((step, index) => (
            <li key={step}>
              <span>{String(index + 1).padStart(2, '0')}</span>
              <h3>{t(`landing.${step}.title`)}</h3>
              <p>{t(`landing.${step}.text`)}</p>
            </li>
          ))}
        </ol>
      </section>
      <section className="landing-business" aria-labelledby="landing-business-title">
        <h2 id="landing-business-title">{t('landing.businessTitle')}</h2>
        <p>{t('landing.businessText')}</p>
      </section>
      <ServicePackage />
      <section className="landing-final">
        <h2>{t('landing.finalTitle')}</h2>
        <Link className="cta" href="/register"><span>{t('landing.register')}</span><i className="icon ph ph-arrow-right" aria-hidden="true" /></Link>
      </section>
    </main>
  );
}
