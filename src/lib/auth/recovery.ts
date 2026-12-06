import 'server-only';
import { createHmac, timingSafeEqual } from 'node:crypto';

/** httpOnly marker set by /auth/callback after a recovery-link code exchange. Value: `<userId>.<sessionId>.<expiresAtMs>.<hmac>`; bound to the user and to the exact auth session. */
export const RECOVERY_COOKIE = 'pw_recovery';
export const RECOVERY_PATH = '/reset-password';
export const RECOVERY_MAX_AGE_SECONDS = 15 * 60;

function signingKey(): Buffer | null {
  const secret = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!secret) return null;
  // Derived key (domain separation): the raw service key is never used as an HMAC key for anything else.
  return createHmac('sha256', secret).update('pw-recovery-v1').digest();
}

function sign(key: Buffer, userId: string, sessionId: string, expiresAt: number): string {
  return createHmac('sha256', key).update(`${userId}|${sessionId}|${expiresAt}`).digest('hex');
}

/** Returns null (fail closed) when the server secret is unavailable. */
export function createRecoveryMarker(userId: string, sessionId: string, now = Date.now()): string | null {
  const key = signingKey();
  if (!key || !userId || !sessionId) return null;
  const expiresAt = now + RECOVERY_MAX_AGE_SECONDS * 1000;
  return `${userId}.${sessionId}.${expiresAt}.${sign(key, userId, sessionId, expiresAt)}`;
}

export function verifyRecoveryMarker(value: string | undefined, userId: string, sessionId: string | undefined, now = Date.now()): boolean {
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

/** Reads `session_id` from an access token just issued by Supabase Auth (not a trust decision; the token is not verified here). */
export function sessionIdFromAccessToken(token: string | undefined): string | null {
  try {
    const payload = JSON.parse(Buffer.from(token?.split('.')[1] ?? '', 'base64url').toString('utf8'));
    return typeof payload?.session_id === 'string' && payload.session_id ? payload.session_id : null;
  } catch { return null; }
}
