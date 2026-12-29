import shipped, { pages } from '../../vite.config.ts'

/** The shipped client, and one more page that shows every part of the menu. */
export default { ...shipped, build: { outDir: '/tmp/salimon-menu', emptyOutDir: true, rollupOptions: { input: { ...pages, menu: 'tests/menu.html' } } } }
