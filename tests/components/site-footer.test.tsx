// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import { LocaleProvider } from '@/components/locale-provider';
import { SiteFooter } from '@/components/site-footer';

afterEach(cleanup);

it('links the offer, the privacy policy and the contacts', () => {
  render(<LocaleProvider locale="ru"><SiteFooter /></LocaleProvider>);
  const nav = screen.getByRole('navigation', { name: 'Документы и контакты' });
  expect(nav).not.toBeNull();
  expect(screen.getByRole('link', { name: 'Публичная оферта' }).getAttribute('href')).toBe('/oferta');
  expect(screen.getByRole('link', { name: 'Политика конфиденциальности' }).getAttribute('href')).toBe('/privacy');
  expect(screen.getByRole('link', { name: 'Контакты' }).getAttribute('href')).toBe('/contacts');
});

it('translates the links', () => {
  render(<LocaleProvider locale="kk"><SiteFooter /></LocaleProvider>);
  expect(screen.getByRole('link', { name: 'Жария оферта' })).not.toBeNull();
});
