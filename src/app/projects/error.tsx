'use client';
import Link from 'next/link';
import { useI18n } from '@/components/locale-provider';
export default function ProjectsError({ reset }: { error: Error; reset: () => void }) {
  const { t } = useI18n();
  return <main className="page loading-page"><h1>{t('projects.loadError')}</h1>
    <div className="page-actions">
      <button className="cta" type="button" onClick={reset}><span>{t('common.retry')}</span><i className="icon ph ph-arrow-right" aria-hidden="true" /></button>
      <Link className="ghost-button" href="/">{t('common.home')}</Link>
    </div>
  </main>;
}
