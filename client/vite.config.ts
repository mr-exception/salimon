import { fileURLToPath } from 'node:url'
import { defineConfig, type Plugin } from 'vite'
import { policyPages } from './scripts/policy-pages.ts'

export const pages = {
  index: fileURLToPath(new URL('./index.html', import.meta.url)),
  about: fileURLToPath(new URL('./about.html', import.meta.url)),
  terms: fileURLToPath(new URL('./terms.html', import.meta.url)),
  privacy: fileURLToPath(new URL('./privacy.html', import.meta.url)),
}

/** The shipped game must never save, resume or simulate a journey by itself. */
const noLocalGame: Plugin = {
  name: 'no-local-game',
  generateBundle(_, bundle) {
    const local = Object.values(bundle).flatMap(file => file.type === 'chunk' ? file.moduleIds : [])
      .filter(id => /\/(ExpeditionShell|TopDownView|App|resourceSession|navigationRuntime)\.tsx?$/.test(id))
    if (local.length) this.error('The shipped client contains the local game: ' + local.join(', '))
  },
}

export default defineConfig({ plugins: [noLocalGame, policyPages()], build: { rollupOptions: { input: pages } } })
