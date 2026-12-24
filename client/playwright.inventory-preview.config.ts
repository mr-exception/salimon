import { defineConfig } from '@playwright/test'

export default defineConfig({
  testDir: './tests',
  testMatch: ['inventory-preview.spec.ts', 'inventory-expedition.spec.ts', 'counted-maintenance.spec.ts'],
  outputDir: process.env.SALIMON_EVIDENCE_DIR ?? 'test-results/inventory-preview',
  workers: 1,
  use: { baseURL: 'http://127.0.0.1:4481', viewport: { width: 1280, height: 800 }, launchOptions: { executablePath: process.env.CHROMIUM_PATH } },
  webServer: [{
    command: 'npx vite build --config tests/inventory-preview.vite.config.ts && npx vite preview --config tests/inventory-preview.vite.config.ts --host 127.0.0.1 --port 4481 --strictPort',
    url: 'http://127.0.0.1:4481/tests/inventory-preview.html',
  }, {
    command: 'npm run build:offline && npm run preview:offline -- --host 127.0.0.1 --port 4482 --strictPort',
    url: 'http://127.0.0.1:4482/',
    timeout: 180_000,
  }],
})
