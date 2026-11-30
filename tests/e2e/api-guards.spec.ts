import { expect, test } from '@playwright/test';

const zero = '00000000-0000-0000-0000-000000000000';

const guestRoutes: Array<[string, string]> = [
  ['GET', '/api/generations'],
  ['GET', `/api/media/${zero}/versions`],
  ['POST', `/api/generations/${zero}/advance`],
  ['POST', '/api/generate-video'],
];

for (const [method, path] of guestRoutes) {
  test(`guest ${method} ${path} returns JSON 401 without redirect`, async ({ request }) => {
    const response = await request.fetch(path, { method, maxRedirects: 0, data: method === 'POST' ? {} : undefined });
    expect(response.status()).toBe(401);
    expect(response.headers()['location']).toBeUndefined();
    expect(response.headers()['content-type']).toContain('application/json');
    expect(response.headers()['cache-control']).toContain('no-store');
    await response.json();
  });
}

const workerRoutes: Array<[string, string]> = [
  ['GET', '/api/internal/workers'],
  ['GET', '/api/internal/worker-metrics'],
  ['POST', '/api/internal/media-cleanup'],
  ['POST', '/api/internal/media-upload-reconcile'],
];

for (const [method, path] of workerRoutes) {
  for (const auth of [undefined, 'Bearer wrong']) {
    test(`worker ${method} ${path} rejects ${auth ? 'wrong token' : 'missing token'}`, async ({ request }) => {
      const response = await request.fetch(path, { method, maxRedirects: 0, headers: auth ? { authorization: auth } : {} });
      expect([401, 503]).toContain(response.status());
      expect(response.headers()['location']).toBeUndefined();
      expect(response.headers()['content-type']).toContain('application/json');
      expect(response.headers()['cache-control']).toContain('no-store');
      await response.json();
    });
  }
}

for (const next of ['/.//evil.example', '//evil.example', 'https://evil.example']) {
  test(`login page keeps guest on app origin for next=${next}`, async ({ page, baseURL }) => {
    const external: string[] = [];
    page.on('request', (req) => { if (new URL(req.url()).hostname.endsWith('evil.example')) external.push(req.url()); });
    await page.goto(`/login?next=${encodeURIComponent(next)}`);
    await expect(page.locator('input[name="next"]')).toHaveCount(1);
    expect(new URL(page.url()).origin).toBe(new URL(baseURL!).origin);
    expect(external).toEqual([]);
  });
}
