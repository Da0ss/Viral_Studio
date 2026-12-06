import type { MetadataRoute } from 'next';
import { getSiteUrl } from '@/lib/site';

// Only indexable public pages belong here. Auth and app pages send noindex.
export default function sitemap(): MetadataRoute.Sitemap {
  return [
    { url: `${getSiteUrl()}/`, changeFrequency: 'weekly', priority: 1 },
    { url: `${getSiteUrl()}/pricing`, changeFrequency: 'monthly', priority: 0.8 },
  ];
}
