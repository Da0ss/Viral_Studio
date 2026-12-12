'use server';

import { revalidatePath } from 'next/cache';
import { createClient } from '@/lib/supabase/server';
import { createAdminClient } from '@/lib/supabase/admin';
import {
  buildReceiptPath, hasReceiptSignature, isReceiptMime, maxReceiptBytes, maxReceiptCommentLength, receiptBucket,
} from '@/lib/billing-receipt';
import { isPaidPlan } from '@/lib/billing-plans';
import { isUuid } from '@/lib/uuid';

export type ReceiptActionState = { error?: string; ok?: boolean };


// Database refusals of billing_add_receipt, by SQLSTATE.
const rpcErrors: Record<string, string> = {
  P0002: 'msg.billing.receiptNotFound',
  P0001: 'msg.billing.receiptNotPending',
  P0430: 'msg.billing.receiptTooMany',
  P0429: 'msg.billing.receiptRateLimited',
  '22023': 'msg.billing.receiptBad',
};

/**
 * Kaspi: the signed-in user attaches a payment receipt to their pending request.
 * The file goes to the private bucket first; if the database refuses it, the object is removed again.
 * Never logs file contents, file names or the comment.
 */
export async function uploadKaspiReceipt(_previous: ReceiptActionState, form: FormData): Promise<ReceiptActionState> {
  const requestId = String(form.get('requestId') ?? '');
  const file = form.get('file');
  const rawComment = form.get('comment');
  const comment = typeof rawComment === 'string' ? rawComment.trim() : '';
  if (!isUuid(requestId) || !(file instanceof File) || file.size <= 0 || comment.length > maxReceiptCommentLength) return { error: 'msg.billing.receiptBad' };
  if (file.size > maxReceiptBytes) return { error: 'msg.billing.receiptTooLarge' };
  if (!isReceiptMime(file.type)) return { error: 'msg.billing.receiptBad' };
  const mime = file.type;
  // The pricing page sends the plan and amount it showed. A plan switch since then would attach this receipt
  // to a request for another plan and amount, so it is refused and the user sees the request as it is now.
  const shownPlan = form.get('plan');
  const shownAmount = Number(form.get('amountKzt'));
  const checksPlan = form.has('plan');
  if (checksPlan && (!isPaidPlan(shownPlan) || !Number.isInteger(shownAmount))) return { error: 'msg.billing.receiptBad' };

  try {
    const supabase = await createClient({ requestTimeoutMs: 8_000 });
    const { data: { user }, error: userError } = await supabase.auth.getUser();
    if (userError || !user) return { error: 'msg.auth.sessionExpired' };

    const bytes = new Uint8Array(await file.arrayBuffer());
    if (bytes.length <= 0 || bytes.length > maxReceiptBytes) return { error: bytes.length > maxReceiptBytes ? 'msg.billing.receiptTooLarge' : 'msg.billing.receiptBad' };
    if (!hasReceiptSignature(bytes, mime)) return { error: 'msg.billing.receiptBad' };

    const admin = createAdminClient({ requestTimeoutMs: 20_000 });
    if (checksPlan) {
      const { data, error: threadError } = await admin.rpc('billing_get_thread', { target_request: requestId });
      const current = Array.isArray(data) ? data[0] : data;
      if (threadError) return { error: 'msg.billing.receiptFailed' };
      if (!current) return { error: 'msg.billing.receiptNotFound' };
      if (current.plan !== shownPlan || Number(current.amount_kzt) !== shownAmount) return { error: 'msg.billing.receiptPlanChanged' };
    }
    const path = buildReceiptPath(user.id, requestId, mime);
    const upload = await admin.storage.from(receiptBucket).upload(path, bytes, { contentType: mime, upsert: false });
    if (upload.error) {
      console.error('[billing] receipt upload failed');
      return { error: 'msg.billing.receiptFailed' };
    }

    const { error } = await admin.rpc('billing_add_receipt', {
      target_user: user.id, target_request: requestId, comment: comment || null, path, mime, size: bytes.length,
    });
    if (error) {
      console.error('[billing] receipt save failed', { code: error.code });
      try {
        await admin.storage.from(receiptBucket).remove([path]);
      } catch {
        console.error('[billing] receipt cleanup failed');
      }
      return { error: rpcErrors[error.code] ?? 'msg.billing.receiptFailed' };
    }
    revalidatePath('/admin/billing');
    return { ok: true };
  } catch {
    // Unknown whether the receipt was saved, so any uploaded object is kept: a stray file is better than a message without one.
    console.error('[billing] receipt upload failed');
    return { error: 'msg.billing.receiptFailed' };
  }
}
