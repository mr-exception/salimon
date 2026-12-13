import { defineConfig } from '@playwright/test'

export default defineConfig({
  testDir: './tests', testMatch: 'landing-preview.spec.ts', workers: 1, timeout: 60_000,
  outputDir: process.env.SALIMON_EVIDENCE_DIR ?? 'test-results/landing-preview',
  use: {
    baseURL: 'http://127.0.0.1:4475', viewport: { width: 1280, height: 800 },
    launchOptions: { executablePath: process.env.CHROMIUM_PATH, args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] },
  },
  webServer: {
    command: 'npx vite build --config tests/landing-preview.vite.config.ts && npx vite preview --config tests/landing-preview.vite.config.ts --host 127.0.0.1 --port 4475 --strictPort',
    url: 'http://127.0.0.1:4475/tests/landing-preview.html', reuseExistingServer: false,
  },
})
