import { afterEach, describe, expect, it, vi } from 'vitest';
import robots from '@/app/robots';
import sitemap from '@/app/sitemap';
import { DEFAULT_SITE_URL, getSiteUrl } from '@/lib/site';

afterEach(() => { vi.unstubAllEnvs(); });

describe('site URL', () => {
  it('prefers NEXT_PUBLIC_SITE_URL and keeps only the origin', () => {
    expect(getSiteUrl('https://studio.example/path?x=1', 'https://app.example')).toBe('https://studio.example');
  });
  it('falls back to the app URL, then to the production default', () => {
    expect(getSiteUrl('', 'https://app.example/')).toBe('https://app.example');
    expect(getSiteUrl('not a url', '')).toBe(DEFAULT_SITE_URL);
    expect(getSiteUrl('javascript:alert(1)', '')).toBe(DEFAULT_SITE_URL);
  });
});

describe('robots.txt and sitemap.xml', () => {
  it('allows the landing page, blocks private areas and links the sitemap', () => {
    vi.stubEnv('NEXT_PUBLIC_SITE_URL', 'https://studio.example');
    vi.stubEnv('NEXT_PUBLIC_APP_URL', '');
    const result = robots();
    const rules = Array.isArray(result.rules) ? result.rules[0] : result.rules;
    expect(rules.allow).toBe('/');
    expect(rules.disallow).toEqual(expect.arrayContaining(['/api/', '/create', '/projects', '/profile', '/media', '/generations']));
    expect(result.sitemap).toBe('https://studio.example/sitemap.xml');
  });
  it('lists only public pages', () => {
    vi.stubEnv('NEXT_PUBLIC_SITE_URL', 'https://studio.example');
    expect(sitemap().map(entry => entry.url)).toEqual([
      'https://studio.example/',
      'https://studio.example/pricing',
      'https://studio.example/oferta',
      'https://studio.example/privacy',
      'https://studio.example/contacts',
    ]);
  });
});
