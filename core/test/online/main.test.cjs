const assert = require('node:assert/strict')
const { spawn } = require('node:child_process')
const { randomBytes } = require('node:crypto')
const { once } = require('node:events')
const { mkdtemp, rm, writeFile } = require('node:fs/promises')
const { createServer } = require('node:net')
const { tmpdir } = require('node:os')
const { join } = require('node:path')
const { test } = require('node:test')
const { gameplayPath } = require('../../dist/gameplay-network/protocol')
const { loadGameplayRuntimeConfig } = require('../../dist/online/runtime-config')
const { connect, database, limits, transport, until } = require('./fixture.cjs')

const settings = {
  epoch: { day: Math.floor(Date.now() / 86_400_000), nanos: 0, scale: 'tt' },
  simulation: { ...limits, pulseMs: 10 }, transport,
  chrony: { chronycPath: '/usr/bin/chronyc', monitorPort: 12323, leapSecondsPath: '/leap-seconds.list',
    pollMs: 200, commandTimeoutMs: 3000, maxReferenceAgeMs: 60_000 },
  clock: { maxSampleAgeMs: 10_000, maxUncertaintyMs: 5000, maxClockDisagreementMs: 5000 },
}
const enabled = { AUTH_ENABLED: 'true', GAMEPLAY_ENABLED: 'true',
  GAMEPLAY_TRANSFER_KEY: randomBytes(32).toString('base64'), GAMEPLAY_SETTINGS: JSON.stringify(settings) }

test('live gameplay stays off by default and rejects incomplete activation', () => {
  assert.equal(loadGameplayRuntimeConfig({}), null)
  assert.equal(loadGameplayRuntimeConfig({ ...enabled, GAMEPLAY_ENABLED: 'false' }), null)
  assert.deepEqual(loadGameplayRuntimeConfig(enabled).settings, settings)
  const { epoch, ...withoutEpoch } = settings
  for (const [variable, value] of [
    ['GAMEPLAY_ENABLED', 'yes'], ['AUTH_ENABLED', 'false'], ['GAMEPLAY_TRANSFER_KEY', 'short'],
    ['GAMEPLAY_SETTINGS', undefined], ['GAMEPLAY_SETTINGS', '{'], ['GAMEPLAY_SETTINGS', JSON.stringify(withoutEpoch)],
    ['GAMEPLAY_SETTINGS', JSON.stringify({ ...settings, transport: { ...transport, connections: '8' } })],
  ]) assert.throws(() => loadGameplayRuntimeConfig({ ...enabled, [variable]: value }), { variable })
})

test('the compiled entry point serves the live world and restarts it', { timeout: 60_000 }, async t => {
  const env = await database(t)
  const directory = await mkdtemp(join(tmpdir(), 'salimon-chrony-'))
  env.cleanups.push(() => rm(directory, { recursive: true, force: true }))
  const chronycPath = join(directory, 'tracking.cjs')
  const leapSecondsPath = join(directory, 'leap-seconds.list')
  await writeFile(chronycPath, `#!${process.execPath}
console.log(['C0000201', '192.0.2.1', 2, (Date.now() / 1000).toFixed(3), '0.001', 0, 0, 0, 0, 0, '0.0005', '0.00025', 1, 'Normal'].join(','))
`, { mode: 0o700 })
  await writeFile(leapSecondsPath, '#@ ' + (Math.floor(Date.now() / 1000) + 86_400 + 2_208_988_800) + '\n3692217600 37\n')
  const probe = createServer().listen(0, '127.0.0.1')
  await once(probe, 'listening')
  const { port } = probe.address()
  probe.close()
  await once(probe, 'close')

  async function start() {
    const child = spawn(process.execPath, [join(__dirname, '../../dist/main.js')], { stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...env.env, ...enabled, NODE_ENV: 'test', HOST: '127.0.0.1', PORT: String(port), AWS_REGION: 'eu-central-1',
        API_PUBLIC_URL: env.config.apiPublicUrl, CLIENT_PUBLIC_URL: env.config.clientPublicUrl,
        CORS_ALLOWED_ORIGINS: env.config.clientPublicUrl, MONGODB_URI: env.mongodbUri, MONGODB_DATABASE: env.mongodbDatabase,
        GAMEPLAY_SETTINGS: JSON.stringify({ ...settings, chrony: { ...settings.chrony, chronycPath, leapSecondsPath } }) } })
    let output = ''
    for (const stream of [child.stdout, child.stderr]) stream.on('data', data => { output += data })
    const exited = once(child, 'exit')
    env.cleanups.push(async () => { child.kill('SIGKILL'); await exited })
    await until(async () => {
      assert.equal(child.exitCode, null, output)
      return fetch(`http://127.0.0.1:${port}/api/v1/health/ready`).then(response => response.ok, () => false)
    }, 'Core did not become ready')
    return { child, exited }
  }

  const account = await env.account('Operator')
  const url = `ws://127.0.0.1:${port}${gameplayPath}`
  const first = await start()
  const client = await until(async () => connect(url, await account.login()).catch(() => null))
  const { result } = await client.ask({ kind: 'provision' })
  assert.equal((await client.ask({ kind: 'enter' })).result.runId, result.runId)
  for (const name of ['Second', 'Third']) {
    const other = await connect(url, await (await env.account(name)).login())
    const provisioned = (await other.ask({ kind: 'provision' })).result
    assert.equal((await other.ask({ kind: 'enter' })).result.runId, provisioned.runId)
  }
  first.child.kill('SIGTERM')
  await first.exited
  assert.equal(await client.closed, 1001)

  await start()
  const returned = await until(async () => connect(url, await account.login()).catch(() => null))
  const resumed = await returned.ask({ kind: 'enter' })
  assert.equal(resumed.result.kind, 'reconnected')
  assert.equal(resumed.result.runId, result.runId)
  returned.ws.close()
})
