'use client';

import Link from 'next/link';
import { useI18n } from '@/components/locale-provider';

export default function ChatError({ reset }: { error: Error & { digest?: string }; reset: () => void }) {
  const { t } = useI18n();
  return <main className="page migration-page chat-page"><small>{t('chat.eyebrow')}</small><h1>{t('projects.loadError')}</h1><p className="subtitle">{t('chat.openFailed')}</p>
    <div className="page-actions">
      <button className="cta" type="button" onClick={reset}><span>{t('common.retry')}</span><i className="icon ph ph-arrow-right" aria-hidden="true" /></button>
      <Link className="ghost-button" href="/projects">{t('common.toProjects')}</Link>
    </div>
  </main>;
}
