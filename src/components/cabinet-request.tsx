import type { MessageKey } from '@/lib/i18n/messages';
import { requestAgencyPackage, withdrawAgencyRequest } from '@/actions/agency-client';
import type { ClientStatus } from '@/lib/agency-client';
import { PendingButton } from '@/components/pending-button';

type Translate = (key: MessageKey, vars?: Record<string, string | number>) => string;

// «Заказать видео» inside the client's cabinet.
// A client with a contract in work (and videos left in it) orders a video into that contract: only the comment is asked.
// Anyone else sends a request that becomes a deal in negotiation, which the team confirms in the admin panel.
// Until then the open request shows here and the client may withdraw it.
// Each form carries a one-time key, so a second tap does not order twice.
export function CabinetRequest({ t, locale, status }: { t: Translate; locale: string; status: ClientStatus }) {
  const requestDate = status.request && !Number.isNaN(Date.parse(status.request.createdAt))
    ? new Intl.DateTimeFormat(locale, { day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'Asia/Almaty' }).format(new Date(status.request.createdAt))
    : null;
  return <section className="metrics-section cabinet-request" id="start-request" aria-labelledby="start-request-title">
    <h2 id="start-request-title">{t('package.request.title')}</h2>
    {status.orderDeal ? <form className="agency-form" action={requestAgencyPackage}>
      <input type="hidden" name="packageName" value="Старт" />
      <input type="hidden" name="requestKey" value={crypto.randomUUID()} />
      <label className="agency-form-wide">{t('package.order.comment')}<textarea name="comment" rows={3} required maxLength={1000} placeholder={t('package.request.commentPlaceholder')} /></label>
      <p className="agency-form-wide service-package__hint">{t('package.order.hint', { name: status.orderDeal.packageName, left: status.orderDeal.videosLeft })}</p>
      <div className="billing-actions agency-form-wide">
        <PendingButton className="cta"><span>{t('package.request.submit')}</span><i className="icon ph ph-arrow-right" aria-hidden="true" /></PendingButton>
      </div>
    </form> : status.request ? <div className="service-package__pending">
      <p>{requestDate ? t('package.request.pending', { date: requestDate }) : t('package.request.pendingNoDate')}</p>
      <p>{t('package.request.pendingHint')}</p>
      <form action={withdrawAgencyRequest}>
        <input type="hidden" name="dealId" value={status.request.id} />
        <PendingButton className="text-button agency-delete">{t('cabinet.withdraw')}</PendingButton>
      </form>
    </div> : <form className="agency-form" action={requestAgencyPackage}>
      <input type="hidden" name="packageName" value="Старт" />
      <input type="hidden" name="requestKey" value={crypto.randomUUID()} />
      <label>{t('package.request.contact')}<input name="contact" required minLength={3} maxLength={200} autoComplete="tel" placeholder={t('package.request.contactPlaceholder')} /></label>
      <label className="agency-form-wide">{t('package.request.comment')}<textarea name="comment" rows={3} maxLength={1000} placeholder={t('package.request.commentPlaceholder')} /></label>
      <p className="agency-form-wide service-package__hint">{t('package.request.hint')}</p>
      <div className="billing-actions agency-form-wide">
        <PendingButton className="cta"><span>{t('package.request.submit')}</span><i className="icon ph ph-arrow-right" aria-hidden="true" /></PendingButton>
      </div>
    </form>}
  </section>;
}
