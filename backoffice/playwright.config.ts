import { defineConfig } from '@playwright/test'

const executablePath = process.env.CHROMIUM_PATH

/** The built site with a real local Core behind it. `shell` and `lists` answer for Core themselves. */
export default defineConfig({
  testDir: './tests/browser',
  outputDir: 'test-results',
  forbidOnly: !!process.env.CI,
  use: { baseURL: 'http://127.0.0.1:4174', locale: 'en-US', timezoneId: 'UTC', reducedMotion: 'reduce', launchOptions: { executablePath } },
  projects: [
    { name: 'desktop', testIgnore: /commands/, use: { viewport: { width: 1280, height: 800 } } },
    { name: 'narrow', testIgnore: /commands/, use: { viewport: { width: 390, height: 800 } } },
    // Changes records that the others count, so it comes after them. It sets its own windows.
    { name: 'commands', testMatch: /commands/, dependencies: ['desktop', 'narrow'] },
  ],
  webServer: [{
    command: 'npm run build && npm run preview',
    env: { VITE_CORE_ORIGIN: 'http://127.0.0.1:4176', BACKOFFICE_TEST_SECRET: 'must-not-be-built-in' },
    url: 'http://127.0.0.1:4174/',
    timeout: 120_000,
  }, {
    command: 'npx vite build --config tests/fixture/vite.config.ts && npx vite preview --config tests/fixture/vite.config.ts',
    url: 'http://127.0.0.1:4175/',
    timeout: 120_000,
  }, {
    command: 'node tests/core/server.cjs',
    url: 'http://127.0.0.1:4177/',
    gracefulShutdown: { signal: 'SIGTERM', timeout: 5000 },
  }],
})
