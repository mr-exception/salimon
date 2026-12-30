import { fileURLToPath } from 'node:url'
import react from '@vitejs/plugin-react'
import { loadEnv } from 'vite'
import { defineConfig } from 'vitest/config'
import { parseCoreOrigin } from './src/shared/config/core-origin.ts'

export default defineConfig(({ mode }) => {
  // The tests of the modules bring their own origin. Everything else stops here without a valid one.
  if (mode !== 'test') parseCoreOrigin(loadEnv(mode, process.cwd(), 'VITE_CORE_ORIGIN').VITE_CORE_ORIGIN)
  return {
    plugins: [react()],
    // Vite puts only variables with this prefix into the page, so no other one can get there.
    envPrefix: 'VITE_CORE_ORIGIN',
    resolve: { alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) } },
    server: { host: '127.0.0.1', port: 5174, strictPort: true },
    preview: { host: '127.0.0.1', port: 4174, strictPort: true },
    build: { sourcemap: false },
    test: { environment: 'jsdom', include: ['src/**/*.test.{ts,tsx}'], restoreMocks: true, unstubGlobals: true },
  }
})
