import { defineConfig } from 'vite'

export default defineConfig({
  build: { outDir: '/tmp/salimon-inventory-preview', rollupOptions: { input: ['tests/inventory-preview.html', 'tests/inventory-expedition.html'] } },
})
