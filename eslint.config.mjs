import { defineConfig, globalIgnores } from 'eslint/config';
import nextVitals from 'eslint-config-next/core-web-vitals';

export default defineConfig([
  ...nextVitals,
  globalIgnores(['.next/**', 'dist/**', 'node_modules/**', '.pnpm-store/**', 'supabase/.temp/**', 'test-results/**', 'playwright-report/**', '.claude/**']),
]);
