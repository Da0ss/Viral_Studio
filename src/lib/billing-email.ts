import 'server-only';
import { z } from 'zod';
import { createDeadlineFetch } from '@/lib/deadline-fetch';

/** One claimed row of private.billing_email_outbox (see billing_email_claim). */
export const billingEmailRowSchema = z.object({
  id: z.string().uuid(),
  request_id: z.string().uuid(),
  to_email: z.string().min(3).max(320),
  kind: z.enum(['approved', 'rejected']),
  locale: z.enum(['ru', 'en', 'kk']),
  payload: z.object({
    reference: z.string().min(1).max(40),
    plan: z.string().min(1).max(40),
    amount_kzt: z.number().int().nonnegative().optional(),
    period_end: z.string().max(64).optional(),
    reason: z.string().max(500).optional(),
  }),
  attempts: z.number().int().min(0).optional(),
});
export type BillingEmailRow = z.infer<typeof billingEmailRowSchema>;
export type BillingEmailLocale = BillingEmailRow['locale'];

export type SendResult = { ok: true } | { ok: false; error: string };

const resendUrl = 'https://api.resend.com/emails';

/** True when the queue may send: explicit switch plus a sending key and a From address. */
export function isBillingEmailEnabled(env: NodeJS.ProcessEnv = process.env) {
  return env.BILLING_EMAIL_ENABLED === 'true' && Boolean(env.RESEND_API_KEY) && Boolean(env.BILLING_EMAIL_FROM);
}

export function escapeHtml(value: string) {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

const copy = {
  ru: {
    approved: { subject: 'Оплата подтверждена', intro: 'Мы подтвердили ваш платёж через Kaspi.', plan: 'Тариф', until: 'Действует до', amount: 'Сумма', ref: 'Заявка', open: 'Открыть заявку' },
    rejected: { subject: 'Платёж не подтверждён', intro: 'Мы не смогли подтвердить ваш платёж через Kaspi.', reason: 'Причина', plan: 'Тариф', amount: 'Сумма', ref: 'Заявка', open: 'Открыть заявку и написать нам' },
    footer: 'Это автоматическое письмо от VIRAL Studio.',
  },
  en: {
    approved: { subject: 'Payment confirmed', intro: 'We confirmed your Kaspi payment.', plan: 'Plan', until: 'Valid until', amount: 'Amount', ref: 'Request', open: 'Open the request' },
    rejected: { subject: 'Payment not confirmed', intro: 'We could not confirm your Kaspi payment.', reason: 'Reason', plan: 'Plan', amount: 'Amount', ref: 'Request', open: 'Open the request and write to us' },
    footer: 'This is an automated email from VIRAL Studio.',
  },
  kk: {
    approved: { subject: 'Төлем расталды', intro: 'Kaspi арқылы төлеміңізді растадық.', plan: 'Тариф', until: 'Жарамдылық мерзімі', amount: 'Сома', ref: 'Өтінім', open: 'Өтінімді ашу' },
    rejected: { subject: 'Төлем расталмады', intro: 'Kaspi арқылы төлеміңізді растай алмадық.', reason: 'Себебі', plan: 'Тариф', amount: 'Сома', ref: 'Өтінім', open: 'Өтінімді ашып, бізге жазу' },
    footer: 'Бұл VIRAL Studio жіберген автоматты хат.',
  },
} as const;

const planLabels: Record<string, string> = { pro: 'Pro', studio: 'Studio' };

function formatDate(iso: string | undefined) {
  const date = iso ? new Date(iso) : null;
  if (!date || Number.isNaN(date.getTime())) return null;
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${pad(date.getUTCDate())}.${pad(date.getUTCMonth() + 1)}.${date.getUTCFullYear()}`;
}

/** Subject, HTML and plain text. Every dynamic value is escaped in the HTML; the subject is static. */
export function renderBillingEmail(row: BillingEmailRow, appUrl: string) {
  const text = copy[row.locale][row.kind] as Record<string, string>;
  const link = `${appUrl.replace(/\/+$/, '')}/billing/requests/${row.request_id}`;
  const lines: Array<[string, string]> = [[text.ref, row.payload.reference], [text.plan, planLabels[row.payload.plan] ?? row.payload.plan]];
  if (row.payload.amount_kzt !== undefined) lines.push([text.amount, `${row.payload.amount_kzt} KZT`]);
  if (row.kind === 'approved') {
    const until = formatDate(row.payload.period_end);
    if (until) lines.push([text.until, until]);
  } else if (row.payload.reason) {
    lines.push([text.reason, row.payload.reason]);
  }
  const footer = copy[row.locale].footer;
  const html = `<!doctype html><html lang="${row.locale}"><body style="font-family:Arial,sans-serif;line-height:1.5;color:#111">`
    + `<h2 style="margin:0 0 12px">${escapeHtml(text.subject)}</h2><p>${escapeHtml(text.intro)}</p>`
    + `<ul style="padding-left:18px">${lines.map(([label, value]) => `<li>${escapeHtml(label)}: <b>${escapeHtml(value)}</b></li>`).join('')}</ul>`
    + `<p><a href="${escapeHtml(link)}">${escapeHtml(text.open)}</a></p>`
    + `<p style="color:#666;font-size:12px">${escapeHtml(footer)}</p></body></html>`;
  const plain = [text.subject, '', text.intro, ...lines.map(([label, value]) => `${label}: ${value}`), '', `${text.open}: ${link}`, '', footer].join('\n');
  return { subject: text.subject, html, text: plain };
}

/**
 * Sends one email through the Resend HTTP API. The idempotency key makes a retry of the same row safe for
 * 24 hours. Returns a short error code and never logs or returns the address, body or API key.
 */
export async function sendBillingEmail(row: BillingEmailRow, options: { appUrl: string; timeoutMs?: number; deadlineAt?: number; transport?: typeof fetch }): Promise<SendResult> {
  const key = process.env.RESEND_API_KEY;
  const from = process.env.BILLING_EMAIL_FROM;
  if (!key || !from) return { ok: false, error: 'not_configured' };
  const { subject, html, text } = renderBillingEmail(row, options.appUrl);
  try {
    const doFetch = createDeadlineFetch(options.timeoutMs ?? 10_000, options.transport ?? globalThis.fetch, options.deadlineAt);
    const response = await doFetch(resendUrl, {
      method: 'POST',
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json', 'Idempotency-Key': `billing-email-${row.id}` },
      body: JSON.stringify({ from, to: [row.to_email], subject, html, text }),
    });
    // Drain the body so the connection is released; its content is never used or logged.
    await response.text().catch(() => '');
    return response.ok ? { ok: true } : { ok: false, error: `http_${response.status}` };
  } catch (error) {
    return { ok: false, error: error instanceof DOMException && error.name === 'TimeoutError' ? 'timeout' : 'network' };
  }
}
