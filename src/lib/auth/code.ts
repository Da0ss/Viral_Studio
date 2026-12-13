/**
 * Digits in the emailed one-time code: the Supabase setting "Email OTP Length" (Authentication > Providers > Email).
 * Change both together; the code field shows this many cells, split in two halves.
 */
export const EMAIL_CODE_LENGTH = 6;

/** Same-site path only: a leading slash, not protocol-relative, no backslash. */
export function isInternalPath(value: unknown): value is string {
  return typeof value === 'string' && value.startsWith('/') && !value.startsWith('//') && !value.includes('\\');
}
