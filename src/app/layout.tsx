import type { Metadata } from 'next';
import { Analytics } from '@vercel/analytics/next';
import { SpeedInsights } from '@vercel/speed-insights/next';
import '../styles/globals.css';
import '../styles/buttons.css';
import { Header } from '@/components/header';
import { SiteFooter } from '@/components/site-footer';
import { getCurrentProfile } from '@/lib/profile';
import { getCurrentUser } from '@/lib/supabase/server';
import { LocaleProvider } from '@/components/locale-provider';
import { GoogleAnalytics } from '@/components/google-analytics';
import { AnalyticsEventFlush } from '@/components/analytics-event-flush';
import { isBillingAdmin } from '@/lib/billing';
import { getClientStatus } from '@/lib/agency-status';
import { baseOpenGraph, baseTwitter, getSiteUrl, SITE_NAME } from '@/lib/site';

const description = 'Создавайте рекламные ролики и видео для соцсетей с помощью нейросетей.';

export const metadata: Metadata = {
  metadataBase: new URL(getSiteUrl()),
  applicationName: SITE_NAME,
  title: { default: SITE_NAME, template: `%s · ${SITE_NAME}` },
  description,
  // Private app and auth pages stay out of search results. Public pages opt in with index: true.
  robots: { index: false, follow: false },
  openGraph: { ...baseOpenGraph, title: SITE_NAME, description },
  twitter: { ...baseTwitter, title: SITE_NAME, description },
  // Google Search Console: set GOOGLE_SITE_VERIFICATION to the HTML-tag token, or verify by DNS.
  verification: process.env.GOOGLE_SITE_VERIFICATION ? { google: process.env.GOOGLE_SITE_VERIFICATION } : undefined,
};

export const dynamic = 'force-dynamic';

export default async function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  const user = await getCurrentUser();
  // The cabinet link shows only when one of the user's studios has a deal the team confirmed.
  const [profile, clientStatus] = user ? await Promise.all([getCurrentProfile(user), getClientStatus()]) : [null, null] as const;
  return (
    <html lang={profile?.language ?? 'ru'}>
      <body>
        <LocaleProvider locale={profile?.language ?? 'ru'}>
          {/* Allowlist check only (no network): the badge endpoint itself requires a TOTP-verified admin session. */}
          <Header user={user ? { email: user.email, name: profile?.name } : null} billingAdmin={isBillingAdmin(user)} hasCabinet={clientStatus?.hasCabinet ?? false} />
          {children}
          <SiteFooter />
        </LocaleProvider>
        <GoogleAnalytics />
        <AnalyticsEventFlush />
        {/* Vercel serves these scripts only on its own deployments; elsewhere the request returns HTML. */}
        {process.env.VERCEL === '1' && (
          <>
            <Analytics />
            <SpeedInsights />
          </>
        )}
      </body>
    </html>
  );
}
