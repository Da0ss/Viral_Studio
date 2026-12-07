'use client';

import Link from 'next/link';
import type { Route } from 'next';
import { useEffect, useState } from 'react';
import { useI18n } from '@/components/locale-provider';

const pollMs = 30_000;

/**
 * Header link to /admin/billing with the unread count. Rendered only for billing admins (decided on the server);
 * polls once every 30 seconds while the tab is visible; a 404 (no TOTP session yet) shows no badge.
 */
export function BillingInboxLink() {
  const { t } = useI18n();
  const [count, setCount] = useState(0);
  useEffect(() => {
    let stopped = false;
    let timer: ReturnType<typeof setInterval> | undefined;
    async function load() {
      if (stopped || document.visibilityState !== 'visible') return;
      try {
        const response = await fetch('/admin/billing/unread', { cache: 'no-store', credentials: 'same-origin' });
        // 404: no TOTP-verified session yet. Keep polling: after /admin/mfa the layout stays mounted.
        if (response.status === 404) { setCount(0); return; }
        if (!response.ok) return;
        const data = (await response.json()) as { count?: unknown };
        if (!stopped && typeof data.count === 'number' && Number.isFinite(data.count)) setCount(Math.max(0, Math.floor(data.count)));
      } catch {
        // Offline or a redirect to the login page: keep the last count and try again later.
      }
    }
    const onVisible = () => { if (document.visibilityState === 'visible') void load(); };
    void load();
    timer = setInterval(() => void load(), pollMs);
    document.addEventListener('visibilitychange', onVisible);
    return () => { stopped = true; if (timer) clearInterval(timer); document.removeEventListener('visibilitychange', onVisible); };
  }, []);
  return <Link className="icon-button billing-inbox-link" href={'/admin/billing' as Route}
    aria-label={count > 0 ? t('nav.billingAdminUnread', { count }) : t('nav.billingAdmin')}>
    <i className="icon ph ph-credit-card" aria-hidden="true" />
    {count > 0 && <span className="billing-inbox-badge" aria-hidden="true">{count > 99 ? '99+' : count}</span>}
  </Link>;
}
