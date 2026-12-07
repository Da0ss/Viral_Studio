import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  access: vi.fn(),
  listFactors: vi.fn(), unenroll: vi.fn(), enroll: vi.fn(), challenge: vi.fn(), verify: vi.fn(),
  notFound: vi.fn(() => { throw new Error('NOT_FOUND'); }),
  redirect: vi.fn((path: string) => { throw new Error(`REDIRECT ${path}`); }),
  revalidatePath: vi.fn(),
}));
vi.mock('server-only', () => ({}));
vi.mock('next/navigation', () => ({ notFound: mocks.notFound, redirect: mocks.redirect }));
vi.mock('next/cache', () => ({ revalidatePath: mocks.revalidatePath }));
vi.mock('@/lib/billing-admin-auth', () => ({ getBillingAdminAccess: mocks.access }));
vi.mock('@/lib/i18n/server', () => ({ getServerTranslator: async () => ({ locale: 'en', t: (key: string) => key }) }));
vi.mock('@/lib/supabase/server', () => ({
  createClient: async () => ({ auth: { mfa: { listFactors: mocks.listFactors, unenroll: mocks.unenroll, enroll: mocks.enroll, challenge: mocks.challenge, verify: mocks.verify } } }),
}));

import { verifyAdminMfa } from '@/actions/admin-mfa';
import { prepareTotpSetup } from '@/lib/admin-mfa';
import AdminMfaPage from '@/app/admin/mfa/page';

const needsMfa = { status: 'needs_mfa', user: { id: 'admin-1' } };
const factor = (id: string, status: 'verified' | 'unverified', factor_type = 'totp') => ({ id, status, factor_type });
const form = (code: string, factorId = 'f-new') => { const data = new FormData(); data.set('code', code); data.set('factorId', factorId); return data; };
const run = async (data: FormData) => { try { return await verifyAdminMfa({}, data); } catch (error) { return String((error as Error).message); } };

beforeEach(() => {
  vi.resetAllMocks();
  vi.spyOn(console, 'error').mockImplementation(() => {});
  mocks.access.mockResolvedValue(needsMfa);
  mocks.listFactors.mockResolvedValue({ data: { all: [factor('f-1', 'verified')] }, error: null });
  mocks.unenroll.mockResolvedValue({ data: {}, error: null });
  mocks.enroll.mockResolvedValue({ data: { id: 'f-new', totp: { qr_code: 'data:image/svg+xml;utf-8,<svg/>', secret: 'SECRET', uri: 'otpauth://x' } }, error: null });
  mocks.challenge.mockResolvedValue({ data: { id: 'c-1' }, error: null });
  mocks.verify.mockResolvedValue({ data: {}, error: null });
});

describe('verifyAdminMfa', () => {
  it('rejects anything that is not exactly 6 digits before touching Supabase', async () => {
    for (const code of ['', '12345', '1234567', 'abcdef', '12 456', '１２３４５６']) {
      expect(await run(form(code))).toEqual({ error: 'msg.adminMfa.invalidCode' });
    }
    expect(mocks.challenge).not.toHaveBeenCalled();
    expect(mocks.verify).not.toHaveBeenCalled();
  });

  it('challenges and verifies the existing factor, then redirects to billing', async () => {
    expect(await run(form('123456', 'ignored'))).toBe('REDIRECT /admin/billing');
    expect(mocks.challenge).toHaveBeenCalledWith({ factorId: 'f-1' });
    expect(mocks.verify).toHaveBeenCalledWith({ factorId: 'f-1', challengeId: 'c-1', code: '123456' });
  });

  it('finishes an enrollment with the user\'s own unverified factor', async () => {
    mocks.listFactors.mockResolvedValue({ data: { all: [factor('f-new', 'unverified')] }, error: null });
    expect(await run(form('123456'))).toBe('REDIRECT /admin/billing');
    expect(mocks.verify).toHaveBeenCalledWith({ factorId: 'f-new', challengeId: 'c-1', code: '123456' });
  });

  it('refuses a factor id that is not one of the user\'s unverified TOTP factors', async () => {
    mocks.listFactors.mockResolvedValue({ data: { all: [factor('f-phone', 'unverified', 'phone')] }, error: null });
    expect(await run(form('123456', 'f-phone'))).toEqual({ error: 'msg.adminMfa.failed' });
    expect(await run(form('123456', 'foreign'))).toEqual({ error: 'msg.adminMfa.failed' });
    expect(mocks.verify).not.toHaveBeenCalled();
  });

  it('shows an error and does not redirect for a wrong code', async () => {
    mocks.verify.mockResolvedValue({ data: null, error: { message: 'Invalid TOTP code entered' } });
    expect(await run(form('123456'))).toEqual({ error: 'msg.adminMfa.wrongCode' });
    expect(mocks.redirect).not.toHaveBeenCalled();
  });

  it('does nothing for a non-admin and skips the check when already aal2', async () => {
    mocks.access.mockResolvedValue({ status: 'denied' });
    expect(await run(form('123456'))).toEqual({ error: 'msg.auth.sessionExpired' });
    mocks.access.mockResolvedValue({ status: 'ok', user: { id: 'admin-1' }, operator: 'a@b.c' });
    expect(await run(form('123456'))).toBe('REDIRECT /admin/billing');
    expect(mocks.challenge).not.toHaveBeenCalled();
  });
});

