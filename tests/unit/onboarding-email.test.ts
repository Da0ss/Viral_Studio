import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  access: vi.fn(),
  listUsers: vi.fn(),
  getUserById: vi.fn(),
  updateUserById: vi.fn(),
  tables: {} as Record<string, unknown[]>,
  revalidatePath: vi.fn(),
}));
vi.mock('server-only', () => ({}));
vi.mock('next/cache', () => ({ revalidatePath: mocks.revalidatePath }));
vi.mock('@/lib/billing-admin-auth', () => ({ getBillingAdminAccess: mocks.access }));
vi.mock('@/lib/supabase/admin', () => ({
  createAdminClient: () => ({
    auth: { admin: { listUsers: mocks.listUsers, getUserById: mocks.getUserById, updateUserById: mocks.updateUserById } },
    from: (table: string) => {
      const chain = {
        select: () => chain,
        in: () => chain,
        order: () => chain,
        range: async () => ({ data: mocks.tables[table] ?? [], error: null }),
      };
      return chain;
    },
  }),
}));

import { isOnboardingEmailEnabled, renderOnboardingEmail, selectOnboardingRecipients, unsubscribeToken, unsubscribeUrl, verifyUnsubscribeToken } from '@/lib/onboarding-email';
import { sendOnboardingReminders, unsubscribeFromTips } from '@/actions/onboarding-email';

const now = Date.parse('2026-12-12T12:00:00Z');
const userA = '11111111-1111-4111-8111-111111111111';
const userB = '22222222-2222-4222-8222-222222222222';
const user = (id: string, patch: Record<string, unknown> = {}) => ({
  id, email: `${id.slice(0, 4)}@example.test`, email_confirmed_at: '2026-12-01T00:00:00Z', created_at: '2026-12-01T00:00:00Z', app_metadata: {}, ...patch,
});

const env = { ...process.env };
beforeEach(() => {
  vi.clearAllMocks();
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-service-role';
  process.env.NEXT_PUBLIC_SITE_URL = 'https://app.test';
});
afterEach(() => { process.env = { ...env }; vi.unstubAllGlobals(); });

describe('onboarding email content', () => {
  it('renders each locale with the /create link and the unsubscribe link', () => {
    const ru = renderOnboardingEmail('ru', 'https://app.test/', 'https://app.test/unsubscribe?u=x&t=y');
    expect(ru.subject).toBe('Ваш первый ролик в PopLab');
    expect(ru.html).toContain('href="https://app.test/create"');
    expect(ru.html).toContain('href="https://app.test/unsubscribe?u=x&amp;t=y"');
    expect(ru.text).toContain('https://app.test/create');
    expect(renderOnboardingEmail('en', 'https://app.test', 'u').subject).not.toBe(ru.subject);
    expect(renderOnboardingEmail('kk', 'https://app.test', 'u').subject).not.toBe(ru.subject);
  });

  it('promises the Free monthly videos, not a single free video, in every locale', () => {
    for (const locale of ['ru', 'en', 'kk'] as const) {
      const { text } = renderOnboardingEmail(locale, 'https://app.test', 'u');
      expect(text).toContain('3');
      expect(text).not.toMatch(/first video is free|перв\S* ролик\S* бесплатн|алғашқы ролик тегін/i);
    }
  });

  it('signs unsubscribe links and rejects a wrong token or user', () => {
    const token = unsubscribeToken(userA)!;
    expect(verifyUnsubscribeToken(userA, token)).toBe(true);
    expect(verifyUnsubscribeToken(userB, token)).toBe(false);
    expect(verifyUnsubscribeToken(userA, 'a'.repeat(64))).toBe(false);
    expect(verifyUnsubscribeToken(userA, 'short')).toBe(false);
    expect(unsubscribeUrl('https://app.test', userA)).toBe(`https://app.test/unsubscribe?u=${userA}&t=${token}`);
    delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    expect(unsubscribeToken(userA)).toBeNull();
    expect(verifyUnsubscribeToken(userA, token)).toBe(false);
  });

  it('is off unless the flag, the API key and the sender are all set', () => {
    expect(isOnboardingEmailEnabled({ RESEND_API_KEY: 'k', BILLING_EMAIL_FROM: 'f' } as NodeJS.ProcessEnv)).toBe(false);
    expect(isOnboardingEmailEnabled({ ONBOARDING_EMAIL_ENABLED: 'true', BILLING_EMAIL_FROM: 'f' } as NodeJS.ProcessEnv)).toBe(false);
    expect(isOnboardingEmailEnabled({ ONBOARDING_EMAIL_ENABLED: 'true', RESEND_API_KEY: 'k', BILLING_EMAIL_FROM: 'f' } as NodeJS.ProcessEnv)).toBe(true);
  });
});

