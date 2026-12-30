// @vitest-environment node
import { globSync, readFileSync } from 'node:fs'
import { expect, test } from 'vitest'

/** Feature-Sliced Design: a layer uses only the layers below it, and slices of one layer do not know each other. */
const layers = ['shared', 'entities', 'features', 'widgets', 'pages', 'app']

test('every import follows the layers', () => {
  const wrong: string[] = []
  const files = globSync('src/**/*.{ts,tsx}')
  expect(files.length).toBeGreaterThan(10)
  for (const file of files) {
    const [, layer = '', slice = ''] = file.split('/')
    const text = readFileSync(file, 'utf8')
    for (const [, target = ''] of text.matchAll(/(?:from|import)\s*\(?\s*'([^']+)'/g)) {
      const [, to = '', toSlice = '', ...inside] = target.startsWith('@/') ? target.split('/') : []
      if (!to) continue
      const down = layers.indexOf(to) < layers.indexOf(layer)
      // A slice is used through its index. `shared` has no slices.
      if (!down && !(to === layer && (layer === 'shared' || slice === toSlice)) || to !== 'shared' && inside.length) wrong.push(`${file}: ${target}`)
    }
    if (/from '(\.\.\/){2,}/.test(text)) wrong.push(`${file}: a relative import that leaves its slice`)
  }
  expect(wrong).toEqual([])
})
