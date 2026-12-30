import { defineConfig } from '@playwright/test'

/** Run by check.sh, which starts the images. The certificate is made up for each run. */
export default defineConfig({
  testDir: '.',
  outputDir: '../../test-results/packaged',
  forbidOnly: !!process.env.CI,
  use: { ignoreHTTPSErrors: true, locale: 'en-US', timezoneId: 'UTC', viewport: { width: 1280, height: 800 }, launchOptions: { executablePath: process.env.CHROMIUM_PATH } },
})
