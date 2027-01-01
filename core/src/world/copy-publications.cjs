const { chmodSync, copyFileSync, mkdirSync } = require('node:fs')
const { join } = require('node:path')

const target = join(__dirname, '../../dist/world/publications')
mkdirSync(target, { recursive: true })
for (const name of ['starting-world-v1.json', 'starting-motion-v1.json',
  'starter-zone-s000007-v4.json', 'starter-zone-s000007-motion-v4.json',
  'starter-zone-s000007-environment-v1.json', 'starter-zone-s000007-station-v1.json',
  ...['starter-s000006-p01', 'starter-s000006-p00', 'starter-s000007-p01'].flatMap(zone => ['world', 'motion', 'environment'].map(kind => `${zone}-${kind}-v1.json`))]) {
  const destination = join(target, name)
  copyFileSync(join(__dirname, 'publications', name), destination)
  chmodSync(destination, 0o644)
}
