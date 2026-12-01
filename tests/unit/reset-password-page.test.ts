import { isValidElement, type ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));
vi.mock('@/actions/auth', () => ({ updatePassword: vi.fn() }));
vi.mock('@/components/auth-form', () => ({ AuthForm: function AuthForm() { return null; } }));
vi.mock('@/lib/profile', () => ({ getCurrentProfile: async () => ({ language: 'en' }) }));
import ResetPasswordPage from '@/app/reset-password/page';

function find(node: ReactNode, match: (element: { type: unknown; props: Record<string, unknown> }) => boolean): { type: unknown; props: Record<string, unknown> } | null {
  if (Array.isArray(node)) { for (const child of node) { const found = find(child, match); if (found) return found; } return null; }
  if (!isValidElement(node)) return null;
  const element = node as unknown as { type: unknown; props: Record<string, unknown> };
  if (match(element)) return element;
  return find(element.props.children as ReactNode, match);
}
const isStatus = (element: { props: Record<string, unknown> }) => element.props.role === 'status';
const isForm = (element: { type: unknown }) => typeof element.type === 'function' && (element.type as { name?: string }).name === 'AuthForm';

describe('reset-password page', () => {
  it('renders the server confirmation instead of the form when updated=1', async () => {
    const page = await ResetPasswordPage({ searchParams: Promise.resolve({ updated: '1' }) });
    expect(find(page, isStatus)?.props.children).toBe('Password updated. You can continue working.');
    expect(find(page, isForm)).toBeNull();
  });
  it.each([[{}], [{ updated: '0' }], [{ updated: ['1', '1'] }]])('renders the form without a status for %j', async (params) => {
    const page = await ResetPasswordPage({ searchParams: Promise.resolve(params) });
    expect(find(page, isStatus)).toBeNull();
    expect(find(page, isForm)).not.toBeNull();
  });
});