describe('selectOnboardingRecipients', () => {
  it('keeps only confirmed, older than a day, never generated, not opted out and not yet emailed', () => {
    const users = [
      user('ok-1'),
      user('unconfirmed', { email_confirmed_at: null }),
      user('new', { created_at: '2026-12-12T00:00:00Z' }),
      user('banned', { banned_until: '2099-01-01T00:00:00Z' }),
      user('made-video'),
      user('email-off'),
      user('opted-out', { app_metadata: { onboarding_email_opt_out: true } }),
      user('already', { app_metadata: { onboarding_reminder_sent_at: '2026-12-10T00:00:00Z' } }),
    ];
    const picked = selectOnboardingRecipients(users, { withVideos: new Set(['made-video']), emailOff: new Set(['email-off']), now });
    expect(picked.map(u => u.id)).toEqual(['ok-1']);
  });
});

describe('sendOnboardingReminders', () => {
  const confirmed = () => { const form = new FormData(); form.set('confirm', 'yes'); return form; };
  const enable = () => {
    process.env.ONBOARDING_EMAIL_ENABLED = 'true';
    process.env.RESEND_API_KEY = 'test-key';
    process.env.BILLING_EMAIL_FROM = 'PopLab <hello@example.test>';
  };

  it('sends nothing without an aal2 admin, the flag or the confirmation box', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    mocks.access.mockResolvedValue({ status: 'needs_mfa' });
    expect(await sendOnboardingReminders({}, confirmed())).toEqual({ error: 'msg.auth.sessionExpired' });
    mocks.access.mockResolvedValue({ status: 'ok', operator: 'admin@example.test' });
    expect(await sendOnboardingReminders({}, confirmed())).toEqual({ error: 'admin.onboarding.disabled' });
    enable();
    expect(await sendOnboardingReminders({}, new FormData())).toEqual({ error: 'admin.onboarding.confirm' });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(mocks.listUsers).not.toHaveBeenCalled();
  });

  it('emails each recipient once and marks them', async () => {
    enable();
    vi.spyOn(console, 'info').mockImplementation(() => {});
    mocks.access.mockResolvedValue({ status: 'ok', operator: 'admin@example.test' });
    mocks.listUsers.mockResolvedValue({ data: { users: [user(userA), user(userB)] }, error: null });
    mocks.tables = { generation_jobs: [{ requested_by: userB }], profiles: [{ id: userA, language: 'en', notification_email: true }] };
    mocks.getUserById.mockResolvedValue({ data: { user: { app_metadata: { provider: 'email' } } }, error: null });
    mocks.updateUserById.mockResolvedValue({ error: null });
    const fetchMock = vi.fn(async () => new Response('{}', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    expect(await sendOnboardingReminders({}, confirmed())).toEqual({ sent: 1, failed: 0 });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    const body = JSON.parse(String(init.body));
    expect(body.to).toEqual([user(userA).email]);
    expect((init.headers as Record<string, string>)['Idempotency-Key']).toBe(`onboarding-reminder-${userA}`);
    expect(mocks.updateUserById).toHaveBeenCalledWith(userA, { app_metadata: expect.objectContaining({ provider: 'email', onboarding_reminder_sent_at: expect.any(String) }) });
  });
});

describe('unsubscribeFromTips', () => {
  const form = (u: string, t: string) => { const data = new FormData(); data.set('u', u); data.set('t', t); return data; };

  it('opts out with a valid link and refuses a forged one', async () => {
    mocks.getUserById.mockResolvedValue({ data: { user: { app_metadata: { provider: 'email' } } }, error: null });
    mocks.updateUserById.mockResolvedValue({ error: null });
    expect(await unsubscribeFromTips({}, form(userA, 'f'.repeat(64)))).toEqual({ error: 'unsubscribe.invalid' });
    expect(await unsubscribeFromTips({}, form('not-a-uuid', unsubscribeToken(userA)!))).toEqual({ error: 'unsubscribe.invalid' });
    expect(mocks.updateUserById).not.toHaveBeenCalled();
    expect(await unsubscribeFromTips({}, form(userA, unsubscribeToken(userA)!))).toEqual({ done: true });
    expect(mocks.updateUserById).toHaveBeenCalledWith(userA, { app_metadata: { provider: 'email', onboarding_email_opt_out: true } });
  });
});
