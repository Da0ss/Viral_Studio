import { afterEach, beforeEach, expect, test, vi } from 'vitest';
const mocks = vi.hoisted(() => ({ auth: vi.fn(), cleanup: vi.fn(), reconcile: vi.fn(), generation: vi.fn(), email: vi.fn(), receipts: vi.fn() }));
vi.mock('@/lib/worker-authorization', () => ({ authorizeScheduledWorker: mocks.auth }));
vi.mock('@/lib/media-cleanup-adapter', () => ({ runOneMediaCleanup: mocks.cleanup }));
vi.mock('@/lib/media-upload-reconcile-adapter', () => ({ runOneMediaUploadReconcile: mocks.reconcile }));
vi.mock('@/lib/billing-email-adapter', () => ({ runOneBillingEmail: mocks.email }));
vi.mock('@/lib/billing-receipt-cleanup-adapter', () => ({ runOneBillingReceiptCleanup: mocks.receipts }));
vi.mock('@/lib/generation-worker', () => ({ runGenerationWorkerBatch: mocks.generation }));
import { GET } from '@/app/api/internal/workers/route';

beforeEach(() => {
  vi.resetAllMocks(); mocks.auth.mockReturnValue(200);
  for (const flag of ['MEDIA_CLEANUP_ENABLED', 'MEDIA_UPLOAD_RECONCILE_ENABLED', 'GENERATION_ENABLED']) vi.stubEnv(flag, 'true');
  mocks.cleanup.mockResolvedValue('empty'); mocks.reconcile.mockResolvedValue('completed'); mocks.generation.mockResolvedValue({ claimed: 0, advanced: 0 });
});
afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); });

test('does not call queues before authorization and marks response no-store', async () => {
  mocks.auth.mockReturnValue(401);
  const response = await GET(new Request('https://app.test/api/internal/workers'));
  expect(response.status).toBe(401);
  expect(response.headers.get('cache-control')).toBe('no-store');
  expect(mocks.cleanup).not.toHaveBeenCalled(); expect(mocks.generation).not.toHaveBeenCalled();
});

test('drains each enabled queue fairly and returns redacted structured counts', async () => {
  mocks.reconcile.mockResolvedValueOnce('completed').mockResolvedValue('empty');
  const response = await GET(new Request('https://app.test/api/internal/workers'));
  const body = await response.json();
  expect(response.status).toBe(200); expect(response.headers.get('cache-control')).toBe('no-store');
  expect(mocks.generation).toHaveBeenCalledWith(1, expect.any(Number));
  const deadlineAt = mocks.generation.mock.calls[0][1] as number;
  expect(mocks.cleanup).toHaveBeenCalledWith(deadlineAt);
  expect(mocks.reconcile).toHaveBeenCalledWith(deadlineAt);
  expect(mocks.cleanup).toHaveBeenCalledOnce(); expect(mocks.reconcile).toHaveBeenCalledTimes(2);
  expect(body).toMatchObject({ checked: 4, confirmed: true, counts: { started: 4, completed: 1, failed: 0 } });
  expect(body.correlationId).toMatch(/^[0-9a-f-]{36}$/);
});

test('generation drains up to 16 items per run while other queues keep the default cap', async () => {
  mocks.generation.mockResolvedValue({ claimed: 1, advanced: 1, skipped: 0 });
  mocks.cleanup.mockResolvedValue('completed'); mocks.reconcile.mockResolvedValue('completed');
  const response = await GET(new Request('https://app.test/api/internal/workers'));
  expect(response.status).toBe(200);
  expect(mocks.generation).toHaveBeenCalledTimes(16);
  expect(mocks.cleanup).toHaveBeenCalledTimes(4);
});

test('generation stops being admitted once under 40s of the work budget remains', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(0);
  mocks.generation.mockImplementation(async () => { vi.setSystemTime(65_000); return { claimed: 1, advanced: 1, skipped: 0 }; });
  const body = await (await GET(new Request('https://app.test/api/internal/workers'))).json();
  vi.useRealTimers();
  expect(mocks.generation).toHaveBeenCalledTimes(1);
  expect(body.counts.queues.generation).toMatchObject({ started: 1, skippedDeadline: 1 });
});

