import { getBillingAdminAccess } from '@/lib/billing-admin-auth';
import { createAdminClient } from '@/lib/supabase/admin';

export const dynamic = 'force-dynamic';

const privateHeaders = { 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' };

/**
 * Unread user messages for the header badge. Billing admins with a TOTP-verified session get `{ count }`;
 * everyone else gets the same empty 404 as a missing page, without any lookup.
 */
export async function GET() {
  const access = await getBillingAdminAccess();
  if (access.status !== 'ok') return new Response(null, { status: 404, headers: privateHeaders });
  try {
    const { data, error } = await createAdminClient({ requestTimeoutMs: 8_000 }).rpc('billing_unread_count');
    if (error || typeof data !== 'number') return Response.json({ error: 'unavailable' }, { status: 503, headers: privateHeaders });
    return Response.json({ count: data }, { headers: privateHeaders });
  } catch {
    console.error('[billing] unread count failed');
    return Response.json({ error: 'unavailable' }, { status: 503, headers: privateHeaders });
  }
}
