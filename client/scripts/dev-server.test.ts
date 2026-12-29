import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { resolveConfig } from 'vite'

const root = fileURLToPath(new URL('../', import.meta.url))
const loopback = [undefined, 'localhost', '127.0.0.1']

test('Vite serves this computer only, whichever script or configuration starts it', async () => {
  const files = readdirSync(root, { recursive: true, encoding: 'utf8' }).filter(name => !/^(node_modules|dist)\b|node_modules/.test(name))
  const configs = files.filter(name => /vite\.config\.ts$/.test(name))
  assert.ok(configs.length > 5)
  for (const configFile of configs) {
    for (const [command, preview] of [['serve', false], ['serve', true]] as const) {
      const { server, preview: previewed } = await resolveConfig({ root, configFile: root + configFile, logLevel: 'silent' }, command, 'development', 'development', preview)
      assert.ok(loopback.includes(server.host as string | undefined), configFile)
      assert.ok(loopback.includes(previewed.host as string | undefined), configFile)
      assert.notEqual(server.allowedHosts, true, configFile)
    }
  }
  const starters = ['package.json', ...files.filter(name => /^playwright[^/]*\.config\.ts$/.test(name) || /^scripts\/[^/]*\.(mjs|cjs|ts)$/.test(name))]
    .filter(name => name !== 'scripts/dev-server.test.ts')
  for (const name of starters) {
    for (const [, host] of readFileSync(root + name, 'utf8').matchAll(/--host\b[ =]*([^\s'"`]*)/g)) assert.equal(host, '127.0.0.1', name)
  }
})
