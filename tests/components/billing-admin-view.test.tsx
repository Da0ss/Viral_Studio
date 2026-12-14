// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { BillingAdminView } from '@/components/billing-admin-view';
import { translate } from '@/lib/i18n/messages';

vi.mock('@/actions/billing', () => ({ approveKaspiRequest: vi.fn(), rejectKaspiRequest: vi.fn(), undoKaspiDecision: vi.fn() }));
afterEach(() => cleanup());

const t = (key: Parameters<typeof translate>[1], vars?: Record<string, string | number>) => translate('en', key, vars);

it('shows the unavailable message in the recent section when recent decisions failed to load', () => {
  render(<BillingAdminView t={t} locale="en" inbox={[]} inboxFailed={false} requests={[]} decisions={[]} error={false} notice={null} recentFailed conflicts={[]} conflictsFailed={false} />);
  expect(screen.getByRole('alert').textContent).toBe(translate('en', 'msg.billing.unavailable'));
  expect(screen.getByRole('heading', { name: translate('en', 'admin.billing.recent') })).toBeTruthy();
});

it('shows no recent-section alert when recent decisions loaded', () => {
  render(<BillingAdminView t={t} locale="en" inbox={[]} inboxFailed={false} requests={[]} decisions={[]} error={false} notice={null} recentFailed={false} conflicts={[]} conflictsFailed={false} />);
  expect(screen.queryByRole('alert')).toBeNull();
  expect(screen.queryByRole('heading', { name: translate('en', 'admin.billing.recent') })).toBeNull();
});

const conflict = { id: 'c1', user_id: 'user-1', user_email: 'a@example.com', existing_provider: 'stripe' as const, existing_subscription_id: 'sub_existing',
  incoming_subscription_id: 'sub_incoming', incoming_plan: 'pro', incoming_status: 'active', created_at: '2026-12-01T10:00:00Z', resolved_at: null };

it('lists subscription conflicts with both subscription ids and no action buttons', () => {
  render(<BillingAdminView t={t} locale="en" inbox={[]} inboxFailed={false} requests={[]} decisions={[]} error={false} notice={null} recentFailed={false} conflictsFailed={false}
    conflicts={[conflict, { ...conflict, id: 'c2', user_email: null, resolved_at: '2026-12-02T10:00:00Z' }]} />);
  expect(screen.getByRole('heading', { name: translate('en', 'admin.billing.conflicts') })).toBeTruthy();
  expect(screen.getAllByText(/sub_existing/).length).toBe(2);
  expect(screen.getAllByText(/sub_incoming/).length).toBe(2);
  expect(screen.getByText(/a@example.com/)).toBeTruthy();
  expect(screen.getByText(/user-1/)).toBeTruthy();
  expect(screen.getByText(translate('en', 'admin.billing.conflictsHint'))).toBeTruthy();
  expect(screen.queryByRole('button')).toBeNull();
});

it('shows an empty state when there are no subscription conflicts', () => {
  render(<BillingAdminView t={t} locale="en" inbox={[]} inboxFailed={false} requests={[]} decisions={[]} error={false} notice={null} recentFailed={false} conflicts={[]} conflictsFailed={false} />);
  expect(screen.getByText(translate('en', 'admin.billing.conflictsEmpty'))).toBeTruthy();
});

it('shows an alert when subscription conflicts failed to load', () => {
  render(<BillingAdminView t={t} locale="en" inbox={[]} inboxFailed={false} requests={[]} decisions={[]} error={false} notice={null} recentFailed={false} conflicts={[]} conflictsFailed />);
  expect(screen.getByRole('alert').textContent).toBe(translate('en', 'msg.billing.unavailable'));
  expect(screen.queryByText(translate('en', 'admin.billing.conflictsEmpty'))).toBeNull();
});

const pendingRequest = { id: 'r1', reference: 'VS-ABC123', user_email: 'u@example.com', plan: 'pro', amount_kzt: 5000, created_at: '2026-12-01T10:00:00Z',
  receipt_count: 0, last_receipt_id: null, last_comment: null };

