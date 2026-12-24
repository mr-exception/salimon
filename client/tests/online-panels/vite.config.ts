import { defineConfig } from 'vite'

export default defineConfig({
  build: { outDir: '/tmp/salimon-online-panels', emptyOutDir: true, rollupOptions: { input: 'tests/online-panels.html' } },
})
