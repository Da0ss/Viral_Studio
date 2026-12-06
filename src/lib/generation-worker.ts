import 'server-only';

import { createHash } from 'node:crypto';
import { createAdminClient } from '@/lib/supabase/admin';
import { VIDEO_MODEL, VIDEO_PROVIDER, VideoProviderError } from '@/lib/huggingface-video';
import { adapterFor } from '@/lib/video-providers';

const maxBatchSize = 8;
const backoffSeconds = (attempt: number) => Math.min(300, 5 * 2 ** Math.min(6, Math.max(0, attempt - 1)));

type ClaimedJob = {
  job_id: string;
  dispatch_state: 'submitting' | 'submitted' | 'polling' | 'cancelling';
  lease_token: string;
  project_id: string;
  requested_by: string;
  prompt: string;
  provider_request_path: string | null;
  cancel_requested: boolean;
  output_storage_path: string | null;
  provider?: string | null;
  model?: string | null;
};

// A cancel that keeps failing must not loop forever; past this window the job goes to `uncertain`
// (reservation kept) for manual reconciliation. At the 10 s backoff this is roughly 90 retries.
const cancelRetryWindowMs = 15 * 60_000;

const codeOf = (error: unknown) => error instanceof VideoProviderError ? error.code : 'temporary';
const enabled = () => process.env.GENERATION_ENABLED === 'true';

/**
 * ok: the step was applied. skipped: the RPC answered without error but matched no row (lease lost
 * or the job was finalized by a concurrent worker/cancel): an expected race. failed: the RPC errored.
 */
type StepResult = 'ok' | 'skipped' | 'failed';

function skipped(jobId: string, rpc: string): StepResult {
  // Identifiers only: never log prompts, provider bodies or secrets.
  console.warn('[generation] skipped', { jobId, rpc });
  return 'skipped';
}

async function acknowledged(admin: ReturnType<typeof createAdminClient>, name: string, args: Record<string, unknown>): Promise<StepResult> {
  const { data, error } = await admin.rpc(name, args);
  if (error) return 'failed';
  return data === true ? 'ok' : skipped(String(args.target_job), name);
}

async function isCompleted(admin: ReturnType<typeof createAdminClient>, id: string) {
  const { data } = await admin.from('generation_jobs').select('status').eq('id', id).maybeSingle();
  return data?.status === 'completed';
}

async function cancelRetryExhausted(admin: ReturnType<typeof createAdminClient>, id: string) {
  const { data } = await admin.from('generation_jobs').select('cancel_requested_at').eq('id', id).maybeSingle();
  const requestedAt = data?.cancel_requested_at ? Date.parse(String(data.cancel_requested_at)) : Number.NaN;
  return Number.isFinite(requestedAt) && Date.now() - requestedAt > cancelRetryWindowMs;
}

async function retryCancel(admin: ReturnType<typeof createAdminClient>, id: string, leaseToken: string) {
  if (await cancelRetryExhausted(admin, id)) {
    return acknowledged(admin, 'mark_generation_uncertain', { target_job: id, token: leaseToken, error_code: 'cancel_retry_exhausted' });
  }
  return acknowledged(admin, 'retry_generation_poll', {
    target_job: id, token: leaseToken, delay_seconds: backoffSeconds(2), error_code: 'cancel_retry',
  });
}

/**
 * Retry of a step after the provider result exists (download, storage, finalize). A cancelling job
 * shares the cancel_retry window: past it the job goes to `uncertain` (reservation kept) instead of
 * looping forever. Other jobs retry as before.
 */
async function retryStep(
  admin: ReturnType<typeof createAdminClient>, id: string, leaseToken: string, cancelling: boolean,
  delaySeconds: number, errorCode: string,
) {
  if (cancelling && await cancelRetryExhausted(admin, id)) {
    return acknowledged(admin, 'mark_generation_uncertain', { target_job: id, token: leaseToken, error_code: 'cancel_retry_exhausted' });
  }
  return acknowledged(admin, 'retry_generation_poll', { target_job: id, token: leaseToken, delay_seconds: delaySeconds, error_code: errorCode });
}

