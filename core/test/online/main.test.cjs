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
  const { epoch, ...withoutEpoch } = settings
  for (const [variable, value] of [
    ['GAMEPLAY_ENABLED', 'yes'], ['AUTH_ENABLED', 'false'], ['GAMEPLAY_TRANSFER_KEY', 'short'],
    ['GAMEPLAY_SETTINGS', undefined], ['GAMEPLAY_SETTINGS', '{'], ['GAMEPLAY_SETTINGS', JSON.stringify(withoutEpoch)],
    ['GAMEPLAY_SETTINGS', JSON.stringify({ ...settings, transport: { ...transport, connections: '8' } })],
    ['GAMEPLAY_SETTINGS', JSON.stringify({ ...settings, visibility: {} })],
  ]) assert.throws(() => loadGameplayRuntimeConfig({ ...enabled, [variable]: value }), { variable })
})

test('the compiled entry point serves the live world and restarts it', { timeout: 60_000 }, async t => {
  const env = await database(t)
  const { port, start } = await entryPoint(env)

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
