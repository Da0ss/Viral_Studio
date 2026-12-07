import type { MessageKey } from '@/lib/i18n/messages';

export interface UserRequestRow {
  id: string; reference: string; plan: string; amount_kzt: number; status: 'pending' | 'approved' | 'rejected'; needs_info: boolean;
  created_at: string; decided_at: string | null; receipt_count: number; unread_count: number;
}

/** What the user sees for one request: pending requests split by whether a receipt exists or the operator asked a question. */
export function requestStatusKey(request: Pick<UserRequestRow, 'status' | 'needs_info' | 'receipt_count'>): MessageKey {
  if (request.status === 'approved') return 'billing.requests.approved';
  if (request.status === 'rejected') return 'billing.requests.rejected';
  if (request.needs_info) return 'billing.requests.needsInfo';
  return request.receipt_count > 0 ? 'billing.requests.reviewing' : 'billing.requests.waitingReceipt';
}