async function advance(admin: ReturnType<typeof createAdminClient>, job: ClaimedJob, deadlineAt?: number): Promise<StepResult> {
  const { job_id: id, lease_token: leaseToken } = job;
  // Before the multimodel migration the claim RPCs omit provider/model; hosted CHECKs pin every
  // row to the legacy pair. Only an absent field falls back; explicit null/other stays unsupported.
  const adapter = adapterFor(
    job.provider === undefined ? VIDEO_PROVIDER : job.provider,
    job.model === undefined ? VIDEO_MODEL : job.model,
  );
  if (job.dispatch_state === 'submitting') {
    if (job.cancel_requested) {
      return acknowledged(admin, 'finish_generation_pre_submit_cancel', { target_job: id, token: leaseToken });
    }
    if (!adapter) {
      return acknowledged(admin, 'finish_generation_without_charge', { target_job: id, token: leaseToken, error_code: 'model_unsupported' });
    }
    if (!adapter.submitAvailable()) {
      return acknowledged(admin, 'finish_generation_without_charge', { target_job: id, token: leaseToken, error_code: 'multimodel_disabled' });
    }
    const { data: authorized, error: authorizationError } = await admin.rpc('authorize_generation_dispatch', {
      target_job: id, token: leaseToken,
    });
    if (authorizationError || authorized !== true) {
      if (authorizationError) return 'failed';
      if (await isCompleted(admin, id)) return 'ok';
      const { data: state } = await admin.from('generation_jobs').select('status,dispatch_state,last_error_code').eq('id', id).maybeSingle();
      // The dispatch gate also finalizes (no charge) queued jobs whose catalog model was disabled.
      const finalized = state?.status === 'cancelled' || (state?.status === 'failed' && state?.dispatch_state === 'finalized');
      return finalized ? 'ok' : skipped(id, 'authorize_generation_dispatch');
    }
    try {
      const { requestPath, requestId } = await adapter.submit(job.prompt, deadlineAt, id);
      // Never log prompt text or provider bodies.
      console.info(JSON.stringify({ event: 'generation.submitted', jobId: id, model: job.model, requestId: requestId ?? null }));
      const { data, error } = await admin.rpc('record_generation_submission', {
        target_job: id, token: leaseToken, request_path: requestPath,
      });
      if (error || data !== true) {
        // The external request may already be accepted. Leave the row for the
        // expired-lease guard to classify as uncertain; never resubmit it.
        return acknowledged(admin, 'mark_generation_uncertain', { target_job: id, token: leaseToken, error_code: 'submit_ack_persist_failed' });
      }
      return 'ok';
    } catch (error) {
      const code = codeOf(error);
      if (error instanceof VideoProviderError && (code === 'rejected' || code === 'unconfigured')) {
        return acknowledged(admin, 'finish_generation_without_charge', { target_job: id, token: leaseToken, error_code: code });
      } else {
        return acknowledged(admin, 'mark_generation_uncertain', { target_job: id, token: leaseToken, error_code: code });
      }
    }
  }

  const requestPath = job.provider_request_path;
  if (!requestPath) {
    return acknowledged(admin, 'mark_generation_uncertain', { target_job: id, token: leaseToken, error_code: 'provider_path_missing' });
  }
  if (!adapter) {
    // Already submitted to an unknown provider: keep the reservation, never guess.
    return acknowledged(admin, 'mark_generation_uncertain', { target_job: id, token: leaseToken, error_code: 'model_unsupported' });
  }
  const cancelling = job.dispatch_state === 'cancelling' || job.cancel_requested;
  if (cancelling) {
    try {
      await adapter.cancel(requestPath, deadlineAt);
      return acknowledged(admin, 'finish_generation_cancel', { target_job: id, token: leaseToken });
    } catch (error) {
      // The provider already made the video: fall through to the normal poll/save/charge path.
      if (codeOf(error) !== 'already_completed') return retryCancel(admin, id, leaseToken);
    }
  }

  let result;
  try {
    result = await adapter.poll(requestPath, deadlineAt);
  } catch (error) {
    const code = codeOf(error);
    if (code === 'temporary' || code === 'unconfigured') {
      if (cancelling) return retryCancel(admin, id, leaseToken);
      return acknowledged(admin, 'retry_generation_poll', {
        target_job: id, token: leaseToken, delay_seconds: backoffSeconds(2), error_code: code,
      });
    } else {
      return acknowledged(admin, 'finish_generation_failure', { target_job: id, token: leaseToken, error_code: code });
    }
  }
  if (result.status === 'pending') {
    if (cancelling) return retryCancel(admin, id, leaseToken);
    return acknowledged(admin, 'retry_generation_poll', {
      target_job: id, token: leaseToken, delay_seconds: backoffSeconds(1), error_code: null,
    });
  }

  const { data: resultLease, error: resultLeaseError } = await admin.rpc('extend_generation_lease', {
    target_job: id, token: leaseToken,
  });
  if (resultLeaseError) return 'failed';
  if (resultLease !== true) return skipped(id, 'extend_generation_lease');

  let bytes: Uint8Array;
  try {
    bytes = await adapter.download(result.url, deadlineAt);
  } catch (error) {
    const code = codeOf(error);
    if (code === 'temporary') return retryStep(admin, id, leaseToken, cancelling, backoffSeconds(2), code);
    return acknowledged(admin, 'finish_generation_failure', { target_job: id, token: leaseToken, error_code: code });
  }

  const { data: path, error: pathError } = await admin.rpc('prepare_generation_output', { target_job: id, token: leaseToken });
  if (pathError) return 'failed';
  if (typeof path !== 'string') return skipped(id, 'prepare_generation_output');
  const { data: uploadLease, error: uploadLeaseError } = await admin.rpc('extend_generation_lease', {
    target_job: id, token: leaseToken,
  });
  if (uploadLeaseError) return 'failed';
  if (uploadLease !== true) return skipped(id, 'extend_generation_lease');
  const storage = admin.storage.from('project-media');
  // A prior worker may have uploaded bytes and died before the DB commit. Keep
  // the canonical object immutable; conflicts are verified below, never replaced.
  const { error: uploadError } = await storage.upload(path, bytes, {
    contentType: 'video/mp4', upsert: false, cacheControl: '3600',
  });
  if (uploadError) {
    const { data: existing, error: readError } = await storage.download(path);
    if (readError || !existing) {
      return retryStep(admin, id, leaseToken, cancelling, 30, 'storage_retry');
    }
    if (existing.size !== bytes.byteLength || existing.size > 50 * 1024 * 1024) {
      return retryStep(admin, id, leaseToken, cancelling, 60, 'output_conflict');
    }
    const existingBytes = new Uint8Array(await existing.arrayBuffer());
    const hash = (value: Uint8Array) => createHash('sha256').update(value).digest('hex');
    if (hash(existingBytes) !== hash(bytes)) {
      return retryStep(admin, id, leaseToken, cancelling, 60, 'output_conflict');
    }
  }
  const { data: finalizeLease, error: finalizeLeaseError } = await admin.rpc('extend_generation_lease', {
    target_job: id, token: leaseToken,
  });
  if (finalizeLeaseError) return 'failed';
  if (finalizeLease !== true) return skipped(id, 'extend_generation_lease');
  const { data: assetId, error: completeError } = await admin.rpc('finish_generation_success', {
    target_job: id, token: leaseToken, output_size_bytes: bytes.byteLength,
  });
  if (completeError || !assetId) {
    // An RPC can commit while its response is lost. Preserve immutable bytes;
    // the next fenced lease checks the row and safely retries finalization.
    if (await isCompleted(admin, id)) return 'ok';
    return retryStep(admin, id, leaseToken, cancelling, 30, 'database_finalize_retry');
  }
  return 'ok';
}

