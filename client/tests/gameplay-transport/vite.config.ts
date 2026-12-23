import { defineConfig } from 'vite'

export default defineConfig({
  build: { outDir: '/tmp/salimon-gameplay-transport', emptyOutDir: true, rollupOptions: { input: 'tests/gameplay-transport.html' } },
})
