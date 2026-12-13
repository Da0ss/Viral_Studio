import type { MessageKey } from '@/lib/i18n/messages';
import { requestAgencyPackage, withdrawAgencyRequest } from '@/actions/agency-client';
import type { ClientStatus } from '@/lib/agency-client';
import { PendingButton } from '@/components/pending-button';

type Translate = (key: MessageKey, vars?: Record<string, string | number>) => string;

// The request for the «Старт» package, inside the client's cabinet. A sent request becomes a deal in negotiation
// that the team confirms in the admin panel. Until then the open request shows here and the client may withdraw it.
export function CabinetRequest({ t, locale, status }: { t: Translate; locale: string; status: ClientStatus }) {
  const requestDate = status.request && !Number.isNaN(Date.parse(status.request.createdAt))
    ? new Intl.DateTimeFormat(locale, { day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'Asia/Almaty' }).format(new Date(status.request.createdAt))
    : null;
  return <section className="metrics-section cabinet-request" id="start-request" aria-labelledby="start-request-title">
    <h2 id="start-request-title">{t('package.request.title')}</h2>
    {status.request ? <div className="service-package__pending">
      <p>{requestDate ? t('package.request.pending', { date: requestDate }) : t('package.request.pendingNoDate')}</p>
      <p>{t('package.request.pendingHint')}</p>
      <form action={withdrawAgencyRequest}>
        <input type="hidden" name="dealId" value={status.request.id} />
        <PendingButton className="text-button agency-delete">{t('cabinet.withdraw')}</PendingButton>
      </form>
    </div> : <form className="agency-form" action={requestAgencyPackage}>
      <input type="hidden" name="packageName" value="Старт" />
      <label>{t('package.request.contact')}<input name="contact" required minLength={3} maxLength={200} autoComplete="tel" placeholder={t('package.request.contactPlaceholder')} /></label>
      <label className="agency-form-wide">{t('package.request.comment')}<textarea name="comment" rows={3} maxLength={1000} placeholder={t('package.request.commentPlaceholder')} /></label>
      <p className="agency-form-wide service-package__hint">{t('package.request.hint')}</p>
      <div className="billing-actions agency-form-wide">
        <PendingButton className="ghost-button">{t('package.request.submit')}</PendingButton>
      </div>
    </form>}
  </section>;
}
