import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));
import { isBillingEmailEnabled, renderBillingEmail, sendBillingEmail, type BillingEmailRow } from '@/lib/billing-email';

const row = (patch: Partial<BillingEmailRow> = {}): BillingEmailRow => ({
  id: '12121212-1212-4212-8212-121212121212',
  request_id: '3f1c2b4e-5a6d-4e7f-8a9b-0c1d2e3f4a5b',
  to_email: 'user@example.test',
  kind: 'approved',
  locale: 'en',
  payload: { reference: 'VS-1A2B3C', plan: 'pro', amount_kzt: 5000, period_end: '2027-01-07T10:00:00Z' },
  attempts: 1,
  ...patch,
});

describe('renderBillingEmail', () => {
  it('renders approval in each locale with the request link and the end date', () => {
    const en = renderBillingEmail(row(), 'https://app.test/');
    expect(en.subject).toBe('Payment confirmed');
    expect(en.html).toContain('href="https://app.test/billing/requests/3f1c2b4e-5a6d-4e7f-8a9b-0c1d2e3f4a5b"');
    expect(en.text).toContain('Valid until: 07.01.2027');
    expect(en.text).toContain('Plan: Pro');
    expect(renderBillingEmail(row({ locale: 'ru' }), 'https://app.test').subject).toBe('Оплата подтверждена');
    expect(renderBillingEmail(row({ locale: 'kk' }), 'https://app.test').subject).toBe('Төлем расталды');
  });

  it('renders a rejection with the reason, and without one', () => {
    const withReason = renderBillingEmail(row({ kind: 'rejected', locale: 'ru', payload: { reference: 'VS-1A2B3C', plan: 'studio', reason: 'Сумма не совпала' } }), 'https://app.test');
    expect(withReason.subject).toBe('Платёж не подтверждён');
    expect(withReason.text).toContain('Причина: Сумма не совпала');
    const without = renderBillingEmail(row({ kind: 'rejected', payload: { reference: 'VS-1A2B3C', plan: 'pro' } }), 'https://app.test');
    expect(without.text).not.toContain('Reason');
  });

  it('escapes every dynamic value in the HTML', () => {
    const { html } = renderBillingEmail(row({ kind: 'rejected', payload: { reference: '<b>VS</b>', plan: '"><script>x</script>', reason: '<img src=x onerror=alert(1)> & \'q\'' } }), 'https://app.test');
    expect(html).not.toContain('<script>');
    expect(html).not.toContain('<img');
    expect(html).not.toContain('<b>VS</b>');
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt; &amp; &#39;q&#39;');
  });
});

describe('sendBillingEmail', () => {
  beforeEach(() => {
    vi.stubEnv('RESEND_API_KEY', 're_secret_key');
    vi.stubEnv('BILLING_EMAIL_FROM', 'VIRAL Studio <billing@example.test>');
  });
  afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); });

  it('posts to Resend with the bearer key and the idempotency header', async () => {
    const transport = vi.fn().mockResolvedValue(new Response('{"id":"abc"}', { status: 200 }));
    expect(await sendBillingEmail(row(), { appUrl: 'https://app.test', transport })).toEqual({ ok: true });
    const [url, init] = transport.mock.calls[0];
    expect(url).toBe('https://api.resend.com/emails');
    expect(init.method).toBe('POST');
    expect(init.headers).toMatchObject({ Authorization: 'Bearer re_secret_key', 'Idempotency-Key': 'billing-email-12121212-1212-4212-8212-121212121212' });
    const body = JSON.parse(init.body);
    expect(body).toMatchObject({ from: 'VIRAL Studio <billing@example.test>', to: ['user@example.test'], subject: 'Payment confirmed' });
    expect(body.html).toContain('<a href=');
    expect(typeof body.text).toBe('string');
  });

  it('returns a short code for non-2xx, network and timeout errors without leaking details', async () => {
    const logs = vi.spyOn(console, 'error').mockImplementation(() => {});
    const bad = vi.fn().mockResolvedValue(new Response('{"message":"user@example.test is invalid re_secret_key"}', { status: 422 }));
    expect(await sendBillingEmail(row(), { appUrl: 'https://app.test', transport: bad })).toEqual({ ok: false, error: 'http_422' });
    const down = vi.fn().mockRejectedValue(new TypeError('fetch failed: user@example.test'));
    expect(await sendBillingEmail(row(), { appUrl: 'https://app.test', transport: down })).toEqual({ ok: false, error: 'network' });
    const slow = vi.fn().mockRejectedValue(new DOMException('slow', 'TimeoutError'));
    expect(await sendBillingEmail(row(), { appUrl: 'https://app.test', transport: slow })).toEqual({ ok: false, error: 'timeout' });
    expect(JSON.stringify(logs.mock.calls)).not.toContain('re_secret_key');
  });

  it('does not call the network without a key or sender', async () => {
    vi.stubEnv('RESEND_API_KEY', '');
    const transport = vi.fn();
    expect(await sendBillingEmail(row(), { appUrl: 'https://app.test', transport })).toEqual({ ok: false, error: 'not_configured' });
    expect(transport).not.toHaveBeenCalled();
  });
});

describe('isBillingEmailEnabled', () => {
  it('needs the switch, the key and the sender', () => {
    expect(isBillingEmailEnabled({ BILLING_EMAIL_ENABLED: 'true', RESEND_API_KEY: 'k', BILLING_EMAIL_FROM: 'a <a@b.c>' } as unknown as NodeJS.ProcessEnv)).toBe(true);
    expect(isBillingEmailEnabled({ BILLING_EMAIL_ENABLED: 'false', RESEND_API_KEY: 'k', BILLING_EMAIL_FROM: 'a' } as unknown as NodeJS.ProcessEnv)).toBe(false);
    expect(isBillingEmailEnabled({ BILLING_EMAIL_ENABLED: 'true', RESEND_API_KEY: '', BILLING_EMAIL_FROM: 'a' } as unknown as NodeJS.ProcessEnv)).toBe(false);
    expect(isBillingEmailEnabled({ BILLING_EMAIL_ENABLED: 'true', RESEND_API_KEY: 'k' } as unknown as NodeJS.ProcessEnv)).toBe(false);
  });
});
