// Result notices on /admin/billing, passed in the URL after an operator decision.
const billingNoticeKinds = ['approved', 'rejected', 'undone', 'undoBlocked', 'cardActive', 'rateLimited', 'reasonTooLong', 'planChanged', 'failed'] as const;
export type BillingNoticeKind = (typeof billingNoticeKinds)[number];

export const maxRejectReasonLength = 500;

const referencePattern = /^VS-[0-9A-F]{6}$/;

export function isKaspiReference(value: unknown): value is string {
  return typeof value === 'string' && referencePattern.test(value);
}

export function billingNoticePath(kind: BillingNoticeKind, reference: string) {
  return `/admin/billing?${new URLSearchParams({ notice: kind, ref: reference }).toString()}`;
}

/** Reads the notice from search params; anything unknown or malformed is ignored. */
export function parseBillingNotice(params: { notice?: string | string[]; ref?: string | string[] }) {
  const kind = typeof params.notice === 'string' ? params.notice : '';
  const reference = typeof params.ref === 'string' ? params.ref : '';
  if (!(billingNoticeKinds as readonly string[]).includes(kind) || !isKaspiReference(reference)) return null;
  return { kind: kind as BillingNoticeKind, reference };
}
