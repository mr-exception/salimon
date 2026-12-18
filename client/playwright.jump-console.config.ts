import { defineConfig } from '@playwright/test'

export default defineConfig({
  testDir: './tests', testMatch: 'jump-console.spec.ts', outputDir: 'test-results/jump-console', workers: 1,
  use: { baseURL: 'http://127.0.0.1:4485', viewport: { width: 1280, height: 800 },
    launchOptions: { executablePath: process.env.CHROMIUM_PATH } },
  webServer: { command: 'npx vite --host 127.0.0.1 --port 4485 --strictPort', url: 'http://127.0.0.1:4485/tests/jump-console.html' },
})
