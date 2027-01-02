const { test } = require('node:test')
const { qualify } = require('../../scripts/qualify-universe.cjs')

// The rules of `npm run qualify:universe` with fewer planets and players. The measured times of this one say nothing.
test('from an import through prepared planets and new runs to an opened planet, through an outage and a kill of Core', { timeout: 300_000 }, t => qualify(t, { prepared: 1, concurrent: 1, burst: 10, aloneMs: 2000 }))
