import 'server-only';
import { createHmac, timingSafeEqual } from 'node:crypto';

/** httpOnly marker set by /auth/callback after a recovery-link code exchange. Value: `<userId>.<sessionId>.<expiresAtMs>.<hmac>`; bound to the user and to the exact auth session. */
export const RECOVERY_COOKIE = 'pw_recovery';
export const RECOVERY_PATH = '/reset-password';
export const RECOVERY_MAX_AGE_SECONDS = 15 * 60;

/** httpOnly marker set after the emailed code for a profile password change is verified. Same format and binding as the recovery marker, separate key. */
export const PASSWORD_CHANGE_COOKIE = 'pw_change';
export const PASSWORD_CHANGE_PATH = '/change-password';
export const PASSWORD_CHANGE_MAX_AGE_SECONDS = 10 * 60;

const RECOVERY_DOMAIN = 'pw-recovery-v1';
const PASSWORD_CHANGE_DOMAIN = 'pw-change-v1';

function signingKey(domain: string): Buffer | null {
  const secret = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!secret) return null;
  // Derived key (domain separation): the raw service key is never used as an HMAC key for anything else,
  // and a recovery marker never passes as a password-change marker (or the reverse).
  return createHmac('sha256', secret).update(domain).digest();
}

function sign(key: Buffer, userId: string, sessionId: string, expiresAt: number): string {
  return createHmac('sha256', key).update(`${userId}|${sessionId}|${expiresAt}`).digest('hex');
}

function createMarker(domain: string, maxAgeSeconds: number, userId: string, sessionId: string, now: number): string | null {
  const key = signingKey(domain);
  if (!key || !userId || !sessionId) return null;
  const expiresAt = now + maxAgeSeconds * 1000;
  return `${userId}.${sessionId}.${expiresAt}.${sign(key, userId, sessionId, expiresAt)}`;
}

/** Returns null (fail closed) when the server secret is unavailable. */
export function createRecoveryMarker(userId: string, sessionId: string, now = Date.now()): string | null {
  return createMarker(RECOVERY_DOMAIN, RECOVERY_MAX_AGE_SECONDS, userId, sessionId, now);
}

export function verifyRecoveryMarker(value: string | undefined, userId: string, sessionId: string | undefined, now = Date.now()): boolean {
  return verifyMarker(RECOVERY_DOMAIN, value, userId, sessionId, now);
}

/** Returns null (fail closed) when the server secret is unavailable. */
export function createPasswordChangeMarker(userId: string, sessionId: string, now = Date.now()): string | null {
  return createMarker(PASSWORD_CHANGE_DOMAIN, PASSWORD_CHANGE_MAX_AGE_SECONDS, userId, sessionId, now);
}

export function verifyPasswordChangeMarker(value: string | undefined, userId: string, sessionId: string | undefined, now = Date.now()): boolean {
  return verifyMarker(PASSWORD_CHANGE_DOMAIN, value, userId, sessionId, now);
}

function verifyMarker(domain: string, value: string | undefined, userId: string, sessionId: string | undefined, now: number): boolean {
  const key = signingKey(domain);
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
