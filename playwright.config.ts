import { defineConfig, devices } from '@playwright/test';

export default defineConfig({
  testDir: './tests/e2e',
  fullyParallel: true,
  use: { baseURL: 'http://127.0.0.1:3001', trace: 'retain-on-failure' },
  projects: [
    { name: 'chromium', use: { ...devices['Desktop Chrome'] } },
    { name: 'mobile-chromium', use: { ...devices['Pixel 7'], viewport: { width: 390, height: 844 } } },
  ],
  webServer: {
    command: 'node node_modules/next/dist/bin/next start -H 127.0.0.1 -p 3001',
    url: 'http://127.0.0.1:3001/login',
    reuseExistingServer: false,
    timeout: 30_000,
    // The authenticated Supabase acceptance prints server timing; keep it in the CI log.
    stdout: process.env.E2E_NATIVE_SUPABASE_REQUIRED === '1' ? 'pipe' : 'ignore',
  },
});
