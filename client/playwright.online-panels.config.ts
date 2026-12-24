import { defineConfig } from '@playwright/test'

export default defineConfig({
  testDir: './tests',
  testMatch: 'online-panels.spec.ts',
  outputDir: process.env.SALIMON_EVIDENCE_DIR ?? 'test-results/online-panels',
  workers: 1,
  use: { baseURL: 'http://127.0.0.1:4492', viewport: { width: 1280, height: 800 }, launchOptions: { executablePath: process.env.CHROMIUM_PATH } },
  webServer: {
    command: 'npx vite build --config tests/online-panels/vite.config.ts && npx vite preview --config tests/online-panels/vite.config.ts --host 127.0.0.1 --port 4492 --strictPort',
    url: 'http://127.0.0.1:4492/tests/online-panels.html',
  },
})
