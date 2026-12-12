import { defineConfig } from '@playwright/test'
import { resolve } from 'node:path'

const outDir = resolve(process.env.SALIMON_WORLD_VIEW_BUILD ?? '/tmp/salimon-world-view-build')
const quotedOutDir = "'" + outDir.replaceAll("'", "'\"'\"'") + "'"
export default defineConfig({
  testDir: './tests', testMatch: 'world-view.spec.ts', workers: 1, timeout: 45_000,
  outputDir: process.env.SALIMON_EVIDENCE_DIR ?? 'test-results/world-view',
  use: {
    baseURL: 'http://127.0.0.1:4375', viewport: { width: 1280, height: 800 },
    launchOptions: { executablePath: process.env.CHROMIUM_PATH, args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] },
  },
  webServer: {
    command: `npx vite build --config tests/world-view.vite.config.ts --outDir ${quotedOutDir} && npx vite preview --outDir ${quotedOutDir} --host 127.0.0.1 --port 4375 --strictPort`,
    url: 'http://127.0.0.1:4375/tests/world-view.html', reuseExistingServer: false,
  },
})
