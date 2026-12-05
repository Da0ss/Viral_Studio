// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { isAnalyticsEvent, trackEvent } from '@/lib/analytics-events';

type GtagWindow = Window & { gtag?: unknown };
afterEach(() => { delete (window as GtagWindow).gtag; });

describe('trackEvent', () => {
  it('sends a GA4 event through gtag', () => {
    const gtag = vi.fn();
    (window as GtagWindow).gtag = gtag;
    trackEvent('generation_start', { model: 'ltx' });
    expect(gtag).toHaveBeenCalledWith('event', 'generation_start', { model: 'ltx' });
  });
  it('does nothing without GA4 and never throws from a broken tag', () => {
    expect(() => trackEvent('login')).not.toThrow();
    (window as GtagWindow).gtag = () => { throw new Error('blocked'); };
    expect(() => trackEvent('login')).not.toThrow();
  });
  it('accepts only known event names', () => {
    expect(isAnalyticsEvent('sign_up')).toBe(true);
    expect(isAnalyticsEvent('begin_checkout')).toBe(true);
    expect(isAnalyticsEvent('purchase')).toBe(true);
    expect(isAnalyticsEvent('refund')).toBe(false);
    expect(isAnalyticsEvent(null)).toBe(false);
  });
});
