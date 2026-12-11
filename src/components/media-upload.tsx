'use client';
import { useId, useRef, useState, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import { mediaFormats, validateMediaMetadata, type MediaMetadataError } from '@/lib/media-file';
import { createUploadClient } from '@/lib/supabase/upload';
import { useI18n } from '@/components/locale-provider';

const metadataErrors: Record<MediaMetadataError, 'media.emptyFile' | 'media.tooLarge' | 'media.unsupportedFormat'> = {
  empty: 'media.emptyFile', tooLarge: 'media.tooLarge', unsupportedFormat: 'media.unsupportedFormat',
};

export function MediaUpload({ projects, versionTarget, onUploaded }: { projects: { id: string; name: string }[]; versionTarget?: { assetId: string; projectId: string }; onUploaded?: () => void }) {
  const { t } = useI18n();
  const router = useRouter();
  const busy = useRef(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [fileName, setFileName] = useState('');
  const fileId = useId();
  function clearRetryKey(key: string) {
    try { sessionStorage.removeItem(key); sessionStorage.removeItem(`${key}:pending`); } catch { /* Storage is optional. */ }
  }
  function completeUpload(form: HTMLFormElement, key: string) {
    clearRetryKey(key); form.reset();
    if (fileInput.current) fileInput.current.value = '';
    setFileName('');
    setMessage(t(versionTarget ? 'media.versionSuccess' : 'media.success')); router.refresh(); onUploaded?.();
  }
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy.current) return;
    const element = event.currentTarget;
    const data = new FormData(element);
    const file = fileInput.current?.files?.[0];
    const project = String(data.get('project') ?? '');
    setError(''); setMessage('');
    if (!versionTarget && !projects.some(item => item.id === project)) { setError(t('media.selectProject')); return; }
    if (!(file instanceof File)) { setError(t('media.chooseFile')); return; }
    const invalid = validateMediaMetadata(file.size, file.type);
    if (invalid) { setError(t(metadataErrors[invalid])); return; }
    let fingerprint: string;
    try {
      const fileHash = await crypto.subtle.digest('SHA-256', await file.arrayBuffer());
      fingerprint = Array.from(new Uint8Array(fileHash), byte => byte.toString(16).padStart(2, '0')).join('');
    } catch { setError(t('media.readError')); return; }
    if (busy.current) return;
    const retryKey = `media-upload:${project}:${versionTarget?.assetId ?? 'asset'}:${file.type}:${file.size}:${encodeURIComponent(file.name)}:${fingerprint}`;
    let idempotencyKey: string;
    try {
      idempotencyKey = sessionStorage.getItem(retryKey) ?? crypto.randomUUID();
      sessionStorage.setItem(retryKey, idempotencyKey);
    } catch { idempotencyKey = crypto.randomUUID(); }
    busy.current = true; setPending(true);
    try {
      let unresolved = false;
      try { unresolved = sessionStorage.getItem(`${retryKey}:pending`) === 'true'; } catch { /* Storage is optional. */ }
      if (unresolved) {
        const status = await fetch(`/api/projects/${project}/media`, { method: 'GET', headers: { 'Idempotency-Key': idempotencyKey, 'X-Content-SHA256': fingerprint }, signal: AbortSignal.timeout(20_000) });
        if (status.status === 202) {
          // Safely replay the same signed capability and ask the finalizer to
          // resolve an upload whose earlier acknowledgement may have been lost.
          setMessage(t('media.checkingPrevious'));
        }
        if (status.status === 410 || status.status === 409) {
          clearRetryKey(retryKey);
          setError(status.status === 410 ? t('media.uploadExpired') : t('media.keyMismatch'));
          return;
        }
        if (!status.ok) { setError(t('media.checkStateError')); return; }
        const outcome = await status.json();
        if (outcome.status === 'completed') { completeUpload(element, retryKey); return; }
        try { sessionStorage.removeItem(`${retryKey}:pending`); } catch { /* Storage is optional. */ }
      }
      const response = await fetch(`/api/projects/${project}/media`, {
        method: 'POST', headers: { 'Idempotency-Key': idempotencyKey, 'Content-Type': 'application/json' },
        signal: AbortSignal.timeout(45_000),
        body: JSON.stringify({ sha256: fingerprint, mimeType: file.type, fileName: file.name.slice(0, 255), size: file.size, ...(versionTarget ? { targetAssetId: versionTarget.assetId } : {}) }),
      });
      if (response.status === 202) {
        try { sessionStorage.setItem(`${retryKey}:pending`, 'true'); } catch { /* Storage is optional. */ }
        setError(t('media.processing'));
        return;
      }
      if (!response.ok) {
        // Do not display arbitrary proxy/hosting errors or HTML responses.
        if ([409, 410].includes(response.status)) {
          clearRetryKey(retryKey);
        }
        setError(response.status === 401 ? t('media.loginAgain') : response.status === 403 ? t('media.forbidden') : response.status === 413 ? t('media.serverLimit') : response.status === 429 ? `${t('media.quota')} ${t('media.quotaDetails')}` : response.status === 410 ? t('media.uploadExpired') : t('media.uploadFailed'));
        return;
      }
      const intent = await response.json();
      if (response.status === 201 && typeof intent.id === 'string') { completeUpload(element, retryKey); return; }
      if (response.status !== 200 || typeof intent.intentId !== 'string' || typeof intent.path !== 'string' || typeof intent.token !== 'string' || typeof intent.leaseToken !== 'string') throw new Error('Unexpected response');
      setMessage(t('media.uploading'));
      // Once Storage can have received the file, a retry must first reconcile
      // this intent, including when the final acknowledgement is lost.
      try { sessionStorage.setItem(`${retryKey}:pending`, 'true'); } catch { /* Storage is optional. */ }
      try {
        const { error: uploadError } = await createUploadClient().storage.from('project-media').uploadToSignedUrl(intent.path, intent.token, file, { contentType: file.type });
        const storageStatus = uploadError?.status ?? Number(uploadError?.statusCode);
        const duplicate = uploadError && 'code' in uploadError && ['ResourceAlreadyExists', 'KeyAlreadyExists'].includes(String(uploadError.code));
        if (uploadError && storageStatus >= 400 && storageStatus < 500 && storageStatus !== 409 && !duplicate) {
          setMessage(''); setError(t('media.uploadFailed')); return;
        }
      }
      catch { /* A lost/duplicate acknowledgement is resolved by server verification below. */ }
      const finalized = await fetch(`/api/projects/${project}/media/finalize`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        signal: AbortSignal.timeout(120_000),
        body: JSON.stringify({ intentId: intent.intentId, leaseToken: intent.leaseToken }),
      });
      if (finalized.status === 422) {
        clearRetryKey(retryKey); setError(t('media.verificationFailed')); return;
      }
      if (finalized.status === 202) {
        try { sessionStorage.setItem(`${retryKey}:pending`, 'true'); } catch { /* Storage is optional. */ }
        setMessage(t('media.received'));
        setError(t('media.retryCheck')); return;
      }
      if (finalized.status !== 201) {
        if (finalized.status === 410) clearRetryKey(retryKey);
        setMessage('');
        setError(finalized.status === 401 ? t('media.loginAgain') : finalized.status === 403 ? t('media.forbidden') : finalized.status === 410 ? t('media.uploadExpired') : t('media.confirmError'));
        return;
      }
      const result = await finalized.json();
      if (typeof result.id !== 'string') throw new Error('Unexpected finalization response');
      completeUpload(element, retryKey);
    } catch { setError(t('media.confirmError')); }
    finally { busy.current = false; setPending(false); }
  }
  if (!versionTarget && !projects.length) return <p>{t('media.noneAvailable')}</p>;
  return <form className="media-upload" id={versionTarget ? undefined : 'media-upload'} onSubmit={submit} aria-label={t(versionTarget ? 'media.addVersion' : 'media.formLabel')} aria-busy={pending}>
    <fieldset disabled={pending}><legend>{t(versionTarget ? 'media.addVersion' : 'media.uploadTitle')}</legend>
      {versionTarget ? <input type="hidden" name="project" value={versionTarget.projectId} /> : <label>{t('media.projectLabel')}<select name="project" required defaultValue=""><option value="" disabled>{t('media.chooseProject')}</option>{projects.map(item => <option value={item.id} key={item.id}>{item.name}</option>)}</select></label>}
      <div className="media-file"><label htmlFor={fileId}>{t('media.fileLabel')}</label>
        {/* The native input sits invisibly over the styled control, so clicks, keyboard and validation stay native. */}
        <span className="media-file__control">
          <input ref={fileInput} id={fileId} type="file" name="file" required accept={Object.keys(mediaFormats).join(',')} onChange={event => setFileName(event.currentTarget.files?.[0]?.name ?? '')} />
          <span className="media-file__button" aria-hidden="true">{t('media.chooseFileButton')}</span>
          <span className="media-file__name" aria-hidden="true">{fileName || t('media.noFileChosen')}</span>
        </span>
      </div>
      <p>{t('media.rules')}</p>
      <button type="submit" className="media-upload-submit" disabled={pending}>{pending ? t('media.uploadingLabel') : t(versionTarget ? 'media.addVersion' : 'media.uploadTitle')}</button>
    </fieldset>
    {error && <p role="alert">{error}</p>}{message && <p role="status">{message}</p>}
  </form>;
}
