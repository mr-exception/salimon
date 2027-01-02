const assert = require('node:assert/strict')
const { randomBytes } = require('node:crypto')
const { test } = require('node:test')
const { checkLaunch, send } = require('../../dist/launch-check')
const { gameplayPath, gameplaySubprotocol } = require('../../dist/gameplay-network/protocol')
const { loadGameplayRuntimeConfig } = require('../../dist/online/runtime-config')
const { connect, database, entryPoint, origin, settings, transport, until } = require('./fixture.cjs')

const enabled = { AUTH_ENABLED: 'true', GAMEPLAY_ENABLED: 'true',
  GAMEPLAY_TRANSFER_KEY: randomBytes(32).toString('base64'), GAMEPLAY_SETTINGS: JSON.stringify(settings) }

test('live gameplay stays off by default and rejects incomplete activation', () => {
  assert.equal(loadGameplayRuntimeConfig({}), null)
  assert.equal(loadGameplayRuntimeConfig({ ...enabled, GAMEPLAY_ENABLED: 'false' }), null)
  assert.deepEqual(loadGameplayRuntimeConfig(enabled).settings, settings)
  // Where new runs begin is optional. Without it only the first planet is open.
  const opened = { ...settings, startingRegions: ['starter-s000007', 'starter-s000006-p01'] }
  assert.deepEqual(loadGameplayRuntimeConfig({ ...enabled, GAMEPLAY_SETTINGS: JSON.stringify(opened) }).settings, opened)
  // So is the pool of starts. Without it no planet is prepared ahead.
  const pool = { ...settings, starterPool: { prepared: 10, concurrent: 2 } }
  assert.deepEqual(loadGameplayRuntimeConfig({ ...enabled, GAMEPLAY_SETTINGS: JSON.stringify(pool) }).settings, pool)
  for (const starterPool of [[], null, 10, { ready: 10 }, { prepared: -1 }, { prepared: 1000 }, { open: 0 }, { concurrent: 0 }, { prepared: 1.5 }]) {
    assert.throws(() => loadGameplayRuntimeConfig({ ...enabled, GAMEPLAY_SETTINGS: JSON.stringify({ ...settings, starterPool }) }), { variable: 'GAMEPLAY_SETTINGS.starterPool' })
  }
  for (const startingRegions of [[], null, 'starter-s000007', [7], ['starter-s000007', 'starter-s000007']]) {
    assert.throws(() => loadGameplayRuntimeConfig({ ...enabled, GAMEPLAY_SETTINGS: JSON.stringify({ ...settings, startingRegions }) }),
      { variable: 'GAMEPLAY_SETTINGS.startingRegions' })
  }
  const { epoch, ...withoutEpoch } = settings
  for (const [variable, value] of [
    ['GAMEPLAY_ENABLED', 'yes'], ['AUTH_ENABLED', 'false'], ['GAMEPLAY_TRANSFER_KEY', 'short'],
    ['GAMEPLAY_SETTINGS', undefined], ['GAMEPLAY_SETTINGS', '{'], ['GAMEPLAY_SETTINGS', JSON.stringify(withoutEpoch)],
    ['GAMEPLAY_SETTINGS', JSON.stringify({ ...settings, transport: { ...transport, connections: '8' } })],
    ['GAMEPLAY_SETTINGS', JSON.stringify({ ...settings, transport: { ...transport, pendingHandshakes: 0 } })],
    ['GAMEPLAY_SETTINGS', JSON.stringify({ ...settings, transport: { ...transport, heartbeatMs: 5000, heartbeatTimeoutMs: 5000 } })],
    ['GAMEPLAY_SETTINGS', JSON.stringify({ ...settings, transport: { ...transport, unknown: 1 } })],
    ['GAMEPLAY_SETTINGS', JSON.stringify({ ...settings, visibility: {} })],
  ]) assert.throws(() => loadGameplayRuntimeConfig({ ...enabled, [variable]: value }), { variable })
})

test('the compiled entry point serves the live world and restarts it', { timeout: 60_000 }, async t => {
  const env = await database(t)
  const { port, start } = await entryPoint({ ...env, env: { ...env.env, HEALTH_LOG_SECONDS: '5' } })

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
  // Traefik names an upgrade over TLS `wss` and one without TLS `ws`.
  const traefik = await connect(url, await (await env.account('Traefik')).login(), 'wss')
  traefik.ws.close()
  await assert.rejects(connect(url, await (await env.account('Plain')).login(), 'ws'), /not accepted/)
  // The launch check sees a running world through the proxy, and a client that belongs to it.
  const core = 'https://core.example.test', built = `"${core}","${gameplaySubprotocol}"`
  const hosted = (url, headers) => url.startsWith(core) ? send(url.replace(core, `http://127.0.0.1:${port}`), { ...headers, 'x-forwarded-proto': 'https' })
    : { status: 200, headers: {}, body: url.endsWith('.js') ? built : '<script type="module" src="/assets/index.js"></script>' }
  const findings = await checkLaunch(core, origin, { send: hosted })
  assert.deepEqual(findings.filter(({ level }) => level !== 'ok').map(({ level }) => level), ['warning'], JSON.stringify(findings))
  assert.equal(findings.length, 11)
  const health = await until(() => first.output().split('\n').filter(line => line.includes('"core.health"')).map(JSON.parse).at(-1), 'No health record', 700)
  assert.deepEqual([health.level, health.database, health.simulation.ready, health.simulation.regionCount], ['info', 'ready', true, 1])
  const [region] = health.simulation.regions
  // A busy test machine can run behind, but the rate is measured and never above what the clock allows for long.
  assert.ok(region.ticksPerSecond > 0 && region.ticksPerSecond < 120, JSON.stringify(health))
  assert.ok(region.checkpointAgeMs < 30_000 && region.checkpointFailures === 0 && region.lagTicks >= 0)
  assert.ok(health.process.rssBytes > health.process.heapUsedBytes && health.process.cpuPercent > 0)
  assert.doesNotMatch(JSON.stringify(health), new RegExp([result.runId, 'Operator', 'mongodb', env.mongodbDatabase, '://', '@'].join('|')))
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
