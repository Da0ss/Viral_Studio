'use client';

import { useActionState, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import type { Route } from 'next';
import { useRouter } from 'next/navigation';
import { cancelGeneration } from '@/actions/generation';
import { useI18n } from '@/components/locale-provider';
import { trackEvent } from '@/lib/analytics-events';

export function GenerationStatus({ jobId, status, dispatchState, canCancel }: {
  jobId: string;
  status: string;
  dispatchState: string;
  canCancel: boolean;
}) {
  const { t, tm } = useI18n();
  const router = useRouter();
  const [state, action, pending] = useActionState(cancelGeneration, {});
  const [connectionError, setConnectionError] = useState(false);
  // Track the finish only when this page saw the job active: opening an old job sends nothing.
  const previousStatus = useRef(status);
  useEffect(() => {
    const before = previousStatus.current;
    previousStatus.current = status;
    if (before !== 'queued' && before !== 'running') return;
    if (status === 'completed') trackEvent('generation_complete');
    else if (status === 'failed') trackEvent('generation_fail');
  }, [status]);
  useEffect(() => {
    if (status !== 'queued' && status !== 'running') return;
    let stopped = false;
    let inFlight = false;
    let controller: AbortController | undefined;
    const advance = async () => {
      if (stopped || inFlight) return;
      inFlight = true;
      controller = new AbortController();
      const timeout = window.setTimeout(() => controller?.abort(), 30_000);
      try {
        const response = await fetch(`/api/generations/${jobId}/advance`, { method: 'POST', cache: 'no-store', signal: controller.signal });
        if (!stopped) {
          setConnectionError(!response.ok);
          if (response.ok) router.refresh();
        }
      } catch {
        if (!stopped) setConnectionError(true);
      } finally { window.clearTimeout(timeout); inFlight = false; }
    };
    void advance();
    const timer = window.setInterval(() => { void advance(); }, 15_000);
    return () => { stopped = true; controller?.abort(); window.clearInterval(timer); };
  }, [jobId, router, status]);

  const isActive = status === 'queued' || status === 'running';
  const uncertain = dispatchState === 'uncertain';
  const statusKey = status === 'completed' ? 'succeeded' : status;
  const label = ['queued', 'running', 'succeeded', 'failed', 'cancelled'].includes(statusKey)
    ? t(`generation.status.${statusKey}` as 'generation.status.queued') : t('generation.statusUnknown');
  return <section className="generation-status" aria-live="polite">
    <p><strong>{label}</strong></p>
    {connectionError && isActive && <p role="alert">{t('generation.error')}</p>}
    {uncertain && <div role="alert"><p>{t('generation.uncertainNotice')}</p><p>{t('generation.uncertainHelp')}</p><p><Link href="/generations?status=uncertain">{t('generation.history')}</Link></p></div>}
    {status === 'failed' && <div role="alert" className="generation-status__failed"><p>{t('generation.status.unknownError')}</p>
      {canCancel && <Link className="cta" href={`/create?from=${jobId}` as Route}><span>{t('generation.tryAgain')}</span><i className="icon ph ph-arrow-right" aria-hidden="true" /></Link>}</div>}
    {status === 'running' && !uncertain && <p>{t('generation.runningNotice')}</p>}
    {canCancel && isActive && !uncertain && <form action={action}>
      <input type="hidden" name="jobId" value={jobId} />
      <button className="ghost-button" type="submit" disabled={pending}>{pending ? t('generation.submitting') : t('generation.cancel')}</button>
      {state.error && <p role="alert">{tm(state.error)}</p>}
      {state.jobId && <p role="status">{t('generation.cancelRequestedNotice')}</p>}
    </form>}
  </section>;
}