describe('prepareTotpSetup', () => {
  it('asks only for a code when a verified factor exists', async () => {
    expect(await prepareTotpSetup()).toEqual({ kind: 'verify' });
    expect(mocks.enroll).not.toHaveBeenCalled();
  });

  it('removes stale unverified TOTP factors, then enrolls', async () => {
    mocks.listFactors.mockResolvedValue({ data: { all: [factor('old-1', 'unverified'), factor('old-2', 'unverified'), factor('p', 'unverified', 'phone')] }, error: null });
    expect(await prepareTotpSetup()).toEqual({ kind: 'enroll', factorId: 'f-new', qrCode: 'data:image/svg+xml;utf-8,<svg/>', secret: 'SECRET' });
    expect(mocks.unenroll.mock.calls).toEqual([[{ factorId: 'old-1' }], [{ factorId: 'old-2' }]]);
    expect(mocks.unenroll.mock.invocationCallOrder[1]).toBeLessThan(mocks.enroll.mock.invocationCallOrder[0]);
  });

  it('reports an error when listing, cleanup or enrollment fails', async () => {
    mocks.listFactors.mockResolvedValue({ data: null, error: { message: 'x' } });
    expect(await prepareTotpSetup()).toEqual({ kind: 'error' });
    mocks.listFactors.mockResolvedValue({ data: { all: [factor('old', 'unverified')] }, error: null });
    mocks.unenroll.mockResolvedValue({ data: null, error: { message: 'x' } });
    expect(await prepareTotpSetup()).toEqual({ kind: 'error' });
    mocks.unenroll.mockResolvedValue({ data: {}, error: null });
    mocks.enroll.mockResolvedValue({ data: null, error: { message: 'too many factors' } });
    expect(await prepareTotpSetup()).toEqual({ kind: 'error' });
  });
});

describe('/admin/mfa page', () => {
  it('404s for non-admins and redirects an aal2 admin to billing', async () => {
    mocks.access.mockResolvedValue({ status: 'denied' });
    await expect(AdminMfaPage()).rejects.toThrow('NOT_FOUND');
    mocks.access.mockResolvedValue({ status: 'ok', user: { id: 'a' }, operator: 'a@b.c' });
    await expect(AdminMfaPage()).rejects.toThrow('REDIRECT /admin/billing');
    expect(mocks.enroll).not.toHaveBeenCalled();
  });

  it('shows enrollment without a verified factor and only the code field with one', async () => {
    mocks.listFactors.mockResolvedValue({ data: { all: [] }, error: null });
    const enroll = await AdminMfaPage();
    expect(JSON.stringify(enroll)).toContain('"secret":"SECRET"');
    mocks.listFactors.mockResolvedValue({ data: { all: [factor('f-1', 'verified')] }, error: null });
    const verify = await AdminMfaPage();
    expect(JSON.stringify(verify)).not.toContain('SECRET');
  });
});
