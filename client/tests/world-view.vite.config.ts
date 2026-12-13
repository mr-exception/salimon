import { defineConfig } from 'vite'
import { visibleFixture } from './world-view/fixture.ts'

export default defineConfig({
  publicDir: false,
  plugins: [{
    name: 'visible-world-fixture',
    apply: 'build',
    resolveId: id => id === 'virtual:visible-world' ? '\0' + id : undefined,
    load: id => id === '\0virtual:visible-world'
      ? 'export default ' + JSON.stringify([visibleFixture(300), visibleFixture(420), visibleFixture(540)]) : undefined,
  }],
  build: { outDir: '.world-view-fixture', rollupOptions: { input: 'tests/world-view.html' } },
})
