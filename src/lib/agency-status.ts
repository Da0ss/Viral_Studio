import { createClient } from '@/lib/supabase/server';
import { noClientStatus, parseClientStatus, type ClientStatus } from '@/lib/agency-client';

/**
 * The signed-in user's agency status (cabinet open or not, open request). Any failure, including a database
 * without the cabinet migration, reads as «no cabinet, no request», so the site keeps working.
 */
export async function getClientStatus(): Promise<ClientStatus> {
  try {
    const { data, error } = await (await createClient({ requestTimeoutMs: 4_000 })).rpc('agency_my_status');
    if (error) return noClientStatus;
    return parseClientStatus(data);
  } catch {
    return noClientStatus;
  }
}
