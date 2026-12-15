import { defineConfig } from 'vite'

export default defineConfig({
  publicDir: false,
  build: { outDir: '/tmp/salimon-inventory-preview', rollupOptions: { input: 'tests/inventory-preview.html' } },
})
