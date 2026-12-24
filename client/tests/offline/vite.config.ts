import { defineConfig, mergeConfig } from 'vite'
import shipping from '../../vite.config.ts'

/** The shipping pages with the local game as their entry. `dist/` never contains it. */
export default mergeConfig(shipping, defineConfig({
  build: { outDir: '.offline-fixture', emptyOutDir: true },
  plugins: [{
    name: 'offline-entry',
    transformIndexHtml: { order: 'pre', handler: html => html.replace('/src/main.tsx', '/tests/offline/main.tsx') },
  }],
}))
