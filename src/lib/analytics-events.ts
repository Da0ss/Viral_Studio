// GA4 product events. The list is closed so a typo cannot create a new event in the report.
// Never put an email, a name, a prompt or another personal value in the params.
export const analyticsEvents = [
  'sign_up', 'login', 'generation_start', 'generation_complete', 'generation_fail', 'video_download',
  'begin_checkout', 'purchase',
] as const;

export type AnalyticsEvent = (typeof analyticsEvents)[number];
export type AnalyticsParams = Record<string, string | number | boolean>;

// Server actions that end in redirect() cannot run browser code, so they leave the event name
// in this short-lived cookie. <AnalyticsEventFlush /> sends it on the next page and deletes it.
export const PENDING_EVENT_COOKIE = 'vs_ga_event';

export function isAnalyticsEvent(value: unknown): value is AnalyticsEvent {
  return typeof value === 'string' && (analyticsEvents as readonly string[]).includes(value);
}

type GtagWindow = Window & { gtag?: (...args: unknown[]) => void; dataLayer?: unknown[] };

/** Sends a GA4 event. Does nothing when GA4 is not loaded (local runs, tests, previews). */
export function trackEvent(name: AnalyticsEvent, params: AnalyticsParams = {}): void {
  if (typeof window === 'undefined') return;
  const target = window as GtagWindow;
  try {
    if (typeof target.gtag === 'function') target.gtag('event', name, params);
  } catch { /* Analytics must never break the product flow. */ }
}
