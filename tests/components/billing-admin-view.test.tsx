// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { BillingAdminView } from '@/components/billing-admin-view';
import { translate } from '@/lib/i18n/messages';

vi.mock('@/actions/billing', () => ({ approveKaspiRequest: vi.fn(), rejectKaspiRequest: vi.fn(), undoKaspiDecision: vi.fn() }));
afterEach(() => cleanup());

const t = (key: Parameters<typeof translate>[1], vars?: Record<string, string | number>) => translate('en', key, vars);

it('shows the unavailable message in the recent section when recent decisions failed to load', () => {
  render(<BillingAdminView t={t} locale="en" requests={[]} decisions={[]} error={false} notice={null} recentFailed />);
  expect(screen.getByRole('alert').textContent).toBe(translate('en', 'msg.billing.unavailable'));
  expect(screen.getByRole('heading', { name: translate('en', 'admin.billing.recent') })).toBeTruthy();
});

it('shows no recent-section alert when recent decisions loaded', () => {
  render(<BillingAdminView t={t} locale="en" requests={[]} decisions={[]} error={false} notice={null} recentFailed={false} />);
  expect(screen.queryByRole('alert')).toBeNull();
  expect(screen.queryByRole('heading', { name: translate('en', 'admin.billing.recent') })).toBeNull();
});