/** Called by the exact-auth cron aggregator. The feature flag is fail-closed. */
export async function runGenerationWorkerBatch(batchSize = 1, deadlineAt?: number): Promise<{ claimed: number; advanced: number; skipped: number }> {
  if (!enabled()) return { claimed: 0, advanced: 0, skipped: 0 };
  if (!Number.isInteger(batchSize) || batchSize < 1 || batchSize > maxBatchSize) throw new Error('Invalid generation worker batch size.');
  const admin = createAdminClient({ requestTimeoutMs: 30_000, ...(deadlineAt === undefined ? {} : { deadlineAt }) });
  const { data, error } = await admin.rpc('claim_generation_jobs', { batch_size: batchSize });
  if (error) throw new Error('Could not claim generation jobs.');
  const jobs = (data ?? []) as ClaimedJob[];
  let advanced = 0;
  let skippedJobs = 0;
  for (const job of jobs) {
    const step = await advance(admin, job, deadlineAt);
    if (step === 'ok') advanced += 1;
    if (step === 'skipped') skippedJobs += 1;
  }
  return { claimed: jobs.length, advanced, skipped: skippedJobs };
}

/** User detail polling: RLS is checked by the route before this service-role claim. */
export async function advanceGenerationJob(jobId: string, viewerId: string): Promise<boolean> {
  if (!enabled()) return false;
  const admin = createAdminClient({ requestTimeoutMs: 30_000 });
  const { data, error } = await admin.rpc('claim_generation_job_for_view', { target_job: jobId, viewer_id: viewerId });
  if (error) throw new Error('Could not advance this generation.');
  const jobs = (data ?? []) as ClaimedJob[];
  for (const job of jobs) if (await advance(admin, job) === 'ok') return true;
  return false;
}
