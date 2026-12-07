import 'server-only';

import { createClient } from '@/lib/supabase/server';

export type TotpSetup =
  | { kind: 'verify' }
  | { kind: 'enroll'; factorId: string; qrCode: string; secret: string }
  | { kind: 'error' };

type Client = Awaited<ReturnType<typeof createClient>>;

/** Verified TOTP factors and unverified ones left over from an abandoned enrollment. Null when the Auth server cannot be reached. */
export async function listTotpFactors(supabase: Client) {
  const { data, error } = await supabase.auth.mfa.listFactors();
  if (error || !data) return null;
  const totp = data.all.filter(factor => factor.factor_type === 'totp');
  return { verified: totp.filter(factor => factor.status === 'verified'), unverified: totp.filter(factor => factor.status !== 'verified') };
}

/**
 * What the /admin/mfa page shows. With a verified factor: only the code field.
 * Without one: removes stale unverified factors (they count toward the factor limit), then starts a new enrollment.
 * The QR code and secret are returned to the caller only; never log them.
 */
export async function prepareTotpSetup(): Promise<TotpSetup> {
  try {
    const supabase = await createClient({ requestTimeoutMs: 8_000 });
    const factors = await listTotpFactors(supabase);
    if (!factors) return { kind: 'error' };
    if (factors.verified.length) return { kind: 'verify' };
    for (const stale of factors.unverified) {
      const { error } = await supabase.auth.mfa.unenroll({ factorId: stale.id });
      if (error) return { kind: 'error' };
    }
    const { data, error } = await supabase.auth.mfa.enroll({ factorType: 'totp', issuer: 'VIRAL / Studio' });
    if (error || !data?.totp.qr_code.startsWith('data:image/svg+xml')) return { kind: 'error' };
    return { kind: 'enroll', factorId: data.id, qrCode: data.totp.qr_code, secret: data.totp.secret };
  } catch {
    console.error('[admin-mfa] setup failed');
    return { kind: 'error' };
  }
}
