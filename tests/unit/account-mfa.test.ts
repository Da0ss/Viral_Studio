import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  getUser: vi.fn(), getClaims: vi.fn(),
  listFactors: vi.fn(), unenroll: vi.fn(), challenge: vi.fn(), verify: vi.fn(),
  isBillingAdmin: vi.fn(),
  redirect: vi.fn((path: string) => { throw new Error(`REDIRECT ${path}`); }),
  revalidatePath: vi.fn(),
}));
vi.mock('server-only', () => ({}));
vi.mock('next/navigation', () => ({ redirect: mocks.redirect }));
vi.mock('next/cache', () => ({ revalidatePath: mocks.revalidatePath }));
vi.mock('@/lib/billing', () => ({ isBillingAdmin: mocks.isBillingAdmin }));
vi.mock('@/lib/i18n/server', () => ({ getServerTranslator: async () => ({ locale: 'en', t: (key: string) => key }) }));
vi.mock('@/actions/auth', () => ({ logout: vi.fn() }));
vi.mock('@/lib/supabase/server', () => ({
  createClient: async () => ({ auth: { getUser: mocks.getUser, getClaims: mocks.getClaims, mfa: { listFactors: mocks.listFactors, unenroll: mocks.unenroll, challenge: mocks.challenge, verify: mocks.verify } } }),
}));

import { disableTotp, enableTotp, verifySignInCode } from '@/actions/account-mfa';
import MfaPage from '@/app/mfa/page';

const factor = (id: string, status: 'verified' | 'unverified', factor_type = 'totp') => ({ id, status, factor_type });
const form = (fields: Record<string, string>) => { const data = new FormData(); for (const [key, value] of Object.entries(fields)) data.set(key, value); return data; };
const run = async (promise: Promise<unknown>) => { try { return await promise; } catch (error) { return String((error as Error).message); } };

beforeEach(() => {
  vi.resetAllMocks();
  vi.spyOn(console, 'error').mockImplementation(() => {});
  mocks.getUser.mockResolvedValue({ data: { user: { id: 'user-1' } }, error: null });
  mocks.getClaims.mockResolvedValue({ data: { claims: { sub: 'user-1', aal: 'aal1' } } });
  mocks.listFactors.mockResolvedValue({ data: { all: [factor('f-1', 'verified')] }, error: null });
  mocks.unenroll.mockResolvedValue({ data: {}, error: null });
  mocks.challenge.mockResolvedValue({ data: { id: 'c-1' }, error: null });
  mocks.verify.mockResolvedValue({ data: {}, error: null });
  mocks.isBillingAdmin.mockReturnValue(false);
});

describe('verifySignInCode', () => {
  it('rejects anything that is not 6 digits before touching Supabase', async () => {
    for (const code of ['', '12345', 'abcdef', '1234567']) {
      expect(await run(verifySignInCode({}, form({ code, next: '/create' })))).toEqual({ error: 'msg.adminMfa.invalidCode' });
    }
    expect(mocks.challenge).not.toHaveBeenCalled();
  });

  it('verifies the account\'s factor and goes to a safe next page only', async () => {
    expect(await run(verifySignInCode({}, form({ code: '123456', next: '/projects?x=1' })))).toBe('REDIRECT /projects?x=1');
    expect(mocks.verify).toHaveBeenCalledWith({ factorId: 'f-1', challengeId: 'c-1', code: '123456' });
    expect(await run(verifySignInCode({}, form({ code: '123456', next: 'https://evil.example' })))).toBe('REDIRECT /create');
  });

  it('keeps the user on the page for a wrong code', async () => {
    mocks.verify.mockResolvedValue({ data: null, error: { message: 'Invalid TOTP code entered' } });
    expect(await run(verifySignInCode({}, form({ code: '123456' })))).toEqual({ error: 'msg.adminMfa.wrongCode' });
    expect(mocks.redirect).not.toHaveBeenCalled();
  });

  it('asks to sign in again without a session and fails closed when factors cannot be read', async () => {
    mocks.getUser.mockResolvedValue({ data: { user: null }, error: null });
    expect(await run(verifySignInCode({}, form({ code: '123456' })))).toEqual({ error: 'msg.auth.sessionExpired' });
    mocks.getUser.mockResolvedValue({ data: { user: { id: 'user-1' } }, error: null });
    mocks.listFactors.mockResolvedValue({ data: null, error: { message: 'down' } });
    expect(await run(verifySignInCode({}, form({ code: '123456' })))).toEqual({ error: 'msg.adminMfa.failed' });
  });
});

