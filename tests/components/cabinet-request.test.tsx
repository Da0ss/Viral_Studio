// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { translate } from '@/lib/i18n/messages';
import { LocaleProvider } from '@/components/locale-provider';

vi.mock('@/actions/agency-client', () => ({
  requestAgencyPackage: vi.fn(), withdrawAgencyRequest: vi.fn(), requestVideoRevision: vi.fn(),
}));

import { CabinetListView } from '@/components/client-cabinet-view';

afterEach(cleanup);

const t = (key: Parameters<typeof translate>[1], vars?: Record<string, string | number>) => translate('ru', key, vars);
const dealId = '7c9e6679-7425-40de-944b-e07fc1f90ae7';

it('shows the request form in the cabinet when there is no open request', () => {
  render(<LocaleProvider locale="ru"><CabinetListView t={t} locale="ru" state="ok" deals={[]} notice={null} status={{ hasCabinet: false, request: null }} /></LocaleProvider>);
  expect(screen.getByRole('heading', { name: t('package.request.title') })).toBeTruthy();
  expect(screen.getByRole('button', { name: t('package.request.submit') })).toBeTruthy();
  expect(document.getElementById('start-request')).not.toBeNull();
});

it('shows the open request with a way to withdraw it instead of a second form', () => {
  render(<LocaleProvider locale="ru"><CabinetListView t={t} locale="ru" state="ok" deals={[]} notice="requested"
    status={{ hasCabinet: false, request: { id: dealId, packageName: 'Старт', createdAt: '2026-12-13T05:00:00Z' } }} /></LocaleProvider>);
  expect(screen.getByRole('button', { name: t('cabinet.withdraw') })).toBeTruthy();
  expect(screen.queryByRole('button', { name: t('package.request.submit') })).toBeNull();
  expect(screen.getByRole('status').textContent).toBe(t('cabinet.notice.requested'));
});

it('hides the form when the cabinet could not load', () => {
  render(<LocaleProvider locale="ru"><CabinetListView t={t} locale="ru" state="failed" deals={[]} notice={null} /></LocaleProvider>);
  expect(screen.queryByRole('button', { name: t('package.request.submit') })).toBeNull();
});
