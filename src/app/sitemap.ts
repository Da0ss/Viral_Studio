import type { MetadataRoute } from 'next';
import { getSiteUrl } from '@/lib/site';
import { isCompanyDetailsComplete } from '@/lib/legal';

// Only indexable public pages belong here. Auth and app pages send noindex.
export default function sitemap(): MetadataRoute.Sitemap {
  return [
    { url: `${getSiteUrl()}/`, changeFrequency: 'weekly', priority: 1 },
    { url: `${getSiteUrl()}/pricing`, changeFrequency: 'monthly', priority: 0.8 },
    // The legal pages send noindex until the company details are filled, so they join the sitemap only then.
    ...(isCompanyDetailsComplete() ? ['/oferta', '/privacy', '/contacts'].map(path => ({ url: `${getSiteUrl()}${path}`, changeFrequency: 'yearly' as const, priority: 0.3 })) : []),
  ];
}
