'use client';

import { useActionState, useEffect, useId, useRef, useState, useTransition } from 'react';
import Image from 'next/image';
import { useRouter } from 'next/navigation';
import { useI18n } from '@/components/locale-provider';
import { FilePicker } from '@/components/file-picker';
import { requestKaspiPayment, setRenewal, startCardCheckout, type BillingActionState } from '@/actions/billing';
import { uploadKaspiReceipt, type ReceiptActionState } from '@/actions/billing-receipts';
import { trackEvent } from '@/lib/analytics-events';
import { isMessageKey } from '@/lib/i18n/messages';
import { getPlan, type PaidPlanId } from '@/lib/billing-plans';

const formatKzt = (amount: number) => new Intl.NumberFormat('ru-RU').format(amount);

// Each plan card keeps its own Kaspi result. A user has one open request, so when another card opens it
// (moving the request to that plan), the other cards drop their now outdated code and amount.
const kaspiRequestEvent = 'poplab:kaspi-request';

/** Pay buttons for one paid plan: Stripe Checkout and/or a Kaspi request with a reference code. */
export function PlanPayButtons({ plan, card, kaspi }: { plan: PaidPlanId; card: boolean; kaspi: boolean }) {
  const { t, tm } = useI18n();
  const [pending, startTransition] = useTransition();
  const [redirecting, setRedirecting] = useState(false);
  const [result, setResult] = useState<BillingActionState | null>(null);
  const error = result?.error ? tm(isMessageKey(result.error) ? result.error : 'msg.billing.unavailable') : null;
  useEffect(() => {
    const drop = (event: Event) => { if ((event as CustomEvent<PaidPlanId>).detail !== plan) setResult(null); };
    window.addEventListener(kaspiRequestEvent, drop);
    return () => window.removeEventListener(kaspiRequestEvent, drop);
  }, [plan]);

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
  function payWithKaspi(confirmSwitch = false) {
    startTransition(async () => {
      const next = await requestKaspiPayment(plan, confirmSwitch);
      setResult(next);
      if (next.reference) {
        window.dispatchEvent(new CustomEvent<PaidPlanId>(kaspiRequestEvent, { detail: next.plan ?? plan }));
        trackEvent('begin_checkout', { plan, method: 'kaspi' });
      }
    });
  }

  const switchFrom = result?.switchFrom;
  return <div className="plan-pay">
    {card && <button className="cta" type="button" onClick={payByCard} disabled={pending || redirecting}>
      <span>{redirecting ? t('pricing.redirecting') : t('pricing.payCard')}</span>
    </button>}
    {kaspi && <button className="ghost-button plan-kaspi" type="button" onClick={() => payWithKaspi()} disabled={pending || redirecting}>{t('pricing.payKaspi')}</button>}
    {switchFrom && <div className="kaspi-switch" role="alert">
      <p>{t('pricing.kaspiSwitchOpen', { reference: switchFrom.reference, plan: t(`pricing.plan.${switchFrom.plan}`), amount: formatKzt(switchFrom.amountKzt) })}</p>
      <p>{t('pricing.kaspiSwitchPaid', { plan: t(`pricing.plan.${switchFrom.plan}`) })}</p>
      <div className="kaspi-actions">
        <button className="cta" type="button" onClick={() => payWithKaspi(true)} disabled={pending}>
          <span>{t('pricing.kaspiSwitchConfirm', { plan: t(`pricing.plan.${plan}`), amount: formatKzt(getPlan(plan).priceKzt) })}</span>
        </button>
        <button className="ghost-button" type="button" onClick={() => setResult(null)} disabled={pending}>{t('pricing.kaspiSwitchKeep', { plan: t(`pricing.plan.${switchFrom.plan}`) })}</button>
      </div>
    </div>}
    {result?.reference && result.amountKzt ? <KaspiInstructions key={`${result.reference}-${result.plan ?? plan}`} plan={result.plan ?? plan} reference={result.reference} requestId={result.requestId} amountKzt={result.amountKzt} url={result.url} openQr /> : null}
    {error && <p className="auth-message error" role="alert">{error}</p>}
  </div>;
}