describe('enableTotp', () => {
  it('finishes the enrollment of the user\'s own unverified factor', async () => {
    mocks.listFactors.mockResolvedValue({ data: { all: [factor('f-new', 'unverified')] }, error: null });
    expect(await run(enableTotp({}, form({ code: '123456', factorId: 'f-new' })))).toBe('REDIRECT /profile?mfa=enabled');
    expect(mocks.verify).toHaveBeenCalledWith({ factorId: 'f-new', challengeId: 'c-1', code: '123456' });
  });

  it('refuses a factor id that is not one of the user\'s unverified TOTP factors', async () => {
    mocks.listFactors.mockResolvedValue({ data: { all: [factor('f-phone', 'unverified', 'phone')] }, error: null });
    expect(await run(enableTotp({}, form({ code: '123456', factorId: 'f-phone' })))).toEqual({ error: 'msg.adminMfa.failed' });
    expect(await run(enableTotp({}, form({ code: '123456', factorId: 'foreign' })))).toEqual({ error: 'msg.adminMfa.failed' });
    expect(mocks.verify).not.toHaveBeenCalled();
  });
});

describe('disableTotp', () => {
  it('removes the factor only after a correct code', async () => {
    mocks.verify.mockResolvedValue({ data: null, error: { message: 'Invalid TOTP code entered' } });
    expect(await run(disableTotp({}, form({ code: '123456' })))).toEqual({ error: 'msg.adminMfa.wrongCode' });
    expect(mocks.unenroll).not.toHaveBeenCalled();
    mocks.verify.mockResolvedValue({ data: {}, error: null });
    expect(await run(disableTotp({}, form({ code: '123456' })))).toBe('REDIRECT /profile?mfa=disabled');
    expect(mocks.unenroll).toHaveBeenCalledWith({ factorId: 'f-1' });
    expect(mocks.verify.mock.invocationCallOrder[1]).toBeLessThan(mocks.unenroll.mock.invocationCallOrder[0]);
  });

  it('does not let a billing admin turn it off', async () => {
    mocks.isBillingAdmin.mockReturnValue(true);
    expect(await run(disableTotp({}, form({ code: '123456' })))).toEqual({ error: 'msg.accountMfa.adminRequired' });
    expect(mocks.challenge).not.toHaveBeenCalled();
    expect(mocks.unenroll).not.toHaveBeenCalled();
  });
});

describe('/mfa page', () => {
  const render = async (next?: string) => run(MfaPage({ searchParams: Promise.resolve(next ? { next } : {}) }));

  it('shows the code form for a password-only session of an account with a factor', async () => {
    const page = await render('/create');
    expect(typeof page).toBe('object');
    expect(mocks.redirect).not.toHaveBeenCalled();
  });

  it('moves on when there is nothing to ask', async () => {
    mocks.getClaims.mockResolvedValue({ data: { claims: { sub: 'user-1', aal: 'aal2' } } });
    expect(await render('/projects')).toBe('REDIRECT /projects');
    mocks.getClaims.mockResolvedValue({ data: { claims: { sub: 'user-1', aal: 'aal1' } } });
    mocks.listFactors.mockResolvedValue({ data: { all: [] }, error: null });
    expect(await render('/projects')).toBe('REDIRECT /projects');
    mocks.getUser.mockResolvedValue({ data: { user: null }, error: null });
    expect(await render('/projects')).toBe('REDIRECT /login?next=%2Fprojects');
  });
});
