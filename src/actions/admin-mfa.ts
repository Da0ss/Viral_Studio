'use server';

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { createClient } from '@/lib/supabase/server';
import { getBillingAdminAccess } from '@/lib/billing-admin-auth';
import { listTotpFactors } from '@/lib/admin-mfa';
import type { AuthState } from '@/lib/auth/types';

/** Checks a TOTP code (challenge + verify). On success the session becomes aal2 and the operator goes to /admin/billing. */
export async function verifyAdminMfa(_: AuthState, formData: FormData): Promise<AuthState> {
  const code = String(formData.get('code') ?? '').trim();
  const factorId = String(formData.get('factorId') ?? '');
  if (!/^\d{6}$/.test(code)) return { error: 'msg.adminMfa.invalidCode' };
  const access = await getBillingAdminAccess();
  if (access.status === 'denied') return { error: 'msg.auth.sessionExpired' };
  if (access.status === 'ok') redirect('/admin/billing');
  let verified = false;
  try {
    const supabase = await createClient({ requestTimeoutMs: 8_000 });
    const factors = await listTotpFactors(supabase);
    // An existing verified factor is always used. Otherwise the form may only finish an enrollment the user started: its factor must be theirs and unverified.
    const factor = factors && (factors.verified[0] ?? factors.unverified.find(item => item.id === factorId));
    if (!factor) return { error: 'msg.adminMfa.failed' };
    const challenge = await supabase.auth.mfa.challenge({ factorId: factor.id });
    if (challenge.error || !challenge.data) return { error: 'msg.adminMfa.failed' };
    const result = await supabase.auth.mfa.verify({ factorId: factor.id, challengeId: challenge.data.id, code });
    if (result.error) return { error: 'msg.adminMfa.wrongCode' };
    verified = true;
  } catch {
    console.error('[admin-mfa] verify failed');
    return { error: 'msg.adminMfa.failed' };
  }
  if (verified) {
    revalidatePath('/admin/billing');
    redirect('/admin/billing');
  }
  return { error: 'msg.adminMfa.failed' };
}
