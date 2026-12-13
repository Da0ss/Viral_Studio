import Link from 'next/link';
import type { Route } from 'next';
import { getServerTranslator } from '@/lib/i18n/server';
import { requestAgencyPackage, withdrawAgencyRequest } from '@/actions/agency-client';
import { noClientStatus, type CabinetNotice, type ClientStatus } from '@/lib/agency-client';
import { PendingButton } from '@/components/pending-button';

// PopLab's Instagram, as the team gave it. The agency package is sold through direct messages there.
export const POPLAB_INSTAGRAM_URL = 'https://www.instagram.com/poplab.team?dmpr=MTQwNWNqdWVtYTlpNw%3D%3D&utm_source=qr';

const items = ['item1', 'item2', 'item3', 'item4'] as const;

// Starting price of the package, as the team set it. Formatted like the Kaspi prices on /pricing.
export const START_PACKAGE_PRICE_KZT = 49990;

// Turnkey agency package «Старт». It is a service the team delivers, not a self-serve plan,
// so it shows a starting price but no pay button. A signed-in client leaves a request here: it becomes a deal in negotiation.
// The client's cabinet opens only after the team confirms the deal in the admin panel; until then the
// open request shows here and the client may withdraw it. Instagram stays as the second way to reach the team.
export async function ServicePackage({ signedIn = false, notice = null, status = noClientStatus }: {
  signedIn?: boolean; notice?: CabinetNotice | null; status?: ClientStatus;
}) {
  const { t, locale } = await getServerTranslator();
  const ok = notice === 'requested' || notice === 'withdrawn';
  const requestDate = status.request && !Number.isNaN(Date.parse(status.request.createdAt))
    ? new Intl.DateTimeFormat(locale, { day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'Asia/Almaty' }).format(new Date(status.request.createdAt))
    : null;
  return (
    <section className="service-package" aria-labelledby="service-package-title">
      <small>{t('package.eyebrow')}</small>
      <article className="service-package__card">
        <div className="service-package__intro">
          <h2 id="service-package-title">{t('package.start.title')}</h2>
          <p className="service-package__price">{t('package.start.price', { amount: new Intl.NumberFormat('ru-RU').format(START_PACKAGE_PRICE_KZT) })}</p>
          <p>{t('package.start.text')}</p>
        </div>
        <ul>
          {items.map(item => <li key={item}>{t(`package.start.${item}`)}</li>)}
        </ul>
        <div className="service-package__action">
          <p>{t('package.start.note')}</p>
          <a className="cta" href={POPLAB_INSTAGRAM_URL} target="_blank" rel="noopener noreferrer" aria-label={t('package.start.ctaLabel')}>
            <span>{t('package.start.cta')}</span><i className="icon ph ph-instagram-logo" aria-hidden="true" />
          </a>
        </div>
      </article>
      <div className="service-package__request" id="start-request">
        <h3>{t('package.request.title')}</h3>
        {notice && <p className={`auth-message ${ok ? 'success' : 'error'}`} role={ok ? 'status' : 'alert'}>{t(`cabinet.notice.${notice}`)}</p>}
        {!signedIn ? <p>
          {t('package.request.guest')}{' '}
          <Link className="text-button" href={'/login?next=%2Fpricing%23start-request' as Route}>{t('package.request.login')}</Link>
        </p> : status.request ? <div className="service-package__pending">
          <p>{requestDate ? t('package.request.pending', { date: requestDate }) : t('package.request.pendingNoDate')}</p>
          <p>{t('package.request.pendingHint')}</p>
          <form action={withdrawAgencyRequest}>
            <input type="hidden" name="dealId" value={status.request.id} />
            <button className="text-button agency-delete" type="submit">{t('cabinet.withdraw')}</button>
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
        {signedIn && status.hasCabinet && <p><Link className="text-button" href={'/cabinet' as Route}>{t('package.request.cabinet')}</Link></p>}
      </div>
    </section>
  );
}
