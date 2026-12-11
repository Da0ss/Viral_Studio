// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import { LocaleProvider } from '@/components/locale-provider';
import { PageSkeleton, type SkeletonVariant } from '@/components/page-skeleton';
import { translate } from '@/lib/i18n/messages';

afterEach(cleanup);

it.each(['list', 'cards', 'chat', 'form'] as SkeletonVariant[])('renders the %s skeleton as a busy page with hidden placeholders', variant => {
  const { container } = render(<LocaleProvider locale="ru"><PageSkeleton variant={variant} label="loading.projects" /></LocaleProvider>);
  const main = container.querySelector('main')!;
  expect(main.getAttribute('aria-busy')).toBe('true');
  expect(main.className).toContain(`skeleton-page--${variant}`);
  const blocks = container.querySelectorAll('.skeleton');
  expect(blocks.length).toBeGreaterThan(4);
  blocks.forEach(block => expect(block.getAttribute('aria-hidden')).toBe('true'));
});

it.each(['ru', 'en', 'kk'] as const)('announces the loading label in %s', locale => {
  render(<LocaleProvider locale={locale}><PageSkeleton label="loading.messages" /></LocaleProvider>);
  expect(screen.getByRole('status').textContent).toBe(translate(locale, 'loading.messages'));
});

it('renders the head inside the page\'s own classes and tags so it takes the real heading size', () => {
  const { container } = render(<LocaleProvider locale="ru"><PageSkeleton pageClassName="migration-page notifications-page media-page" eyebrow={false} /></LocaleProvider>);
  const main = container.querySelector('main')!;
  expect(main.className).toContain('media-page');
  expect(main.querySelector('small')).toBeNull();
  const heading = main.querySelector('h1')!;
  expect(heading.getAttribute('aria-hidden')).toBe('true');
  expect(heading.querySelector('.skeleton--title')).not.toBeNull();
});
