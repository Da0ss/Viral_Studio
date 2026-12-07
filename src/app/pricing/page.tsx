import type { Metadata } from 'next';
import Link from 'next/link';
import { getCurrentUser } from '@/lib/supabase/server';
import { getServerTranslator } from '@/lib/i18n/server';
import { baseOpenGraph, baseTwitter } from '@/lib/site';
import { getBillingStatus, getKaspiPayUrl } from '@/lib/billing';
import { approxGenerations, billingPlans, type BillingStatus } from '@/lib/billing-plans';
import { isStripeConfigured } from '@/lib/stripe';
import { CheckoutSuccessEvent, KaspiInstructions, PlanPayButtons, RenewalToggle } from '@/components/pricing-actions';
import type { MessageKey } from '@/lib/i18n/messages';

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

const usd = (microUsd: number) => `$${(microUsd / 1_000_000).toFixed(2)}`;
const kzt = (amount: number) => new Intl.NumberFormat('ru-RU').format(amount);

function CurrentPlan({ status, locale, t }: { status: BillingStatus; locale: string; t: (key: MessageKey, vars?: Record<string, string | number>) => string }) {
  const date = new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'long', year: 'numeric' }).format(new Date(status.periodEnd));
  const percent = Math.min(100, Math.round((status.usedMicroUsd / Math.max(1, status.budgetMicroUsd)) * 100));
  let period = t('pricing.periodEnd', { date });
  if (status.source === 'kaspi') period = t('pricing.viaKaspi', { date });
  if (status.source === 'stripe') period = t(status.cancelAtPeriodEnd ? 'pricing.endsOn' : 'pricing.renewsOn', { date });
  return <section className="plan-current" aria-labelledby="plan-current-title">
    <small id="plan-current-title">{t('pricing.yourPlan')}</small>
    <h2>{t(`pricing.plan.${status.plan}`)}</h2>
    <div className="plan-meter" role="meter" aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent} aria-label={t('pricing.usageBudget', { used: usd(status.usedMicroUsd), budget: usd(status.budgetMicroUsd) })}>
      <span style={{ width: `${percent}%` }} />
    </div>
    <p>{t('pricing.usageBudget', { used: usd(status.usedMicroUsd), budget: usd(status.budgetMicroUsd) })}
      {status.generationLimit !== null && <> · {t('pricing.usageGenerations', { used: status.generationsUsed, limit: status.generationLimit })}</>}</p>
    <p className="plan-period">{period}</p>
    {status.source === 'stripe' && <RenewalToggle cancelAtPeriodEnd={status.cancelAtPeriodEnd} />}
    {status.pending && <KaspiInstructions reference={status.pending.reference} requestId={status.pending.id} amountKzt={status.pending.amountKzt} url={getKaspiPayUrl()} />}
    {status.pending && <p><Link href="/billing/requests">{t('billing.requests.link')}</Link></p>}
  </section>;
}

export default async function PricingPage({ searchParams }: { searchParams: Promise<{ checkout?: string }> }) {
  const [{ t, locale }, user, { checkout }] = await Promise.all([getServerTranslator(), getCurrentUser(), searchParams]);
  const status = user ? await getBillingStatus() : null;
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
          {plan.priceKzt > 0 && <p className="plan-kzt">{t('pricing.kzt', { amount: kzt(plan.priceKzt) })}</p>}
          <ul>
            {plan.generationLimit !== null && <li>{t('pricing.freeLimit', { count: plan.generationLimit })}</li>}
            <li>{t('pricing.budget', { amount: plan.budgetUsd })}</li>
            {plan.generationLimit === null && <li>{t('pricing.approx', { count: approxGenerations(plan.budgetUsd) })}</li>}
          </ul>
          <div className="plan-action">
            {isCurrent ? <p className="plan-badge">{t('pricing.current')}</p>
              : !user ? <Link className={plan.id === 'free' ? 'cta' : 'ghost-button'} href={plan.id === 'free' ? '/register' : '/login?next=%2Fpricing'}>{t(plan.id === 'free' ? 'pricing.start' : 'pricing.loginToBuy')}</Link>
              : plan.id !== 'free' && status?.plan === 'free' ? <PlanPayButtons plan={plan.id} card={card} kaspi={kaspi} />
              : null}
          </div>
        </article>;
      })}
    </section>

    <section className="landing-business" aria-labelledby="pricing-budget-title">
      <h2 id="pricing-budget-title">{t('pricing.budgetTitle')}</h2>
      <p>{t('pricing.budgetText')}</p>
    </section>
  </main>;
}
