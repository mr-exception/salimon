import { cp, symlink } from 'node:fs/promises'
import { basename, join, resolve } from 'node:path'

const generated = new Set(['.git', 'node_modules', 'test-results', 'playwright-report', '.hazard-fixture', '.offline-fixture', '.renderer-fixture'])
const copy = { recursive: true, filter: path => !generated.has(basename(path)) }

// Keep sibling source and authoring paths intact for Vite, TypeScript and the
// asset packager. Reuse the installed client dependencies in each copy.
export async function copyBrowserFixture(root, workspace) {
 const client = join(workspace, 'client')
 await cp(root, client, copy)
 await cp(resolve(root, '../core'), join(workspace, 'core'), copy)
 await cp(resolve(root, '../art'), join(workspace, 'art'), copy)
 await symlink(join(root, 'node_modules'), join(client, 'node_modules'), 'dir')
 return client
}
