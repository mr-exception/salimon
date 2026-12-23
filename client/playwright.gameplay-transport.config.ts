import { defineConfig } from '@playwright/test'

// Requires Core dependencies and its local MongoDB replica set. See the Core README.
export default defineConfig({
  testDir: './tests',
  testMatch: 'gameplay-transport.spec.ts',
  timeout: 90_000,
  expect: { timeout: 20_000 },
  outputDir: process.env.SALIMON_EVIDENCE_DIR ?? 'test-results/gameplay-transport',
  workers: 1,
  use: { baseURL: 'https://127.0.0.1:4491', ignoreHTTPSErrors: true, viewport: { width: 860, height: 520 }, launchOptions: { executablePath: process.env.CHROMIUM_PATH } },
  webServer: {
    command: 'npm --prefix ../core run build && npx vite build --config tests/gameplay-transport/vite.config.ts && exec node ../core/test/online/browser-ingress.cjs /tmp/salimon-gameplay-transport 4491',
    url: 'https://127.0.0.1:4491/ready',
    ignoreHTTPSErrors: true,
    gracefulShutdown: { signal: 'SIGTERM', timeout: 10_000 },
  },
})
