import { isValidElement, type ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));
vi.mock('next/link', () => ({ default: () => null }));
const actions = vi.hoisted(() => ({ requestPasswordReset: vi.fn(), verifyPasswordResetCode: vi.fn() }));
vi.mock('@/actions/auth', () => actions);
vi.mock('@/components/auth-form', () => ({ EmailCodeForm: () => null }));
vi.mock('@/lib/profile', () => ({ getCurrentProfile: async () => ({ language: 'en' }) }));
import ForgotPasswordPage from '@/app/forgot-password/page';
import { EmailCodeForm } from '@/components/auth-form';

type Props = { withEmail?: boolean; sendCode?: unknown; verifyCode?: unknown; children?: ReactNode };

function findForm(node: ReactNode): Props | null {
  if (Array.isArray(node)) { for (const child of node) { const found = findForm(child); if (found) return found; } return null; }
  if (!isValidElement(node)) return null;
  if (node.type === EmailCodeForm) return node.props as Props;
  return findForm((node.props as Props).children);
}

describe('forgot-password page', () => {
  it('renders the email code form with the reset actions', async () => {
    const props = findForm(await ForgotPasswordPage());
    expect(props).toMatchObject({ withEmail: true, sendCode: actions.requestPasswordReset, verifyCode: actions.verifyPasswordResetCode });
  });
});
