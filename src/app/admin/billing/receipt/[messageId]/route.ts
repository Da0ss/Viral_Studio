import { getBillingAdminAccess } from '@/lib/billing-admin-auth';
import { receiptBucket, receiptSignedUrlSeconds } from '@/lib/billing-receipt';
import { createAdminClient } from '@/lib/supabase/admin';

export const dynamic = 'force-dynamic';

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const privateHeaders = { 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' };
const notFound = () => new Response(null, { status: 404, headers: privateHeaders });

/**
 * Opens one Kaspi receipt for an operator: a short-lived signed URL of the private object.
 * Anyone who is not a billing admin with a TOTP-verified session gets the same 404 as a missing receipt.
 */
export async function GET(_request: Request, { params }: { params: Promise<{ messageId: string }> }) {
  const access = await getBillingAdminAccess();
  if (access.status !== 'ok') return notFound();
  const { messageId } = await params;
  if (!uuidPattern.test(messageId)) return notFound();
  try {
    const admin = createAdminClient({ requestTimeoutMs: 8_000 });
    const { data, error } = await admin.rpc('billing_get_receipt', { target_message: messageId });
    const row = Array.isArray(data) ? data[0] : data;
    if (error || !row?.path) return notFound();
    const signed = await admin.storage.from(receiptBucket).createSignedUrl(String(row.path), receiptSignedUrlSeconds);
    if (signed.error || !signed.data?.signedUrl) return notFound();
    return new Response(null, { status: 302, headers: { ...privateHeaders, Location: signed.data.signedUrl } });
  } catch {
    console.error('[billing] receipt link failed');
    return notFound();
  }
}
