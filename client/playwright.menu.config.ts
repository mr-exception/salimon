import { fileURLToPath } from 'node:url'
import { defineConfig } from '@playwright/test'
import { api } from './tests/menu/core.ts'

const executablePath = process.env.CHROMIUM_PATH
/** The built menu without Core: the tests answer its requests themselves. */
export default defineConfig({
  testDir: './tests',
  outputDir: process.env.SALIMON_EVIDENCE_DIR ?? 'test-results/menu',
  use: { baseURL: 'http://127.0.0.1:4493', viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1, locale: 'en-US', timezoneId: 'UTC', colorScheme: 'dark', reducedMotion: 'reduce', launchOptions: { executablePath } },
  projects: [
    { name: 'menu', testMatch: ['menu.spec.ts', 'menu-regression.spec.ts', 'device-guard.spec.ts'], timeout: 90_000 },
    // Only the fonts of the repository, so that another computer draws the same pixels.
    { name: 'references', testMatch: 'menu-visual.spec.ts', workers: 1, use: { launchOptions: { executablePath, args: ['--disable-lcd-text', '--disable-gpu', '--disable-partial-raster'],
      env: { ...process.env, FONTCONFIG_FILE: fileURLToPath(new URL('./tests/assets/fonts.conf', import.meta.url)) } as Record<string, string> } } },
  ],
  webServer: {
    command: 'npx vite build --config tests/menu/vite.config.ts && npx vite preview --outDir /tmp/salimon-menu --host 127.0.0.1 --port 4493 --strictPort',
    env: { VITE_ONLINE_API_ORIGIN: api, VITE_B1_PREVIEW_API_ORIGIN: api, VITE_B1_TURNSTILE_SITE_KEY: 'fixture-site', VITE_B1_TERMS_VERSION: 'private-1',
      VITE_B1_PRIVACY_VERSION: 'private-1', VITE_B1_TERMS_URL: api + '/terms', VITE_B1_PRIVACY_URL: api + '/privacy' },
    url: 'http://127.0.0.1:4493/',
  },
})
