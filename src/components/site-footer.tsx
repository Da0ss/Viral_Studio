'use client';

import Link from 'next/link';
import { useI18n } from '@/components/locale-provider';

const links = [
  { href: '/oferta', key: 'footer.oferta' },
  { href: '/privacy', key: 'footer.privacy' },
  { href: '/contacts', key: 'footer.contacts' },
] as const;

/** Links to the legal documents and contacts on every page. Payments need them reachable without signing in. */
export function SiteFooter() {
  const { t } = useI18n();
  return <footer className="site-footer">
    <p>© {new Date().getFullYear()} PopLab</p>
    <nav aria-label={t('footer.label')}>
      {links.map(link => <Link key={link.href} href={link.href}>{t(link.key)}</Link>)}
    </nav>
  </footer>;
}
