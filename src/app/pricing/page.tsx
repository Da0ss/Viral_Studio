import type { Metadata } from 'next';
import Link from 'next/link';
import { getCurrentUser } from '@/lib/supabase/server';
import { getServerTranslator } from '@/lib/i18n/server';
import { baseOpenGraph, baseTwitter } from '@/lib/site';
import { getBillingStatus, getKaspiPayUrl } from '@/lib/billing';
import { billingPlans, type BillingStatus } from '@/lib/billing-plans';
import { isStripeConfigured } from '@/lib/stripe';
import { CheckoutSuccessEvent, PlanPayButtons, RenewalToggle } from '@/components/pricing-actions';
import { ServicePackage } from '@/components/service-package';
import type { MessageKey } from '@/lib/i18n/messages';
import { noClientStatus, parseCabinetNotice } from '@/lib/agency-client';
import { getClientStatus } from '@/lib/agency-status';

export const dynamic = 'force-dynamic';

export async function generateMetadata(): Promise<Metadata> {
  const { t } = await getServerTranslator();
  return {
    title: { absolute: t('pricing.metaTitle') },
    description: t('pricing.metaDescription'),
    alternates: { canonical: '/pricing' },
    robots: { index: true, follow: true },
    openGraph: { ...baseOpenGraph, title: t('pricing.metaTitle'), description: t('pricing.metaDescription'), url: '/pricing' },
    twitter: { ...baseTwitter, title: t('pricing.metaTitle'), description: t('pricing.metaDescription') },
  };
}

const kzt = (amount: number) => new Intl.NumberFormat('ru-RU').format(amount);

function CurrentPlan({ status, locale, t }: { status: BillingStatus; locale: string; t: (key: MessageKey, vars?: Record<string, string | number>) => string }) {
  const date = new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'long', year: 'numeric' }).format(new Date(status.periodEnd));
  const percent = Math.min(100, Math.round((status.usedMicroUsd / Math.max(1, status.budgetMicroUsd)) * 100));
  let period = t('pricing.periodEnd', { date });
  if (status.source === 'kaspi') period = t('pricing.viaKaspi', { date });
  if (status.source === 'stripe') period = t(status.cancelAtPeriodEnd ? 'pricing.endsOn' : 'pricing.renewsOn', { date });
  return <section className="plan-current" aria-labelledby="plan-current-title">
    {/* The plan card below already shows the name in large type, so this block names it once, in the label. */}
    <small id="plan-current-title">{t('pricing.yourPlan')} · {t(`pricing.plan.${status.plan}`)}</small>
    <div className="plan-meter" role="meter" aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent} aria-label={t('pricing.usagePercent', { percent })}>
      <span style={{ width: `${percent}%` }} />
    </div>
    {/* The dollar budget is an internal cost limit: clients see generations (Free) or a percentage (paid). */}
    <p>{status.generationLimit !== null
      ? t('pricing.usageGenerations', { used: status.generationsUsed, limit: status.generationLimit })
      : t('pricing.usagePercent', { percent })}</p>
    <p className="plan-period">{period}</p>
    {status.source === 'stripe' && <RenewalToggle cancelAtPeriodEnd={status.cancelAtPeriodEnd} />}
    {/* The receipt form lives only in the Kaspi payment flow on the plan card; here the open request is one line. */}
    {status.pending && <p className="pricing-pending">{t('billing.requests.summary', { plan: t(`pricing.plan.${status.pending.plan}`), amount: kzt(status.pending.amountKzt), reference: status.pending.reference })}</p>}
    {status.pending && <p className="pricing-requests-link"><Link href="/billing/requests">{t('billing.requests.link')}</Link></p>}
  </section>;
}

export default async function PricingPage({ searchParams }: { searchParams: Promise<{ checkout?: string; request?: string }> }) {
  const [{ t, locale }, user, { checkout, request }] = await Promise.all([getServerTranslator(), getCurrentUser(), searchParams]);
  const [status, clientStatus] = user ? await Promise.all([getBillingStatus(), getClientStatus()]) : [null, noClientStatus] as const;
  const card = isStripeConfigured();
  const kaspi = Boolean(getKaspiPayUrl());

  return <main className="page landing-page pricing-page">
    <section className="landing-hero">
      <small>{t('pricing.eyebrow')}</small>
      <h1>{t('pricing.title')}</h1>
      <p className="subtitle">{t('pricing.subtitle')}</p>
    </section>

    {checkout === 'success' && <><p className="auth-message success" role="status">{t('pricing.success')}</p><CheckoutSuccessEvent /></>}
    {checkout === 'cancelled' && <p className="auth-message" role="status">{t('pricing.cancelled')}</p>}
    {status && <CurrentPlan status={status} locale={locale} t={t} />}

    <section className="plan-grid" aria-label={t('pricing.eyebrow')}>
      {billingPlans.map(plan => {
        const isCurrent = status?.plan === plan.id;
        return <article key={plan.id} className={`plan plan-${plan.id}${isCurrent ? ' plan-is-current' : ''}`}>
          <h2>{t(`pricing.plan.${plan.id}`)}</h2>
          <p className="plan-for">{t(`pricing.plan.${plan.id}.text`)}</p>
          <p className="plan-price"><b>${plan.priceUsd}</b> <span>{t('pricing.perMonth')}</span></p>
          {/* An empty line on the free card keeps every card's divider and list at the same height. */}
          {plan.priceKzt > 0 ? <p className="plan-kzt">{t('pricing.kzt', { amount: kzt(plan.priceKzt) })}</p> : <p className="plan-kzt" aria-hidden="true">&nbsp;</p>}
          <ul>
            {plan.generationLimit !== null && <li>{t('pricing.freeLimit', { count: plan.generationLimit })}</li>}
            {plan.id === 'pro' && <li>{t('pricing.feature.more')}</li>}
            {plan.id === 'studio' && <li>{t('pricing.feature.double')}</li>}
            {plan.id !== 'free' && <li>{t('pricing.feature.models')}</li>}
          </ul>
          <div className="plan-action">
            {isCurrent ? <p className="plan-badge">{t('pricing.current')}</p>
              : !user ? <Link className="ghost-button" href={plan.id === 'free' ? '/register' : '/login?next=%2Fpricing'}>{t(plan.id === 'free' ? 'pricing.start' : 'pricing.loginToBuy')}</Link>
              : plan.id !== 'free' && status?.plan === 'free' ? <PlanPayButtons plan={plan.id} card={card} kaspi={kaspi} />
              : null}
          </div>
        </article>;
      })}
    </section>

    <section className="landing-business" aria-labelledby="pricing-how-title">
      <h2 id="pricing-how-title">{t('pricing.howTitle')}</h2>
      <p>{t('pricing.howText')}</p>
    </section>

    <ServicePackage signedIn={Boolean(user)} notice={parseCabinetNotice(request)} status={clientStatus} />
  </main>;
}
