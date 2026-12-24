import { defineConfig } from 'vite'
import { pages } from '../../vite.config.ts'

/** The shipping pages with the local game as their entry. `dist/` never contains it. */
export default defineConfig({
  build: { outDir: '.offline-fixture', emptyOutDir: true, rollupOptions: { input: pages } },
  plugins: [{
    name: 'offline-entry',
    transformIndexHtml: { order: 'pre', handler: html => html.replace('/src/main.tsx', '/tests/offline/main.tsx') },
  }],
})
