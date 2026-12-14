// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import { translate } from '@/lib/i18n/messages';
import { LocaleProvider } from '@/components/locale-provider';
import { AccountPicker } from '@/components/agency-account-picker';

afterEach(cleanup);

const t = (key: Parameters<typeof translate>[1], vars?: Record<string, string | number>) => translate('ru', key, vars);
const salon = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
const studio = '0b8f5a4e-2c1d-4e8a-9f3b-6a7c8d9e0f11';
const organizations = [
  { id: salon, name: 'Beauty Lab Almaty', projectNames: ['ИП Адина'], people: [{ name: null, email: 'owner@salon.example' }], clientNames: [] },
  { id: studio, name: 'Моя студия', people: [{ name: null, email: 'other@mail.example' }], clientNames: [] },
];
const renderPicker = (defaultValue: string | null = null) => render(<LocaleProvider locale="ru"><form>
  <AccountPicker organizations={organizations} withoutStudio={[{ name: null, email: 'adina.client@mail.example' }]} defaultValue={defaultValue} />
</form></LocaleProvider>);
const hidden = () => document.querySelector<HTMLInputElement>('input[name=organizationId]')!;

it('finds a studio by a member email and sends its id with the form', () => {
  renderPicker();
  expect(hidden().value).toBe('');
  const search = screen.getByRole('combobox', { name: t('admin.agency.account.search') });
  fireEvent.change(search, { target: { value: 'other@' } });
  const options = screen.getAllByRole('option');
  expect(options).toHaveLength(1);
  expect(options[0].textContent).toContain('other@mail.example');
  fireEvent.click(options[0]);
  expect(hidden().value).toBe(studio);
  expect(screen.getByText('Моя студия')).toBeTruthy();
});

it('shows the project name first and finds the studio by it', () => {
  renderPicker();
  fireEvent.change(screen.getByRole('combobox'), { target: { value: 'ип адина' } });
  const options = screen.getAllByRole('option');
  expect(options).toHaveLength(1);
  expect(options[0].querySelector('strong')!.textContent).toBe('ИП Адина');
  expect(options[0].textContent).toContain(t('admin.agency.account.studio', { name: 'Beauty Lab Almaty' }));
  fireEvent.click(options[0]);
  expect(hidden().value).toBe(salon);
});

it('picks the highlighted studio with Enter and unlinks it', () => {
  renderPicker(salon);
  expect(hidden().value).toBe(salon);
  const search = screen.getByRole('combobox');
  fireEvent.focus(search);
  fireEvent.keyDown(search, { key: 'ArrowDown' });
  fireEvent.keyDown(search, { key: 'Enter' });
  expect(hidden().value).toBe(studio);
  fireEvent.click(screen.getByRole('button', { name: t('admin.agency.account.unlink') }));
  expect(hidden().value).toBe('');
});

it('says why a user without a studio cannot be linked', () => {
  renderPicker();
  fireEvent.change(screen.getByRole('combobox'), { target: { value: 'adina' } });
  expect(screen.queryAllByRole('option')).toHaveLength(0);
  expect(screen.getByText(t('admin.agency.account.empty'))).toBeTruthy();
  expect(screen.getByText('adina.client@mail.example')).toBeTruthy();
});
