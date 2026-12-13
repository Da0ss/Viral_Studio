// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { LocaleProvider } from '@/components/locale-provider';
import { Header } from '@/components/header';

vi.mock('next/navigation', () => ({ usePathname: () => '/projects' }));
vi.mock('@/actions/auth', () => ({ logout: vi.fn() }));
afterEach(cleanup);

it('describes the mobile menu action that the button will perform', () => {
  render(<LocaleProvider locale="en"><Header user={null} /></LocaleProvider>);
  const button = screen.getByRole('button', { name: 'Open menu' });
  expect(button.getAttribute('aria-expanded')).toBe('false');
  expect(button.getAttribute('aria-controls')).toBe('mobile-nav');
  expect(document.getElementById('mobile-nav')).not.toBeNull();
  fireEvent.click(button);
  expect(screen.getByRole('button', { name: 'Close menu' }).getAttribute('aria-expanded')).toBe('true');
});

it('closes the open mobile menu on Escape and returns focus to the toggle', () => {
  render(<LocaleProvider locale="kk"><Header user={null} /></LocaleProvider>);
  fireEvent.click(screen.getByRole('button', { name: 'Мәзірді ашу' }));
  fireEvent.keyDown(document, { key: 'Escape' });
  const button = screen.getByRole('button', { name: 'Мәзірді ашу' });
  expect(button.getAttribute('aria-expanded')).toBe('false');
  expect(document.activeElement).toBe(button);
});

it('shows no billing link and never polls for non-admins', () => {
  const fetchMock = vi.fn();
  vi.stubGlobal('fetch', fetchMock);
  render(<LocaleProvider locale="en"><Header user={{ email: 'a@example.test' }} /></LocaleProvider>);
  expect(screen.queryByRole('link', { name: /Kaspi payments/ })).toBeNull();
  expect(fetchMock).not.toHaveBeenCalled();
  vi.unstubAllGlobals();
});

it('shows the unread count for billing admins', async () => {
  const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ count: 3 }), { status: 200 }));
  vi.stubGlobal('fetch', fetchMock);
  render(<LocaleProvider locale="en"><Header user={{ email: 'a@example.test' }} billingAdmin /></LocaleProvider>);
  expect(await screen.findByRole('link', { name: 'Kaspi payments: 3 unread' })).toBeTruthy();
  expect(fetchMock).toHaveBeenCalledWith('/admin/billing/unread', expect.objectContaining({ cache: 'no-store' }));
  vi.unstubAllGlobals();
});

it('shows the client cabinet link only when the team confirmed a contract', () => {
  const { unmount } = render(<LocaleProvider locale="en"><Header user={{ email: 'a@example.test' }} /></LocaleProvider>);
  expect(screen.queryAllByRole('link', { name: 'Client area' })).toHaveLength(0);
  unmount();
  render(<LocaleProvider locale="en"><Header user={{ email: 'a@example.test' }} hasCabinet /></LocaleProvider>);
  expect(screen.getAllByRole('link', { name: 'Client area' }).length).toBeGreaterThan(0);
  expect(screen.getAllByRole('link', { name: 'Client area' })[0].getAttribute('href')).toBe('/cabinet');
});

it('offers guests sign-up in the mobile menu and hides links that only lead to sign-in', () => {
  render(<LocaleProvider locale="en"><Header user={null} /></LocaleProvider>);
  expect(screen.queryByRole('link', { name: 'Search projects' })).toBeNull();
  expect(screen.queryByRole('link', { name: 'History' })).toBeNull();
  expect(screen.getByRole('link', { name: 'Create account' }).getAttribute('href')).toBe('/register');
});

it('shows the generation history link to signed-in users', () => {
  render(<LocaleProvider locale="en"><Header user={{ email: 'a@example.test' }} /></LocaleProvider>);
  const links = screen.getAllByRole('link', { name: 'History' });
  expect(links.length).toBeGreaterThan(0);
  expect(links.every(link => link.getAttribute('href') === '/generations')).toBe(true);
});

it('shows guests only the public pricing link, not the app pages that lead to sign-in', () => {
  render(<LocaleProvider locale="en"><Header user={null} /></LocaleProvider>);
  for (const name of ['Create', 'Projects', 'Team', 'Media library']) expect(screen.queryByRole('link', { name })).toBeNull();
  expect(screen.getAllByRole('link', { name: 'Pricing' }).every(link => link.getAttribute('href') === '/pricing')).toBe(true);
});

it('shows the app pages to signed-in users', () => {
  render(<LocaleProvider locale="en"><Header user={{ email: 'a@example.test' }} /></LocaleProvider>);
  for (const name of ['Create', 'Projects', 'Team', 'Media library', 'Pricing']) expect(screen.getAllByRole('link', { name }).length).toBeGreaterThan(0);
});