/** Kaspi request: two numbered steps (transfer, then receipt) and the Kaspi QR in a modal over the page. */
export function KaspiInstructions({ plan, reference, requestId, amountKzt, url, openQr = false }: { plan: PaidPlanId; reference: string; requestId?: string | null; amountKzt: number; url?: string | null; openQr?: boolean }) {
  const { t } = useI18n();
  const titleId = useId();
  const [qrOpen, setQrOpen] = useState(openQr);
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 2000);
    return () => window.clearTimeout(timer);
  }, [copied]);
  async function copyReference() {
    try { await navigator.clipboard.writeText(reference); setCopied(true); } catch { /* The code stays selectable by hand. */ }
  }
  return <section className="kaspi-request" aria-labelledby={titleId}>
    <div className="kaspi-request__head" role="status">
      <h3 id={titleId}>{t('pricing.kaspiTitle')}</h3>
      <p className="kaspi-request__plan"><b>{t('pricing.kaspiFor', { plan: t(`pricing.plan.${plan}`), amount: formatKzt(amountKzt) })}</b></p>
      <p>{t('pricing.kaspiAfter')}</p>
    </div>
    <ol className="kaspi-steps">
      <li className="kaspi-step">
        <span className="kaspi-step__num" aria-hidden="true">1</span>
        <div className="kaspi-step__body">
          <b className="kaspi-step__title">{t('pricing.kaspiStep1', { amount: formatKzt(amountKzt) })}</b>
          <p>{t('pricing.kaspiStep1Hint')}</p>
          <div className="kaspi-code">
            <span className="kaspi-code__label">{t('pricing.kaspiCode')}</span>
            <code>{reference}</code>
            <button className="kaspi-code__copy" type="button" onClick={copyReference}>{copied ? t('pricing.kaspiCopied') : t('pricing.kaspiCopy')}</button>
          </div>
          <div className="kaspi-actions">
            {url && <a className="cta" href={url} target="_blank" rel="noopener noreferrer"><span>{t('pricing.kaspiOpen')}</span></a>}
            <button className="ghost-button" type="button" onClick={() => setQrOpen(true)}>{t('pricing.kaspiShowQr')}</button>
          </div>
        </div>
      </li>
      {requestId && <li className="kaspi-step">
        <span className="kaspi-step__num" aria-hidden="true">2</span>
        <div className="kaspi-step__body"><ReceiptForm requestId={requestId} plan={plan} amountKzt={amountKzt} /></div>
      </li>}
    </ol>
    {qrOpen && <KaspiQrDialog plan={plan} reference={reference} requestId={requestId} amountKzt={amountKzt} url={url} close={() => setQrOpen(false)} />}
  </section>;
}

const receiptAccept = 'image/jpeg,image/png,image/webp,application/pdf';

/** Step 2 of a Kaspi payment: the user uploads the transfer receipt so the operator can find the payment. */
export function ReceiptForm({ requestId, plan, amountKzt }: { requestId: string; plan?: PaidPlanId; amountKzt?: number }) {
  const { t, tm } = useI18n();
  const commentId = useId();
  const [state, action, pending] = useActionState<ReceiptActionState, FormData>(uploadKaspiReceipt, {});
  const error = state.error ? tm(isMessageKey(state.error) ? state.error : 'msg.billing.receiptFailed') : null;
  return <form className="kaspi-receipt" action={action}>
    <b className="kaspi-step__title">{t('pricing.receiptTitle')}</b>
    <p>{t('pricing.receiptHint')}</p>
    <input type="hidden" name="requestId" value={requestId} />
    {/* The plan and amount shown here: the server refuses the receipt if the request has moved to another plan. */}
    {plan && amountKzt !== undefined && <>
      <input type="hidden" name="plan" value={plan} />
      <input type="hidden" name="amountKzt" value={amountKzt} />
    </>}
    <FilePicker label={t('pricing.receiptFile')} name="file" accept={receiptAccept} required />
    <div className="kaspi-receipt__field">
      <label htmlFor={commentId}>{t('pricing.receiptComment')}</label>
      <textarea id={commentId} name="comment" maxLength={500} rows={3} />
    </div>
    <button className="kaspi-receipt__submit" type="submit" disabled={pending}>{pending ? t('pricing.receiptSending') : t('pricing.receiptSubmit')}</button>
    {state.ok && !error && <p className="auth-message success" role="status">{t('pricing.receiptSent')}</p>}
    {error && <p className="auth-message error" role="alert">{error}</p>}
  </form>;
}

function KaspiQrDialog({ plan, reference, requestId, amountKzt, url, close }: { plan: PaidPlanId; reference: string; requestId?: string | null; amountKzt: number; url?: string | null; close: () => void }) {
  const { t } = useI18n();
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const element = dialog.current; const trigger = document.activeElement as HTMLElement | null; element?.showModal();
    return () => { element?.close(); if (trigger?.isConnected) trigger.focus(); };
  }, []);
  // A click on the dialog element itself (not its content) is a click on the backdrop.
  return <dialog ref={dialog} className="project-modal kaspi-dialog" aria-labelledby="kaspi-dialog-title"
    onCancel={event => { event.preventDefault(); close(); }} onClick={event => { if (event.target === event.currentTarget) close(); }}>
    <div className="kaspi-dialog-body">
      <h2 id="kaspi-dialog-title">{t('pricing.kaspiTitle')}</h2>
      <p className="kaspi-request__plan"><b>{t('pricing.kaspiFor', { plan: t(`pricing.plan.${plan}`), amount: formatKzt(amountKzt) })}</b></p>
      <Image src="/billing/kaspi-qr.png" width={560} height={983} alt={t('pricing.kaspiQrAlt')} priority />
      <p>{t('pricing.kaspiScan', { amount: formatKzt(amountKzt) })}</p>
      <code>{reference}</code>
      <p className="kaspi-dialog-note">{t('pricing.kaspiAfter')}</p>
      {/* Step 2 right after the transfer, without closing the QR window. */}
      {requestId && <ReceiptForm requestId={requestId} plan={plan} amountKzt={amountKzt} />}
      <div className="kaspi-dialog-actions">
        {url && <a className="cta" href={url} target="_blank" rel="noopener noreferrer"><span>{t('pricing.kaspiOpen')}</span></a>}
        <button className="ghost-button" type="button" onClick={close} autoFocus>{t('pricing.kaspiClose')}</button>
      </div>
    </div>
  </dialog>;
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
