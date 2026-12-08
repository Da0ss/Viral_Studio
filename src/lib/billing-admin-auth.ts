import 'server-only';

import { createClient } from '@/lib/supabase/server';
import { isBillingAdmin } from '@/lib/billing';

type AdminUser = NonNullable<Awaited<ReturnType<Awaited<ReturnType<typeof createClient>>['auth']['getUser']>>['data']['user']>;

export type BillingAdminAccess =
  | { status: 'denied' }
  | { status: 'needs_mfa'; user: AdminUser }
  | { status: 'ok'; user: AdminUser; operator: string };

/**
 * Who may use the billing admin panel, and at which assurance level.
 * - The user comes from auth.getUser(), which asks the Auth server.
 * - The assurance level comes from auth.getClaims(), which verifies the JWT signature. The claim must also belong to that user.
 * Any failure to read either one is never `ok`.
 */
export async function getBillingAdminAccess(): Promise<BillingAdminAccess> {
  try {
    const supabase = await createClient({ requestTimeoutMs: 8_000 });
    const { data: { user }, error } = await supabase.auth.getUser();
    if (error || !user || !isBillingAdmin(user) || !user.email) return { status: 'denied' };
    const { data, error: claimsError } = await supabase.auth.getClaims();
    const claims = data?.claims;
    if (claimsError || !claims || claims.sub !== user.id || claims.aal !== 'aal2') return { status: 'needs_mfa', user };
    return { status: 'ok', user, operator: user.email };
  } catch {
    return { status: 'denied' };
  }
}
