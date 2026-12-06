import 'server-only';
import { createHmac, timingSafeEqual } from 'node:crypto';

/** httpOnly marker set by /auth/callback after a recovery-link code exchange. Value: `<userId>.<expiresAtMs>.<hmac>`. */
export const RECOVERY_COOKIE = 'pw_recovery';
export const RECOVERY_PATH = '/reset-password';
export const RECOVERY_MAX_AGE_SECONDS = 15 * 60;

function signingKey(): Buffer | null {
  const secret = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!secret) return null;
  // Derived key (domain separation): the raw service key is never used as an HMAC key for anything else.
  return createHmac('sha256', secret).update('pw-recovery-v1').digest();
}

function sign(key: Buffer, userId: string, expiresAt: number): string {
  return createHmac('sha256', key).update(`${userId}|${expiresAt}`).digest('hex');
}

/** Returns null (fail closed) when the server secret is unavailable. */
export function createRecoveryMarker(userId: string, now = Date.now()): string | null {
  const key = signingKey();
  if (!key || !userId) return null;
  const expiresAt = now + RECOVERY_MAX_AGE_SECONDS * 1000;
  return `${userId}.${expiresAt}.${sign(key, userId, expiresAt)}`;
}

export function verifyRecoveryMarker(value: string | undefined, userId: string, now = Date.now()): boolean {
  const key = signingKey();
  if (!key || !value || !userId) return false;
  const parts = value.split('.');
  if (parts.length !== 3) return false;
  const [markerUser, expiry, mac] = parts;
  const expiresAt = Number(expiry);
  if (markerUser !== userId || !Number.isSafeInteger(expiresAt) || expiresAt <= now) return false;
  const expected = Buffer.from(sign(key, markerUser, expiresAt), 'hex');
  const given = Buffer.from(mac, 'hex');
  return given.length === expected.length && timingSafeEqual(given, expected);
}
