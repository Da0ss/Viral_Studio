'use client';

import Link from 'next/link';
import { useI18n } from '@/components/locale-provider';

export default function ErrorPage({ reset }: { error: Error & { digest?: string }; reset: () => void }) {
  const { t } = useI18n();
  return <main className="page auth-page"><section>
    <small>{t('error.eyebrow')}</small>
    <h1>{t('error.titleLine1')}<br />{t('error.titleLine2')}</h1>
    <p className="subtitle">{t('error.subtitle')}</p>
    <div className="page-actions">
      <button className="cta" type="button" onClick={reset}><span>{t('common.retry')}</span><i className="icon ph ph-arrow-right" aria-hidden="true" /></button>
      <Link className="ghost-button" href="/">{t('common.home')}</Link>
    </div>
  </section></main>;
}
