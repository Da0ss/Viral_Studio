/** Minimal shape of the session client needed here (the cookie client from `createClient`). */
type MfaClient = {
  auth: {
    getClaims(): Promise<{ data: { claims?: { aal?: unknown } } | null }>;
    mfa: {
      listFactors(): Promise<{ data: { all: Array<{ id: string; factor_type: string; status: string }> } | null; error: unknown }>;
    };
  };
};

/**
 * The verified TOTP factor whose code is needed before the password can change, or null.
 * GoTrue refuses `updateUser({ password })` with `insufficient_aal` for a user with a verified factor unless the session is aal2.
 * Throws when the Auth server cannot answer, so callers can fail closed.
 */
export async function totpFactorRequiredForPasswordChange(supabase: MfaClient): Promise<{ id: string } | null> {
  const { data, error } = await supabase.auth.mfa.listFactors();
  if (error || !data) throw new Error('mfa factors unavailable');
  const factor = data.all.find(item => item.factor_type === 'totp' && item.status === 'verified');
  if (!factor) return null;
  const { data: claims } = await supabase.auth.getClaims();
  return claims?.claims?.aal === 'aal2' ? null : { id: factor.id };
}

/** Page-side hint for showing the code field. On an Auth server failure it answers false: the action re-checks and fails closed. */
export async function passwordFormNeedsTotp(supabase: MfaClient): Promise<boolean> {
  try { return Boolean(await totpFactorRequiredForPasswordChange(supabase)); } catch { return false; }
}
