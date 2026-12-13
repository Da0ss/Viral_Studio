'use client';
import { useActionState, useEffect, useRef } from 'react';
import { deleteMedia, prepareMediaDownload } from '@/actions/media';
import { useI18n } from '@/components/locale-provider';
import { trackEvent } from '@/lib/analytics-events';

export function MediaDownload({ id, canDelete }: { id: string; canDelete: boolean }) {
  const { t, tm } = useI18n();
  const [state, action, pending] = useActionState(prepareMediaDownload, {});
  const [deleteState, deleteAction, deletePending] = useActionState(deleteMedia, {});
  const started = useRef<string | undefined>(undefined);
  // One click downloads: the signed link is opened as soon as it arrives. The link below stays as a fallback.
  useEffect(() => {
    if (!state.url || started.current === state.url) return;
    started.current = state.url;
    trackEvent('video_download');
    const link = document.createElement('a');
    link.href = state.url;
    link.rel = 'noreferrer';
    document.body.appendChild(link);
    link.click();
    link.remove();
  }, [state.url]);
  return <div>
    <form action={action}>
      <input type="hidden" name="assetId" value={id} />
      <button type="submit" className="ghost-button" disabled={pending}>{pending ? t('media.preparingDownload') : t('media.prepareDownload')}</button>
      {!pending && state.url && <p><small>{t('media.downloadStarted')} </small><a className="media-download__link" href={state.url} rel="noreferrer">{t('media.downloadFallback')}</a></p>}
      {state.error && <p role="alert">{tm(state.error)}</p>}
    </form>
    {canDelete && <form action={deleteAction} onSubmit={event => { if (!window.confirm(t('media.deleteConfirm'))) event.preventDefault(); }}>
      <input type="hidden" name="assetId" value={id} />
      <input type="hidden" name="confirmation" value="delete" />
      <button type="submit" className="text-button danger" disabled={deletePending}>{deletePending ? t('media.deleting') : t('media.deleteMaterial')}</button>
      {deleteState.error && <p role="alert">{tm(deleteState.error)}</p>}
      {deleteState.success && <p role="status">{tm(deleteState.success)}</p>}
    </form>}
  </div>;
}
