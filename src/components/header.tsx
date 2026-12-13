'use client';

import Link from 'next/link';
import type { Route } from 'next';
import { usePathname } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { logout } from '@/actions/auth';
import type { StudioRoute } from '@/types/studio';
import { useI18n } from '@/components/locale-provider';
import { BillingInboxLink } from '@/components/billing-inbox-link';

const navigation: Array<{ href: StudioRoute; key: 'nav.create' | 'nav.projects' | 'nav.team' | 'nav.media' | 'nav.pricing' }> = [
  { href: '/create', key: 'nav.create' }, { href: '/projects', key: 'nav.projects' },
  { href: '/team', key: 'nav.team' }, { href: '/media', key: 'nav.media' }, { href: '/pricing', key: 'nav.pricing' },
];

interface HeaderProps { user: { email?: string | null; name?: string } | null; billingAdmin?: boolean; hasCabinet?: boolean; unreadNotifications?: number; }

export function Header({ user, billingAdmin = false, hasCabinet = false, unreadNotifications = 0 }: HeaderProps) {
  const pathname = usePathname();
  const { t } = useI18n();
  // A guest sees only the public pricing link: the app pages (Create, Projects, Team, Media) all lead to sign-in.
  const links = user ? navigation : navigation.filter(item => item.href === '/pricing');
  const [isMobileMenuOpen, setMobileMenuOpen] = useState(false);
  const menuButton = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!isMobileMenuOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      setMobileMenuOpen(false);
      menuButton.current?.focus();
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [isMobileMenuOpen]);

  return (
    <header className="topbar">
      <Link className="brand" href="/" aria-label="PopLab">
        <b>Pop</b><span>Lab</span><em>{t('nav.taglineLine1')}<br />{t('nav.taglineLine2')}</em>
      </Link>
      <nav className="desktop-nav" aria-label={t('nav.main')}>
        {links.map((item) => <Link key={item.href} className={pathname === item.href ? 'active' : ''} aria-current={pathname === item.href ? 'page' : undefined} href={item.href}>{t(item.key)}</Link>)}
      </nav>
      <div className="account">
        {user && <Link className="icon-button" href="/projects" aria-label={t('nav.search')}><i className="icon ph ph-magnifying-glass" aria-hidden="true" /></Link>}
        {user && <Link className="icon-button" href={'/generations' as Route} aria-label={t('nav.history')}><i className="icon ph ph-clock-counter-clockwise" aria-hidden="true" /></Link>}
        {user && billingAdmin && <BillingInboxLink />}
        {user && hasCabinet && <Link className="icon-button" href={'/cabinet' as Route} aria-label={t('nav.cabinet')}><i className="icon ph ph-briefcase" aria-hidden="true" /></Link>}
        {user && <Link className="icon-button notifications-link" href={'/notifications' as Route} aria-label={unreadNotifications > 0 ? t('nav.notificationsUnread', { count: unreadNotifications }) : t('nav.notifications')}><i className="icon ph ph-bell" aria-hidden="true" />{unreadNotifications > 0 && <span className="billing-inbox-badge" aria-hidden="true">{unreadNotifications > 99 ? '99+' : unreadNotifications}</span>}</Link>}
        <span className="hairline" />
        {user ? <><Link href="/profile" className="avatar black" aria-label={t('nav.profile')}>{(user.name || user.email)?.charAt(0).toUpperCase() || t('nav.profileLabel').charAt(0)}</Link><Link className="person" href="/profile"><b>{user.name || user.email?.split('@')[0] || t('nav.profileLabel')}</b><small>{user.email || t('nav.authorized')}</small></Link><form action={logout}><button className="auth-logout" type="submit">{t('nav.logout')}</button></form></> : <Link className="auth-login" href="/login">{t('nav.login')}</Link>}
        <button ref={menuButton} className="mobile-menu" type="button" onClick={() => setMobileMenuOpen((value) => !value)} aria-label={t(isMobileMenuOpen ? 'nav.closeMenu' : 'nav.openMenu')} aria-expanded={isMobileMenuOpen} aria-controls="mobile-nav"><i className={`icon ph ph-${isMobileMenuOpen ? 'x' : 'list'}`} aria-hidden="true" /></button>
      </div>
      <nav id="mobile-nav" className={`mobile-nav ${isMobileMenuOpen ? 'open' : ''}`} aria-label={t('nav.mobile')}>
        {links.map((item) => <Link key={item.href} href={item.href} onClick={() => setMobileMenuOpen(false)}>{t(item.key)}</Link>)}
        {user ? <>{hasCabinet && <Link href={'/cabinet' as Route} onClick={() => setMobileMenuOpen(false)}>{t('nav.cabinet')}</Link>}<Link href={'/generations' as Route} onClick={() => setMobileMenuOpen(false)}>{t('nav.history')}</Link><Link href="/profile" onClick={() => setMobileMenuOpen(false)}>{t('nav.profileLabel')}</Link><form action={logout}><button className="mobile-logout" type="submit">{t('nav.logout')}</button></form></> : <><Link href="/login" onClick={() => setMobileMenuOpen(false)}>{t('nav.login')}</Link><Link className="mobile-register" href="/register" onClick={() => setMobileMenuOpen(false)}>{t('auth.register.submit')}</Link></>}
      </nav>
    </header>
  );
}