test('reports failure generically while allowing other queues to drain', async () => {
  const logs = vi.spyOn(console, 'info').mockImplementation(() => undefined);
  mocks.cleanup.mockRejectedValue(new Error('private secret'));
  mocks.reconcile.mockResolvedValueOnce('completed').mockResolvedValue('empty');
  const response = await GET(new Request('https://app.test/api/internal/workers'));
  expect(response.status).toBe(503);
  expect(await response.json()).toMatchObject({ checked: 4, confirmed: false, counts: { failed: 1 } });
  expect(mocks.reconcile).toHaveBeenCalledTimes(2);
  expect(JSON.stringify(logs.mock.calls)).not.toContain('private secret');
  expect(JSON.parse(logs.mock.calls.at(-1)![0])).toMatchObject({ event: 'worker_batch_finished', counts: { started: 4, failed: 1 } });
});

test('does not invoke queues when all workers are disabled', async () => {
  for (const flag of ['MEDIA_CLEANUP_ENABLED', 'MEDIA_UPLOAD_RECONCILE_ENABLED', 'GENERATION_ENABLED']) vi.stubEnv(flag, 'false');
  const response = await GET(new Request('https://app.test/api/internal/workers'));
  expect(response.status).toBe(503); expect(response.headers.get('cache-control')).toBe('no-store');
  expect(mocks.cleanup).not.toHaveBeenCalled(); expect(mocks.reconcile).not.toHaveBeenCalled(); expect(mocks.generation).not.toHaveBeenCalled();
});

test('lease-race skips return 200 with skipped counts, a failed job still returns 503', async () => {
  mocks.generation.mockResolvedValueOnce({ claimed: 1, advanced: 0, skipped: 1 }).mockResolvedValue({ claimed: 0, advanced: 0, skipped: 0 });
  const ok = await GET(new Request('https://app.test/api/internal/workers'));
  expect(ok.status).toBe(200);
  expect(await ok.json()).toMatchObject({ confirmed: true, counts: { failed: 0, skipped: 1 } });
  mocks.generation.mockReset(); mocks.generation.mockResolvedValue({ claimed: 1, advanced: 0, skipped: 0 });
  const bad = await GET(new Request('https://app.test/api/internal/workers'));
  expect(bad.status).toBe(503);
  expect(await bad.json()).toMatchObject({ confirmed: false, counts: { failed: 1, skipped: 0 } });
});

test('billing email queue runs only when switched on with a key and a sender', async () => {
  for (const flag of ['MEDIA_CLEANUP_ENABLED', 'MEDIA_UPLOAD_RECONCILE_ENABLED', 'GENERATION_ENABLED']) vi.stubEnv(flag, 'false');
  mocks.email.mockResolvedValue('empty');
  vi.stubEnv('BILLING_EMAIL_ENABLED', 'true'); vi.stubEnv('RESEND_API_KEY', 'k');
  // Sender missing: no queue at all.
  expect((await GET(new Request('https://app.test/api/internal/workers'))).status).toBe(503);
  expect(mocks.email).not.toHaveBeenCalled();
  vi.stubEnv('BILLING_EMAIL_FROM', 'VIRAL Studio <billing@example.test>');
  const response = await GET(new Request('https://app.test/api/internal/workers'));
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({ counts: { queues: { billing_email: { started: 1, empty: 1 } } } });
  expect(mocks.email).toHaveBeenCalledOnce();
  vi.stubEnv('BILLING_EMAIL_ENABLED', 'false');
  mocks.email.mockClear();
  expect((await GET(new Request('https://app.test/api/internal/workers'))).status).toBe(503);
  expect(mocks.email).not.toHaveBeenCalled();
});

test('billing receipt cleanup queue runs only when its flag is true', async () => {
  for (const flag of ['MEDIA_CLEANUP_ENABLED', 'MEDIA_UPLOAD_RECONCILE_ENABLED', 'GENERATION_ENABLED']) vi.stubEnv(flag, 'false');
  mocks.receipts.mockResolvedValue('empty');
  vi.stubEnv('BILLING_RECEIPT_CLEANUP_ENABLED', 'false');
  expect((await GET(new Request('https://app.test/api/internal/workers'))).status).toBe(503);
  expect(mocks.receipts).not.toHaveBeenCalled();
  vi.stubEnv('BILLING_RECEIPT_CLEANUP_ENABLED', 'true');
  const response = await GET(new Request('https://app.test/api/internal/workers'));
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({ counts: { queues: { billing_receipt_cleanup: { started: 1, empty: 1 } } } });
  expect(mocks.receipts).toHaveBeenCalledWith(expect.any(Number));
});
