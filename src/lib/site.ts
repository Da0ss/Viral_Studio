import { getAppUrl } from '@/lib/supabase/config';

// Public site origin for SEO metadata, robots.txt and sitemap.xml.
// Unlike getAppUrl() it never throws: a missing env var must not break the build of public files.
export const DEFAULT_SITE_URL = 'https://viral-studio-azure.vercel.app';

function origin(value: string | undefined): string | null {
  if (!value?.trim()) return null;
  try {
    const url = new URL(value.trim());
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.origin : null;
  } catch {
    return null;
  }
}

export function getSiteUrl(
  siteUrl = process.env.NEXT_PUBLIC_SITE_URL,
  appUrl = process.env.NEXT_PUBLIC_APP_URL,
): string {
  return origin(siteUrl) ?? origin(appUrl) ?? DEFAULT_SITE_URL;
}

/** Configured app URL for links in emails and checkout redirects; falls back to the public site URL instead of throwing. */
export function appOrigin(): string {
  try { return getAppUrl(); } catch { return getSiteUrl(); }
}

// Private app areas. robots.txt asks crawlers to skip them; the pages also send noindex.
export const privatePaths = [
  '/api/', '/auth/', '/create', '/projects', '/profile', '/media', '/team', '/generations',
  '/notifications', '/onboarding', '/forgot-password', '/reset-password', '/change-password', '/admin', '/unsubscribe', '/mfa',
] as const;

export const SITE_NAME = 'PopLab';

// Next.js replaces nested metadata objects instead of merging them, so pages that set
// openGraph or twitter spread these shared fields first.
export const baseOpenGraph = { type: 'website', siteName: SITE_NAME, locale: 'ru_RU' } as const;
export const baseTwitter = { card: 'summary_large_image' } as const;
