import 'server-only';
import { z } from 'zod';
import { createAdminClient } from '@/lib/supabase/admin';
import { receiptBucket } from '@/lib/billing-receipt';

const claimSchema = z.object({
  id: z.string().uuid(),
  lease_token: z.string().uuid(),
  attachment_path: z.string().regex(/^[0-9a-f-]{36}\/[0-9a-f-]{36}\/[A-Za-z0-9][A-Za-z0-9._-]{0,100}$/),
  attempts: z.number().int().min(1),
});
type Claim = z.infer<typeof claimSchema>;

const receiptBatch = 20;
const orphanBatch = 100;
const pruneBatch = 500;

/** A storage error that only says the object is not there already means the goal is reached. */
function isMissing(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const { status, statusCode, message } = error as { status?: unknown; statusCode?: unknown; message?: unknown };
  return status === 404 || statusCode === 404 || statusCode === '404' || (typeof message === 'string' && /not.?found/i.test(message));
}

async function removeObjects(client: ReturnType<typeof createAdminClient>, paths: string[]): Promise<boolean> {
  try {
    const { error } = await client.storage.from(receiptBucket).remove(paths);
    return !error || isMissing(error);
  } catch { return false; }
}

/**
 * One scheduled run of the receipt retention job: purge receipts of requests decided more than 90 days ago,
 * remove orphan objects, prune old email outbox rows. Logs counts only (never paths, user ids or addresses).
 * Returns 'empty' when there was nothing to do, otherwise the batch shape the worker drain understands:
 * every unit of work is either advanced or skipped (lease lost to another worker); a failure to record a
 * result or to remove orphans throws, so the queue reports a failure.
 */
export async function runOneBillingReceiptCleanup(deadlineAt?: number): Promise<'empty' | { claimed: number; advanced: number; skipped: number }> {
  const client = createAdminClient({ requestTimeoutMs: 20_000, ...(deadlineAt === undefined ? {} : { deadlineAt }) });
  const claimResponse = await Promise.resolve(client.rpc('billing_receipt_claim', { batch_size: receiptBatch, lease_seconds: 300 }))
    .catch(() => ({ data: null, error: true }));
  if (claimResponse.error || !Array.isArray(claimResponse.data)) throw new Error('Receipt claim failed');

  const valid: Claim[] = [];
  let skipped = 0;
  let claimed = 0;
  for (const row of claimResponse.data) {
    claimed += 1;
    const parsed = claimSchema.safeParse(row);
    if (parsed.success) { valid.push(parsed.data); continue; }
    const id = row && typeof row === 'object' ? (row as { id?: unknown; lease_token?: unknown }) : {};
    if (typeof id.id === 'string' && typeof id.lease_token === 'string') {
      const { data, error } = await client.rpc('billing_receipt_finish', { message_id: id.id, token: id.lease_token, failure: 'invalid_row' });
      if (error) throw new Error('Receipt acknowledgement failed');
      if (data !== true) skipped += 1;
    } else throw new Error('Invalid receipt claim');
  }

  let storageFailed = 0;
  if (valid.length > 0) {
    // One request for the batch; a missing object is not an error. If it fails, every claim is released with a backoff.
    const removed = await removeObjects(client, valid.map(row => row.attachment_path));
    for (const row of valid) {
      const { data, error } = await client.rpc('billing_receipt_finish', {
        message_id: row.id, token: row.lease_token, failure: removed ? null : 'storage_failed',
      });
      if (error || typeof data !== 'boolean') throw new Error('Receipt acknowledgement failed');
      if (!data) skipped += 1;
    }
    if (!removed) storageFailed = valid.length;
  }

  const prune = await Promise.resolve(client.rpc('billing_email_prune', { batch_size: pruneBatch })).catch(() => ({ data: null, error: true }));
  if (prune.error || typeof prune.data !== 'number') throw new Error('Email prune failed');
  const pruned = prune.data;

  let orphanCount = 0;
  let orphanFailed = false;
  const orphans = await Promise.resolve(client.rpc('billing_receipt_orphans', { batch_size: orphanBatch })).catch(() => ({ data: null, error: true }));
  if (orphans.error || !Array.isArray(orphans.data)) orphanFailed = true;
  else {
    const names = orphans.data.map((row: unknown) => (row && typeof row === 'object' ? (row as { name?: unknown }).name : null)).filter((name): name is string => typeof name === 'string');
    if (names.length > 0) {
      if (await removeObjects(client, names)) orphanCount = names.length; else orphanFailed = true;
    }
  }

  console.info(JSON.stringify({ event: 'billing_receipt_cleanup', claimed, purged: valid.length - storageFailed,
    storageFailed, skipped, orphansRemoved: orphanCount, emailsPruned: pruned, orphanFailed }));
  if (orphanFailed) throw new Error('Orphan cleanup failed');

  const units = claimed + orphanCount + pruned;
  if (units === 0) return 'empty';
  return { claimed: units, advanced: units - skipped, skipped };
}
