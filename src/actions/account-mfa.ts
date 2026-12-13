'use server';

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import type { Route } from 'next';
import { createClient } from '@/lib/supabase/server';
import { listTotpFactors } from '@/lib/admin-mfa';
import { isBillingAdmin } from '@/lib/billing';
import { safeInternalPath } from '@/lib/auth/redirect';
import type { AuthState } from '@/lib/auth/types';

type Client = Awaited<ReturnType<typeof createClient>>;
type Checked = { ok: true } | { ok: false; error: string };

function readCode(formData: FormData) {
  const code = String(formData.get('code') ?? '').trim();
  return /^\d{6}$/.test(code) ? code : null;
}

/** Challenge + verify one factor. On success Supabase upgrades the session to aal2 and the cookies are rewritten. */
async function checkCode(supabase: Client, factorId: string, code: string): Promise<Checked> {
  const challenge = await supabase.auth.mfa.challenge({ factorId });
  if (challenge.error || !challenge.data) return { ok: false, error: 'msg.adminMfa.failed' };
  const result = await supabase.auth.mfa.verify({ factorId, challengeId: challenge.data.id, code });
  if (result.error) return { ok: false, error: 'msg.adminMfa.wrongCode' };
  return { ok: true };
}

/** Second sign-in step: the code from the authenticator app, then the page the user was going to. */
export async function verifySignInCode(_: AuthState, formData: FormData): Promise<AuthState> {
  const code = readCode(formData);
  if (!code) return { error: 'msg.adminMfa.invalidCode' };
  const next = safeInternalPath(formData.get('next'));
  try {
    const supabase = await createClient({ requestTimeoutMs: 8_000 });
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) return { error: 'msg.auth.sessionExpired' };
    const factors = await listTotpFactors(supabase);
    if (!factors) return { error: 'msg.adminMfa.failed' };
    const factor = factors.verified[0];
    if (factor) {
      const checked = await checkCode(supabase, factor.id, code);
      if (!checked.ok) return { error: checked.error };
    }
  } catch {
    console.error('[account-mfa] sign-in code failed');
    return { error: 'msg.adminMfa.failed' };
  }
  // Redirect outside try/catch: redirect() throws by design. Without a verified factor there is nothing to check.
  revalidatePath('/', 'layout');
  redirect(next as Route);
}

/** Finishes turning on the authenticator app: the factor must be this user's own unverified TOTP factor. */
export async function enableTotp(_: AuthState, formData: FormData): Promise<AuthState> {
  const code = readCode(formData);
  if (!code) return { error: 'msg.adminMfa.invalidCode' };
  const factorId = String(formData.get('factorId') ?? '');
  try {
    const supabase = await createClient({ requestTimeoutMs: 8_000 });
    const factors = await listTotpFactors(supabase);
    if (!factors) return { error: 'msg.adminMfa.failed' };
    if (!factors.verified.length) {
      const factor = factors.unverified.find(item => item.id === factorId);
      if (!factor) return { error: 'msg.adminMfa.failed' };
      const checked = await checkCode(supabase, factor.id, code);
      if (!checked.ok) return { error: checked.error };
    }
  } catch {
    console.error('[account-mfa] enable failed');
    return { error: 'msg.adminMfa.failed' };
  }
  revalidatePath('/profile');
  redirect('/profile?mfa=enabled' as Route);
}

/** Turns the authenticator app off after a fresh code. Billing admins keep it: the admin panel requires it. */
export async function disableTotp(_: AuthState, formData: FormData): Promise<AuthState> {
  const code = readCode(formData);
  if (!code) return { error: 'msg.adminMfa.invalidCode' };
  try {
    const supabase = await createClient({ requestTimeoutMs: 8_000 });
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) return { error: 'msg.auth.sessionExpired' };
    if (isBillingAdmin(user)) return { error: 'msg.accountMfa.adminRequired' };
    const factors = await listTotpFactors(supabase);
    if (!factors) return { error: 'msg.adminMfa.failed' };
    const factor = factors.verified[0];
    if (factor) {
      // Removing a verified factor needs an aal2 session, which the code gives.
      const checked = await checkCode(supabase, factor.id, code);
      if (!checked.ok) return { error: checked.error };
      for (const item of [...factors.verified, ...factors.unverified]) {
        const { error } = await supabase.auth.mfa.unenroll({ factorId: item.id });
        if (error) return { error: 'msg.adminMfa.failed' };
      }
    }
  } catch {
    console.error('[account-mfa] disable failed');
    return { error: 'msg.adminMfa.failed' };
  }
  revalidatePath('/profile');
  redirect('/profile?mfa=disabled' as Route);
}
