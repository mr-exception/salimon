import { defineConfig } from '@playwright/test'

const executablePath = process.env.CHROMIUM_PATH

/** The built site. Core is not there: a test answers for it, or shows what happens without it. */
export default defineConfig({
  testDir: './tests/browser',
  outputDir: 'test-results',
  forbidOnly: !!process.env.CI,
  use: { baseURL: 'http://127.0.0.1:4174', locale: 'en-US', timezoneId: 'UTC', reducedMotion: 'reduce', launchOptions: { executablePath } },
  projects: [
    { name: 'desktop', use: { viewport: { width: 1280, height: 800 } } },
    { name: 'narrow', use: { viewport: { width: 390, height: 800 } } },
  ],
  webServer: [{
    command: 'npm run build && npm run preview',
    env: { VITE_CORE_ORIGIN: 'https://core.example.test', BACKOFFICE_TEST_SECRET: 'must-not-be-built-in' },
    url: 'http://127.0.0.1:4174/',
    timeout: 120_000,
  }, {
    command: 'npx vite build --config tests/fixture/vite.config.ts && npx vite preview --config tests/fixture/vite.config.ts',
    url: 'http://127.0.0.1:4175/',
    timeout: 120_000,
  }],
})
