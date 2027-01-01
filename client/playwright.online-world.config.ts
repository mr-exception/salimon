import { defineConfig } from '@playwright/test'

// Requires Core dependencies and its local MongoDB replica set. See the Core README.
const origin = 'https://127.0.0.1:4492'
export default defineConfig({
  testDir: './tests',
  testMatch: ['online-cutover.spec.ts', 'online-world.spec.ts', 'online-journey.spec.ts', 'online-planets.spec.ts', 'online-pod-claim.spec.ts', 'online-trade.spec.ts', 'online-security.spec.ts'],
  timeout: 180_000,
  expect: { timeout: 20_000 },
  outputDir: process.env.SALIMON_EVIDENCE_DIR ?? 'test-results/online-world',
  workers: 1,
  use: { baseURL: origin, ignoreHTTPSErrors: true, launchOptions: { executablePath: process.env.CHROMIUM_PATH } },
  webServer: {
    // The shipped client build, with the server that it plays on.
    command: 'npm --prefix ../core run build && npx vite build --outDir /tmp/salimon-online-world --emptyOutDir && exec node ../core/test/online/browser-ingress.cjs /tmp/salimon-online-world 4492',
    env: { VITE_ONLINE_API_ORIGIN: origin },
    url: origin + '/ready',
    timeout: 120_000,
    ignoreHTTPSErrors: true,
    gracefulShutdown: { signal: 'SIGTERM', timeout: 10_000 },
  },
})
