// @vitest-environment jsdom
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { AnalyticsEventFlush } from '@/components/analytics-event-flush';

afterEach(() => { cleanup(); vi.useRealTimers(); delete (window as Window & { gtag?: unknown }).gtag; });

it('sends the event left by a server redirect and deletes the cookie', () => {
  vi.useFakeTimers();
  const gtag = vi.fn();
  (window as Window & { gtag?: unknown }).gtag = gtag;
  document.cookie = 'vs_ga_event=login; Path=/';
  render(<AnalyticsEventFlush />);
  act(() => { vi.advanceTimersByTime(300); });
  expect(gtag).toHaveBeenCalledWith('event', 'login', { method: 'email' });
  expect(document.cookie).not.toContain('vs_ga_event');
});

it('ignores an unknown event name', () => {
  vi.useFakeTimers();
  const gtag = vi.fn();
  (window as Window & { gtag?: unknown }).gtag = gtag;
  document.cookie = 'vs_ga_event=purchase; Path=/';
  render(<AnalyticsEventFlush />);
  act(() => { vi.advanceTimersByTime(1000); });
  expect(gtag).not.toHaveBeenCalled();
  expect(document.cookie).not.toContain('vs_ga_event');
});
