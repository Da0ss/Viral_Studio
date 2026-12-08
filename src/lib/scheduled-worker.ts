export type ScheduledWorkerQueue = {
  name: 'media_cleanup' | 'media_upload_reconcile' | 'generation' | 'billing_email' | 'billing_receipt_cleanup';
  /** Conservative admission reserve for one claim plus its work. */
  reserveMs: number;
  /** Per-queue cap on started items; falls back to the drain-wide maxItemsPerQueue. */
  maxItems?: number;
  runOne: (deadlineAt: number) => Promise<unknown>;
};

export type QueueCounts = { started: number; confirmed: number; failed: number; skipped: number; empty: number; skippedDeadline: number };
export type DrainResult = { queues: Record<string, QueueCounts>; started: number; confirmed: number; failed: number; skipped: number; deadlineReached: boolean };

const outcomes = new Set(['completed', 'retry_scheduled']);

type Outcome = { outcome: 'confirmed' | 'empty' | 'failed'; skipped: number };

/**
 * Batch results: every claimed job must be advanced or skipped. `skipped` is an expected race (lease
 * lost to a concurrent worker); any job that is neither advanced nor skipped is a real failure.
 */
function outcomeConfirmed(value: unknown): Outcome {
  if (value === 'empty') return { outcome: 'empty', skipped: 0 };
  if (outcomes.has(String(value))) return { outcome: 'confirmed', skipped: 0 };
  if (value && typeof value === 'object' && 'claimed' in value && 'advanced' in value) {
    const { claimed, advanced, skipped = 0 } = value as { claimed: unknown; advanced: unknown; skipped?: unknown };
    if (typeof claimed !== 'number' || typeof advanced !== 'number' || typeof skipped !== 'number' ||
      !Number.isSafeInteger(claimed) || !Number.isSafeInteger(advanced) || !Number.isSafeInteger(skipped) ||
      claimed < 0 || advanced < 0 || skipped < 0 || advanced + skipped !== claimed) return { outcome: 'failed', skipped: 0 };
    return { outcome: claimed === 0 ? 'empty' : 'confirmed', skipped };
  }
  return { outcome: 'failed', skipped: 0 };
}

/** Round-robin queue drain. Admission closes before the hard function deadline. */
export async function drainScheduledWorkers(input: {
  queues: ScheduledWorkerQueue[];
  deadlineAt: number;
  now?: () => number;
  maxItemsPerQueue?: number;
}): Promise<DrainResult> {
  const now = input.now ?? Date.now;
  const maxItems = input.maxItemsPerQueue ?? 4;
  const counts: Record<string, QueueCounts> = Object.fromEntries(input.queues.map(({ name }) => [name, {
    started: 0, confirmed: 0, failed: 0, skipped: 0, empty: 0, skippedDeadline: 0,
  }]));
  const active = new Set(input.queues.map(({ name }) => name));
  let started = 0;
  let confirmed = 0;
  let failed = 0;
  let skipped = 0;
  let deadlineReached = false;

  while (active.size > 0) {
    let madeAttempt = false;
    for (const queue of input.queues) {
      if (!active.has(queue.name)) continue;
      if (counts[queue.name].started >= (queue.maxItems ?? maxItems)) { active.delete(queue.name); continue; }
      if (input.deadlineAt - now() < queue.reserveMs) {
        counts[queue.name].skippedDeadline += 1;
        deadlineReached = true;
        active.delete(queue.name);
        continue;
      }
      madeAttempt = true;
      started += 1;
      counts[queue.name].started += 1;
      let result: Outcome;
      try { result = outcomeConfirmed(await queue.runOne(input.deadlineAt)); }
      catch { result = { outcome: 'failed', skipped: 0 }; }
      const { outcome } = result;
      skipped += result.skipped; counts[queue.name].skipped += result.skipped;
      if (outcome === 'confirmed') { confirmed += 1; counts[queue.name].confirmed += 1; }
      if (outcome === 'empty') { counts[queue.name].empty += 1; active.delete(queue.name); }
      if (outcome === 'failed') { failed += 1; counts[queue.name].failed += 1; active.delete(queue.name); }
    }
    if (!madeAttempt) break;
  }

  return { queues: counts, started, confirmed, failed, skipped, deadlineReached };
}
