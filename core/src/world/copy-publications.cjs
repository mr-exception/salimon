const { chmodSync, copyFileSync, mkdirSync } = require('node:fs')
const { join } = require('node:path')

const target = join(__dirname, '../../dist/world/publications')
mkdirSync(target, { recursive: true })
for (const name of ['starting-world-v1.json', 'starting-motion-v1.json',
  'starter-zone-s000007-v3.json', 'starter-zone-s000007-motion-v3.json']) {
  const destination = join(target, name)
  copyFileSync(join(__dirname, 'publications', name), destination)
  chmodSync(destination, 0o644)
}
