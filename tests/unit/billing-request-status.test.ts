import { expect, it } from 'vitest';
import { requestStatusKey } from '@/lib/billing-request-status';

it('names the five user-facing statuses', () => {
  expect(requestStatusKey({ status: 'pending', needs_info: false, receipt_count: 0 })).toBe('billing.requests.waitingReceipt');
  expect(requestStatusKey({ status: 'pending', needs_info: false, receipt_count: 2 })).toBe('billing.requests.reviewing');
  expect(requestStatusKey({ status: 'pending', needs_info: true, receipt_count: 2 })).toBe('billing.requests.needsInfo');
  expect(requestStatusKey({ status: 'approved', needs_info: true, receipt_count: 0 })).toBe('billing.requests.approved');
  expect(requestStatusKey({ status: 'rejected', needs_info: false, receipt_count: 1 })).toBe('billing.requests.rejected');
});
