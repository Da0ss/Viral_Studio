import 'server-only';

import { randomUUID } from 'node:crypto';
import { hasMediaSignature, type MediaMime } from '@/lib/media-file';

export const receiptBucket = 'billing-receipts';
/** 4 MiB: Vercel rejects request bodies over 4.5 MB, and the bucket enforces the same limit. */
export const maxReceiptBytes = 4 * 1024 * 1024;
export const maxReceiptCommentLength = 500;
export const receiptSignedUrlSeconds = 300;

export const receiptFormats = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'application/pdf': 'pdf',
} as const satisfies Partial<Record<MediaMime, string>>;
export type ReceiptMime = keyof typeof receiptFormats;
export const receiptMimes = Object.keys(receiptFormats) as ReceiptMime[];

export function isReceiptMime(value: string): value is ReceiptMime {
  return Object.hasOwn(receiptFormats, value);
}

/** Early mismatch detector only (see hasMediaSignature): the file must start like the declared type. */
export function hasReceiptSignature(bytes: Uint8Array, mime: ReceiptMime): boolean {
  return hasMediaSignature(bytes, mime);
}

/** Storage path `{userId}/{requestId}/{uuid}.{ext}`: the prefix is checked again by billing_add_receipt. */
export function buildReceiptPath(userId: string, requestId: string, mime: ReceiptMime): string {
  return `${userId}/${requestId}/${randomUUID()}.${receiptFormats[mime]}`;
}
