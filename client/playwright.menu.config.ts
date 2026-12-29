import { defineConfig } from '@playwright/test'
import { api } from './tests/menu/core.ts'

/** The built menu without Core: the tests answer its requests themselves. */
export default defineConfig({
  testDir: './tests',
  testMatch: 'menu.spec.ts',
  outputDir: process.env.SALIMON_EVIDENCE_DIR ?? 'test-results/menu',
  use: { baseURL: 'http://127.0.0.1:4493', viewport: { width: 1280, height: 720 }, reducedMotion: 'reduce', launchOptions: { executablePath: process.env.CHROMIUM_PATH } },
  webServer: {
    command: 'npx vite build --config tests/menu/vite.config.ts && npx vite preview --outDir /tmp/salimon-menu --host 127.0.0.1 --port 4493 --strictPort',
    env: { VITE_ONLINE_API_ORIGIN: api, VITE_B1_PREVIEW_API_ORIGIN: api, VITE_B1_TURNSTILE_SITE_KEY: 'fixture-site', VITE_B1_TERMS_VERSION: 'private-1',
      VITE_B1_PRIVACY_VERSION: 'private-1', VITE_B1_TERMS_URL: api + '/terms', VITE_B1_PRIVACY_URL: api + '/privacy' },
    url: 'http://127.0.0.1:4493/',
  },
})
