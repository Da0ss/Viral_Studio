import type { MetadataRoute } from 'next';
import { getSiteUrl, privatePaths } from '@/lib/site';

export default function robots(): MetadataRoute.Robots {
  const siteUrl = getSiteUrl();
  return {
    rules: { userAgent: '*', allow: '/', disallow: [...privatePaths] },
    sitemap: `${siteUrl}/sitemap.xml`,
    host: siteUrl,
  };
}
