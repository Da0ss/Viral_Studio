'use client';

import { useEffect } from 'react';
import { isAnalyticsEvent, PENDING_EVENT_COOKIE, trackEvent } from '@/lib/analytics-events';

function readPendingEvent(): string | null {
  const prefix = `${PENDING_EVENT_COOKIE}=`;
  const entry = document.cookie.split('; ').find(part => part.startsWith(prefix));
  return entry ? decodeURIComponent(entry.slice(prefix.length)) : null;
}

/** Sends the event that a server redirect left in a cookie (login, sign_up), then deletes the cookie. */
export function AnalyticsEventFlush() {
  useEffect(() => {
    const name = readPendingEvent();
    if (!name) return;
    document.cookie = `${PENDING_EVENT_COOKIE}=; Max-Age=0; Path=/; SameSite=Lax`;
    if (!isAnalyticsEvent(name)) return;
    // gtag loads afterInteractive; wait for it so the event is not lost.
    let attempts = 0;
    const timer = window.setInterval(() => {
      attempts += 1;
      const ready = typeof (window as Window & { gtag?: unknown }).gtag === 'function';
      if (ready) trackEvent(name, { method: 'email' });
      if (ready || attempts >= 20) window.clearInterval(timer);
    }, 250);
    return () => window.clearInterval(timer);
  }, []);
  return null;
}
