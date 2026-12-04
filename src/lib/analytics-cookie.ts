import 'server-only';
import { cookies } from 'next/headers';
import { PENDING_EVENT_COOKIE, type AnalyticsEvent } from '@/lib/analytics-events';

/** Leaves a GA4 event for the next page. Server actions call it before redirect(). */
export async function queueAnalyticsEvent(name: AnalyticsEvent): Promise<void> {
  try {
    const store = await cookies();
    // Not httpOnly: the client flush component must read and delete it.
    store.set(PENDING_EVENT_COOKIE, name, { path: '/', maxAge: 60, sameSite: 'lax', secure: process.env.NODE_ENV === 'production' });
  } catch { /* Analytics must never block sign-in. */ }
}
