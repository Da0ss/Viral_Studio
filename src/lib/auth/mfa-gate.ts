import { createHmac, timingSafeEqual } from 'node:crypto';

// Used by the proxy and by server actions, so no 'server-only' import here.

/** Page that asks for the authenticator code after the password. */
export const MFA_PATH = '/mfa';

/**
 * httpOnly cookie that records "this account had no verified TOTP factor" for one auth session, so the proxy
 * does not ask the Auth server on every request. Value: `<userId>.<sessionId>.<expiresAtMs>.<hmac>`.
 */
export const MFA_NONE_COOKIE = 'mfa_none';
export const MFA_NONE_MAX_AGE_SECONDS = 15 * 60;

const MFA_NONE_DOMAIN = 'mfa-none-v1';

type Factor = { factor_type?: string; status?: string };

/** True when the user has a verified authenticator-app factor. */
export function hasVerifiedTotp(user: { factors?: Factor[] | null } | null | undefined): boolean {
  return Boolean(user?.factors?.some(factor => factor.factor_type === 'totp' && factor.status === 'verified'));
}

function signingKey(): Buffer | null {
  const secret = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!secret) return null;
  // Derived key: the raw service key is never used as an HMAC key, and this marker never passes as another one.
  return createHmac('sha256', secret).update(MFA_NONE_DOMAIN).digest();
}

function sign(key: Buffer, userId: string, sessionId: string, expiresAt: number): string {
  return createHmac('sha256', key).update(`${userId}|${sessionId}|${expiresAt}`).digest('hex');
}

/** Returns null when the server secret is unavailable: the proxy then asks the Auth server each time. */
export function createMfaNoneMarker(userId: string, sessionId: string, now = Date.now()): string | null {
  const key = signingKey();
  if (!key || !userId || !sessionId) return null;
  const expiresAt = now + MFA_NONE_MAX_AGE_SECONDS * 1000;
  return `${userId}.${sessionId}.${expiresAt}.${sign(key, userId, sessionId, expiresAt)}`;
}

export function verifyMfaNoneMarker(value: string | undefined, userId: string | undefined, sessionId: string | undefined, now = Date.now()): boolean {
  const key = signingKey();
  if (!key || !value || !userId || !sessionId) return false;
  const parts = value.split('.');
  if (parts.length !== 4) return false;
  const [markerUser, markerSession, expiry, mac] = parts;
  const expiresAt = Number(expiry);
  if (markerUser !== userId || markerSession !== sessionId || !Number.isSafeInteger(expiresAt) || expiresAt <= now) return false;
  const expected = Buffer.from(sign(key, markerUser, markerSession, expiresAt), 'hex');
  const given = Buffer.from(mac, 'hex');
  return given.length === expected.length && timingSafeEqual(given, expected);
}

export const mfaNoneCookieOptions = { httpOnly: true, secure: process.env.NODE_ENV === 'production', sameSite: 'lax' as const, path: '/', maxAge: MFA_NONE_MAX_AGE_SECONDS };
