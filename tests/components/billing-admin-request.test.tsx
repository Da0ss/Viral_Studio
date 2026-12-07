// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
vi.mock('@/actions/billing', () => ({ approveKaspiRequest: vi.fn(), rejectKaspiRequest: vi.fn() }));
vi.mock('@/actions/billing-chat', () => ({ sendOperatorMessage: vi.fn() }));
import { BillingAdminRequest } from '@/components/billing-admin-request';
import { translate } from '@/lib/i18n/messages';

afterEach(() => cleanup());
const t = (key: Parameters<typeof translate>[1], vars?: Record<string, string | number>) => translate('en', key, vars);
const request = { id: 'r1', reference: 'VS-1A2B3C', user_email: 'u@example.test', plan: 'pro', amount_kzt: 5000, status: 'approved' as const,
  created_at: '2026-08-01T10:00:00Z', decided_at: '2026-08-02T10:00:00Z', decided_by: 'op@example.test', needs_info: false };

it('shows "receipt deleted after 90 days" without a link for a purged receipt', () => {
  const messages = [{ id: 'm1', author: 'user' as const, operator: null, body: '', has_attachment: false, attachment_mime: null, attachment_purged: true, created_at: '2026-08-01T11:00:00Z' }];
  render(<BillingAdminRequest t={t} locale="en" request={request} messages={messages} failed={false} notice={null} />);
  expect(screen.getByText('Receipt deleted after 90 days')).toBeTruthy();
  expect(document.querySelector('a[href*="/receipt/"]')).toBeNull();
});
