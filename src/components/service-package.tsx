import Link from 'next/link';
import type { Route } from 'next';
import { getServerTranslator } from '@/lib/i18n/server';

// PopLab's Instagram, as the team gave it. The agency package is sold through direct messages there.
export const POPLAB_INSTAGRAM_URL = 'https://www.instagram.com/poplab.team?dmpr=MTQwNWNqdWVtYTlpNw%3D%3D&utm_source=qr';

const items = ['item1', 'item2', 'item3', 'item4'] as const;

// Starting price of the package, as the team set it. Formatted like the Kaspi prices on /pricing.
export const START_PACKAGE_PRICE_KZT = 49990;

// Turnkey agency package «Старт». It is a service the team delivers, not a self-serve plan,
// so it shows a starting price but no pay button. The request form lives in the client's cabinet (/cabinet);
// this card only links to it (a guest is sent to sign in first). Instagram stays as the second way to reach the team.
export async function ServicePackage() {
  const { t } = await getServerTranslator();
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
          <Link className="text-button" href={'/cabinet#start-request' as Route}>{t('package.start.cabinetLink')}</Link>
        </div>
      </article>
    </section>
  );
}
