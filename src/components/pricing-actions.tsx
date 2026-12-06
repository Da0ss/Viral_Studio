'use client';

import { useEffect, useRef, useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { useI18n } from '@/components/locale-provider';
import { requestKaspiPayment, setRenewal, startCardCheckout, type BillingActionState } from '@/actions/billing';
import { trackEvent } from '@/lib/analytics-events';
import { isMessageKey } from '@/lib/i18n/messages';
import type { PaidPlanId } from '@/lib/billing-plans';

const formatKzt = (amount: number) => new Intl.NumberFormat('ru-RU').format(amount);

/** Pay buttons for one paid plan: Stripe Checkout and/or a Kaspi request with a reference code. */
export function PlanPayButtons({ plan, card, kaspi }: { plan: PaidPlanId; card: boolean; kaspi: boolean }) {
  const { t, tm } = useI18n();
  const [pending, startTransition] = useTransition();
  const [redirecting, setRedirecting] = useState(false);
  const [result, setResult] = useState<BillingActionState | null>(null);
  const error = result?.error ? tm(isMessageKey(result.error) ? result.error : 'msg.billing.unavailable') : null;

  function payByCard() {
    startTransition(async () => {
      const next = await startCardCheckout(plan);
      setResult(next);
      if (next.url) {
        trackEvent('begin_checkout', { plan, method: 'card' });
        setRedirecting(true);
        window.location.assign(next.url);
      }
    });
  }
  function payWithKaspi() {
    startTransition(async () => {
      const next = await requestKaspiPayment(plan);
      setResult(next);
      if (next.reference) trackEvent('begin_checkout', { plan, method: 'kaspi' });
    });
  }

  return <div className="plan-pay">
    {card && <button className="cta" type="button" onClick={payByCard} disabled={pending || redirecting}>
      <span>{redirecting ? t('pricing.redirecting') : t('pricing.payCard')}</span>
    </button>}
    {kaspi && <button className="ghost-button plan-kaspi" type="button" onClick={payWithKaspi} disabled={pending || redirecting}>{t('pricing.payKaspi')}</button>}
    {result?.reference && result.amountKzt ? <KaspiInstructions reference={result.reference} amountKzt={result.amountKzt} url={result.url} /> : null}
    {error && <p className="auth-message error" role="alert">{error}</p>}
  </div>;
}

export function KaspiInstructions({ reference, amountKzt, url }: { reference: string; amountKzt: number; url?: string | null }) {
  const { t } = useI18n();
  return <div className="kaspi-request" role="status">
    <b>{t('pricing.kaspiTitle')}</b>
    <p>{t('pricing.kaspiText', { amount: formatKzt(amountKzt), reference })}</p>
    <code>{reference}</code>
    {url && <a className="landing-login" href={url} target="_blank" rel="noopener noreferrer">{t('pricing.kaspiOpen')}</a>}
  </div>;
}

export function RenewalToggle({ cancelAtPeriodEnd }: { cancelAtPeriodEnd: boolean }) {
  const { t, tm } = useI18n();
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  return <>
    <button className="ghost-button" type="button" disabled={pending} onClick={() => startTransition(async () => {
      const result = await setRenewal(!cancelAtPeriodEnd);
      setError(result.error ? tm(isMessageKey(result.error) ? result.error : 'msg.billing.renewalFailed') : null);
      if (result.ok) router.refresh();
    })}>{t(cancelAtPeriodEnd ? 'pricing.resumeRenewal' : 'pricing.cancelRenewal')}</button>
    {error && <p className="auth-message error" role="alert">{error}</p>}
  </>;
}

/** GA4 purchase event once, when Stripe sends the buyer back with ?checkout=success. */
export function CheckoutSuccessEvent() {
  const sent = useRef(false);
  useEffect(() => {
    if (sent.current) return;
    sent.current = true;
    trackEvent('purchase', { method: 'card' });
  }, []);
  return null;
}
