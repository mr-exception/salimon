const assert = require('node:assert/strict')
const { spawn } = require('node:child_process')
const { once } = require('node:events')
const { join } = require('node:path')
const { test } = require('node:test')
const { chronyConfig, restartWatch } = require('../dist/hosting')

const stopped = { status: 'not_ready', database: 'ready', simulation: 'unavailable' }
const noDatabase = { status: 'not_ready', database: 'unavailable' }
const ready = { status: 'ready', database: 'ready' }

test('a stopped world asks for a restart once its database is back', () => {
  const check = restartWatch(3)
  for (const status of [ready, noDatabase, noDatabase, noDatabase, noDatabase, stopped, stopped]) assert.equal(check(status), false)
  assert.equal(check(stopped), true)
})

test('a short failure and a long start ask for no restart, and a silent Core does', () => {
  const check = restartWatch(2)
  for (const status of [null, null, null, null, stopped, ready, stopped, ready, null]) assert.equal(check(status), false)
  assert.equal(check(null), true)
})

test('time servers become a local, read-only clock daemon', () => {
  const config = chronyConfig('one.example.test, two.example.test', 12323)
  assert.match(config, /^pool one\.example\.test iburst.*\npool two\.example\.test iburst/)
  assert.match(config, /\ncmdport 12323\nbindcmdaddress 127\.0\.0\.1\n/)
  for (const servers of ['', 'one.example.test\ncmdallow all;', 'a b"']) assert.throws(() => chronyConfig(servers, 12323), /GAMEPLAY_TIME_SERVERS/)
})

test('hosting passes on the exit of a Core that refuses its configuration', async () => {
  const child = spawn(process.execPath, [join(__dirname, '../dist/hosting.js')], { env: { NODE_ENV: 'production' } })
  let output = ''
  child.stderr.on('data', data => { output += data })
  assert.deepEqual(await once(child, 'exit'), [1, null])
  assert.match(output, /core\.invalid_configuration/)
})
