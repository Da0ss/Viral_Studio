// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { BillingAdminView } from '@/components/billing-admin-view';
import { translate } from '@/lib/i18n/messages';

vi.mock('@/actions/billing', () => ({ approveKaspiRequest: vi.fn(), rejectKaspiRequest: vi.fn(), undoKaspiDecision: vi.fn() }));
afterEach(() => cleanup());

const t = (key: Parameters<typeof translate>[1], vars?: Record<string, string | number>) => translate('en', key, vars);

it('shows the unavailable message in the recent section when recent decisions failed to load', () => {
  render(<BillingAdminView t={t} locale="en" requests={[]} decisions={[]} error={false} notice={null} recentFailed conflicts={[]} conflictsFailed={false} />);
  expect(screen.getByRole('alert').textContent).toBe(translate('en', 'msg.billing.unavailable'));
  expect(screen.getByRole('heading', { name: translate('en', 'admin.billing.recent') })).toBeTruthy();
});

it('shows no recent-section alert when recent decisions loaded', () => {
  render(<BillingAdminView t={t} locale="en" requests={[]} decisions={[]} error={false} notice={null} recentFailed={false} conflicts={[]} conflictsFailed={false} />);
  expect(screen.queryByRole('alert')).toBeNull();
  expect(screen.queryByRole('heading', { name: translate('en', 'admin.billing.recent') })).toBeNull();
});

const conflict = { id: 'c1', user_id: 'user-1', user_email: 'a@example.com', existing_provider: 'stripe' as const, existing_subscription_id: 'sub_existing',
  incoming_subscription_id: 'sub_incoming', incoming_plan: 'pro', incoming_status: 'active', created_at: '2026-12-01T10:00:00Z', resolved_at: null };

it('lists subscription conflicts with both subscription ids and no action buttons', () => {
  render(<BillingAdminView t={t} locale="en" requests={[]} decisions={[]} error={false} notice={null} recentFailed={false} conflictsFailed={false}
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
  render(<BillingAdminView t={t} locale="en" requests={[]} decisions={[]} error={false} notice={null} recentFailed={false} conflicts={[]} conflictsFailed={false} />);
  expect(screen.getByText(translate('en', 'admin.billing.conflictsEmpty'))).toBeTruthy();
});

it('shows an alert when subscription conflicts failed to load', () => {
  render(<BillingAdminView t={t} locale="en" requests={[]} decisions={[]} error={false} notice={null} recentFailed={false} conflicts={[]} conflictsFailed />);
  expect(screen.getByRole('alert').textContent).toBe(translate('en', 'msg.billing.unavailable'));
  expect(screen.queryByText(translate('en', 'admin.billing.conflictsEmpty'))).toBeNull();
});
