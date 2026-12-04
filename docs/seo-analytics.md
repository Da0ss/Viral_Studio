# SEO and GA4 events

## SEO

- `/` is the public landing page. Guests see it; signed-in users go to `/create`.
- `src/app/robots.ts` serves `/robots.txt`. It allows `/` and blocks private areas.
- `src/app/sitemap.ts` serves `/sitemap.xml`. It lists only indexable pages.
- `src/app/layout.tsx` sets `noindex` for all pages by default. The landing page sets `index, follow`.
- `src/app/opengraph-image.png` and `twitter-image.png` are the 1200×630 share images.
- `NEXT_PUBLIC_SITE_URL` sets the canonical origin. Without it the app uses `NEXT_PUBLIC_APP_URL`, then `https://viral-studio-azure.vercel.app`.

### Google Search Console

1. Add the site as a URL-prefix property.
2. Choose the "HTML tag" method and copy the `content` value.
3. Set `GOOGLE_SITE_VERIFICATION` in Vercel Production and redeploy.
4. Click "Verify", then submit `https://<site>/sitemap.xml` in "Sitemaps".

## GA4 events

GA4 loads only on Vercel Production or with `NEXT_PUBLIC_GA_MEASUREMENT_ID`.
`trackEvent()` in `src/lib/analytics-events.ts` sends the events. It accepts only the names below.

| Event | When | Where |
| --- | --- | --- |
| `sign_up` | Registration succeeds | `auth-form.tsx` (email confirmation) or server cookie (instant session) |
| `login` | Password sign-in succeeds | `actions/auth.ts` leaves a cookie; `analytics-event-flush.tsx` sends it |
| `generation_start` | A video job is queued | `create-video-page.tsx`, `generation-form.tsx` |
| `generation_complete` | A job finishes while its page is open | `generation-status.tsx` |
| `generation_fail` | A job fails while its page is open | `generation-status.tsx` |
| `video_download` | The user clicks the download link | `media-download.tsx`, `media-version-download.tsx` |

Params never contain an email, a name or a prompt.
In GA4, mark `sign_up` and `generation_complete` as key events (Admin → Events).
GA4 has no cookie-consent banner yet.