it('shows "No receipt yet" for a pending request without receipts', () => {
  render(<BillingAdminView t={t} locale="en" inbox={[]} inboxFailed={false} requests={[pendingRequest]} decisions={[]} error={false} notice={null} recentFailed={false} conflicts={[]} conflictsFailed={false} />);
  expect(screen.getByText(translate('en', 'admin.billing.receiptNone'))).toBeTruthy();
  expect(screen.queryByRole('link', { name: translate('en', 'admin.billing.receiptOpen') })).toBeNull();
});

it('shows the receipt count, a safe link to the last receipt and the comment as plain text', () => {
  const comment = '<img src=x onerror=alert(1)>';
  const { container } = render(<BillingAdminView t={t} locale="en" inbox={[]} inboxFailed={false} requests={[{ ...pendingRequest, receipt_count: 2, last_receipt_id: 'msg-1', last_comment: comment }]}
    decisions={[]} error={false} notice={null} recentFailed={false} conflicts={[]} conflictsFailed={false} />);
  const link = screen.getByRole('link', { name: translate('en', 'admin.billing.receiptOpen') });
  expect(link.getAttribute('href')).toBe('/admin/billing/receipt/msg-1');
  expect(link.getAttribute('target')).toBe('_blank');
  expect(link.getAttribute('rel')).toBe('noopener noreferrer');
  expect(screen.getByText(/Receipts: 2/)).toBeTruthy();
  expect(container.textContent).toContain(comment);
  expect(container.querySelector('img')).toBeNull();
});

it('lists the inbox with unread badge, needs-info marker and a link to the request', () => {
  const item = { id: 'r1', reference: 'VS-1A2B3C', user_email: 'u@example.com', plan: 'pro', amount_kzt: 5000, status: 'pending' as const,
    needs_info: true, unread_count: 3, last_user_message_at: '2026-12-01T10:00:00Z', last_message_at: '2026-12-01T10:00:00Z' };
  render(<BillingAdminView t={t} locale="en" inbox={[item]} inboxFailed={false} requests={[]} decisions={[]} error={false} notice={null} recentFailed={false} conflicts={[]} conflictsFailed={false} />);
  expect(screen.getByRole('heading', { name: translate('en', 'admin.billing.inbox') })).toBeTruthy();
  expect(screen.getByText(translate('en', 'admin.billing.unreadBadge', { count: 3 }))).toBeTruthy();
  expect(screen.getByText(translate('en', 'admin.billing.needsInfo'))).toBeTruthy();
  expect(screen.getByRole('link', { name: translate('en', 'admin.billing.openRequest') }).getAttribute('href')).toBe('/admin/billing/requests/r1');
});

it('shows the purged-receipt text instead of "No receipt yet" and no link', () => {
  render(<BillingAdminView t={t} locale="en" inbox={[]} inboxFailed={false} requests={[{ ...pendingRequest, purged_count: 1 }]} decisions={[]} error={false} notice={null} recentFailed={false} conflicts={[]} conflictsFailed={false} />);
  expect(screen.getByText(translate('en', 'billing.receiptPurged'))).toBeTruthy();
  expect(screen.queryByText(translate('en', 'admin.billing.receiptNone'))).toBeNull();
  expect(screen.queryByRole('link', { name: translate('en', 'admin.billing.receiptOpen') })).toBeNull();
});

it('lists a subscription granted by hand like a confirmed decision, without a reference or undo', () => {
  render(<BillingAdminView t={t} locale="en" inbox={[]} inboxFailed={false} requests={[]} error={false} notice={null} recentFailed={false} conflicts={[]} conflictsFailed={false}
    decisions={[{ id: 'g1', reference: null, user_email: 'client@example.invalid', plan: 'pro', amount_kzt: 5000, status: 'approved', decided_at: '2026-12-14T04:36:58Z', decided_by: null, period_end: '2027-01-14T04:36:58Z', can_undo: false }]} />);
  expect(screen.getByText(/client@example\.invalid/)).toBeTruthy();
  expect(screen.queryByText(/null/)).toBeNull();
  expect(screen.queryByRole('button', { name: t('admin.billing.undo') })).toBeNull();
});
