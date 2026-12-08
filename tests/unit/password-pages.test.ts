import { isValidElement, type ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));
vi.mock('next/link', () => ({ default: () => null }));
const mocks = vi.hoisted(() => ({ client: vi.fn(), getUser: vi.fn(), getClaims: vi.fn(), listFactors: vi.fn(), cookieGet: vi.fn() }));
vi.mock('@/actions/auth', () => ({ updatePassword: vi.fn(), changePassword: vi.fn() }));
vi.mock('@/components/auth-form', () => ({ AuthForm: () => null }));
vi.mock('@/lib/supabase/server', () => ({ createClient: mocks.client }));
vi.mock('@/lib/profile', () => ({ getCurrentProfile: async () => ({ language: 'en' }) }));
vi.mock('@/lib/i18n/server', () => ({ getServerTranslator: async () => ({ t: (key: string) => key }) }));
vi.mock('@/lib/auth/recovery', () => ({ PASSWORD_CHANGE_COOKIE: 'pw_change', verifyPasswordChangeMarker: () => true }));
vi.mock('next/headers', () => ({ cookies: async () => ({ get: mocks.cookieGet }) }));
vi.mock('next/navigation', () => ({ redirect: (path: string) => { throw new Error(`NEXT_REDIRECT:${path}`); } }));
import ResetPasswordPage from '@/app/reset-password/page';
import ChangePasswordPage from '@/app/change-password/page';
import { AuthForm } from '@/components/auth-form';

type Props = { requireTotp?: boolean; mode?: string; children?: ReactNode };

function findForm(node: ReactNode): Props | null {
  if (Array.isArray(node)) { for (const child of node) { const found = findForm(child); if (found) return found; } return null; }
  if (!isValidElement(node)) return null;
  if (node.type === AuthForm) return node.props as Props;
  return findForm((node.props as Props).children);
}

const totp = { id: 'f1', factor_type: 'totp', status: 'verified' };
const pages = [['reset', ResetPasswordPage], ['change', ChangePasswordPage]] as const;

describe.each(pages)('%s password page', (mode, Page) => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.client.mockResolvedValue({ auth: { getUser: mocks.getUser, getClaims: mocks.getClaims, mfa: { listFactors: mocks.listFactors } } });
    mocks.getUser.mockResolvedValue({ data: { user: { id: 'user' } } });
    mocks.getClaims.mockResolvedValue({ data: { claims: { session_id: 's', aal: 'aal1' } } });
    mocks.listFactors.mockResolvedValue({ data: { all: [] }, error: null });
    mocks.cookieGet.mockReturnValue({ value: 'x' });
  });

  it('asks for the code with a verified TOTP factor on an aal1 session', async () => {
    mocks.listFactors.mockResolvedValue({ data: { all: [totp] }, error: null });
    expect(findForm(await Page())).toMatchObject({ mode, requireTotp: true });
  });

  it.each([
    ['no factors', () => undefined],
    ['an unverified factor only', () => mocks.listFactors.mockResolvedValue({ data: { all: [{ ...totp, status: 'unverified' }] }, error: null })],
    ['an aal2 session', () => { mocks.listFactors.mockResolvedValue({ data: { all: [totp] }, error: null }); mocks.getClaims.mockResolvedValue({ data: { claims: { session_id: 's', aal: 'aal2' } } }); }],
    ['an unreachable Auth server', () => mocks.listFactors.mockRejectedValue(new Error('down'))],
  ])('does not ask for the code with %s', async (_label, arrange) => {
    arrange();
    expect(findForm(await Page())).toMatchObject({ mode, requireTotp: false });
  });
});
