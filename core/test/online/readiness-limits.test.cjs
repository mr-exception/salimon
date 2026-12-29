const assert = require('node:assert/strict')
const { randomUUID } = require('node:crypto')
const { once } = require('node:events')
const { test } = require('node:test')
const { setTimeout: delay } = require('node:timers/promises')
const WebSocket = require('ws')
const { gameplaySubprotocol } = require('../../dist/gameplay-network/protocol')
const { run } = require('./cargo-fixture.cjs')
const { briefLease, connect, settings, transport, until } = require('./fixture.cjs')
const { begin, deployment, entity, place } = require('./readiness-fixture.cjs')

const accessCookie = '__Host-salimon-access='

/** The HTTP status that refuses a gameplay connection. */
async function refusal(world, token, headers = {}, protocol = gameplaySubprotocol) {
  const socket = new WebSocket(world.url, protocol, { headers: {
    Origin: world.config.clientPublicUrl, Cookie: accessCookie + token, 'X-Forwarded-Proto': 'https', ...headers } })
  socket.on('error', () => {})
  const [, response] = await once(socket, 'unexpected-response')
  socket.terminate()
  return response.statusCode
}

test('the compiled Core refuses forged, revoked and abusive access without harm to others', { timeout: 60_000 }, async t => {
  const world = await deployment(t)
  await world.start()
  for (const name of ['Victim', 'Bystander', 'Abuser']) await world.register(name)
  const [victim, bystander, abuser] = [await world.signIn('Victim'), await world.signIn('Bystander'), await world.signIn('Abuser')]
  const played = await world.join(victim), watching = await world.join(bystander)
  const { runId } = await begin(played)
  await begin(watching)

  // Another site, plain HTTP, no session, a forged session and an unknown protocol.
  const elsewhere = 'https://elsewhere.example.test'
  assert.equal(await refusal(world, victim.token, { Origin: elsewhere }), 403)
  assert.equal(await refusal(world, victim.token, { 'X-Forwarded-Proto': 'http' }), 403)
  assert.equal(await refusal(world, ''), 401)
  assert.equal(await refusal(world, victim.token.slice(0, -4) + 'AAAA'), 401)
  assert.equal(await refusal(world, victim.token, {}, 'other.protocol'), 400)
  // An outdated page learns why, and does not end the connection that plays.
  const outdated = new WebSocket(world.url, 'salimon.gameplay.v0', { headers: {
    Origin: world.config.clientPublicUrl, Cookie: accessCookie + victim.token, 'X-Forwarded-Proto': 'https' } })
  const [code, reason] = await once(outdated, 'close')
  assert.deepEqual([code, String(reason)], [1008, 'Unsupported version'])
  const credentials = { identifier: 'Victim', password: 'wrong' }
  assert.equal((await world.request('POST', 'auth/login', { body: credentials, headers: { origin: elsewhere } })).status, 403)
  assert.equal((await world.request('POST', 'auth/login', { body: credentials, headers: { 'x-forwarded-proto': 'http' } })).status, 403)

  // Ending a session needs its own token and origin. Until then the player stays connected.
  for (const headers of [{}, { 'x-csrf-token': bystander.csrf }, { 'x-csrf-token': victim.csrf, origin: elsewhere }]) {
    assert.equal((await victim.call('POST', 'auth/logout', headers)).status, 403)
  }
  assert.equal((await played.ask({ kind: 'move', x: 0, y: 0 })).status, 'accepted')

  // The player signs in elsewhere and ends the first session from there. Nobody else can.
  const second = await world.signIn('Victim')
  const sessions = await (await second.call('GET', 'auth/sessions')).json()
  const { sessionId } = await (await victim.call('GET', 'auth/me')).json()
  assert.ok(sessions.some(({ id }) => id === sessionId))
  await bystander.call('DELETE', 'auth/sessions/' + sessionId)
  assert.equal((await victim.call('GET', 'auth/me')).status, 200)
  assert.equal((await second.call('DELETE', 'auth/sessions/' + sessionId)).status, 204)
  assert.equal(await played.closed, 1008)
  assert.equal(await refusal(world, victim.token), 401)
  assert.equal((await victim.call('GET', 'auth/me')).status, 401)
  const back = await world.join(second)
  const { result } = await back.ask({ kind: 'enter' })
  assert.deepEqual([result.kind, result.runId], ['reconnected', runId])

  // Broken, oversized, skipped, foreign and flooding input each end only their own connection.
  const command = (sequence, intent, extra) => JSON.stringify({ version: 21, kind: 'command', sequence: String(sequence), intent, ...extra })
  const still = { kind: 'move', x: 0, y: 0 }
  for (const [code, ...frames] of [
    [1008, '{'],
    [1009, command(1, still) + ' '.repeat(transport.inboundBytes)],
    [1008, command(2, still)],
    [1008, command(1, still, { version: 1 })],
    [1008, command(1, { kind: 'leave', runId }, { operationId: randomUUID() })],
    [1008, command(1, { kind: 'move', x: 1000, y: 0 })],
    [1008, ...Array.from({ length: transport.commandsPerSecond + 1 }, (_, index) => command(index + 1, still))],
  ]) {
    const client = await world.join(abuser)
    for (const frame of frames) client.ws.send(frame)
    assert.equal(await client.closed, code, frames[0].slice(0, 100))
  }
  assert.equal((await back.ask(still)).status, 'accepted')
  assert.equal((await watching.ask(still)).status, 'accepted')

  // Guessing a password soon needs a CAPTCHA, also for the right one. Live sessions go on.
  for (let guess = 0; guess < 5; guess++) assert.equal((await world.request('POST', 'auth/login', { body: credentials })).status, 401)
  await assert.rejects(world.signIn('Victim'), { actual: 401 })
  assert.equal((await back.ask(still)).status, 'accepted')
})

test('a lost database stops the game without a false confirmation, and a restart goes on from what was saved', { timeout: 60_000 }, async t => {
  const world = await deployment(t, { simulation: { ...settings.simulation, ...briefLease } }, { cuttable: true })
  let core = await world.start()
  await world.register('Player')
  const session = await world.signIn('Player')
  let client = await world.join(session)
  const { runId } = await begin(client)
  const health = async path => (await world.request('GET', 'health/' + path)).status
  assert.equal(await health('ready'), 200)

  const before = await run(world, runId)
  world.store.cut()
  const cutAt = performance.now()
  // A durable request during the outage must not be confirmed.
  client.ws.send(JSON.stringify({ version: 21, kind: 'command', sequence: '3', operationId: client.named(randomUUID()), intent: { kind: 'leave' } }))
  assert.equal(await client.closed, 1013)
  t.diagnostic(`stopped ${Math.round(performance.now() - cutAt)} ms after losing the database`)
  assert.ok(client.messages.some(({ kind }) => kind === 'unavailable'))
  assert.ok(!client.messages.some(({ kind, sequence }) => kind === 'receipt' && sequence === '3'))
  await until(async () => await health('ready') === 503)
  assert.equal(await health('live'), 200)
  await assert.rejects(connect(world.url, session.token))
  // The simulation gives up once a write has failed for its whole timeout.
  await delay(briefLease.ioTimeoutMs)

  // The database returns, but the stopped world stays closed until Core starts again.
  world.store.restore()
  await until(async () => (await (await world.request('GET', 'health/ready')).json()).database === 'ready')
  assert.equal(await health('ready'), 503)
  assert.equal(await refusal(world, session.token), 503)
  core.child.kill('SIGTERM')
  // The outage left a transaction open in MongoDB, and Core still shuts down cleanly.
  assert.deepEqual(await core.exited, [null, 'SIGTERM'])
  await world.endAbandonedTransactions()
  await until(async () => {
    const { owner, expiresAt } = await world.db.collection('simulation_metadata').findOne({ _id: 'universe' })
    return owner === null || expiresAt < new Date()
  })
  core = await world.start()
  assert.equal(await health('ready'), 200)
  client = await world.join(session)
  const { result } = await client.ask({ kind: 'enter' })
  assert.deepEqual([result.kind, result.runId], ['reconnected', runId])
  assert.deepEqual((await run(world, runId)).carried, before.carried)
})

test('a full zone of players keeps its pace, its checkpoints and its privacy', { timeout: 90_000 }, async t => {
  // The published zone has 16 sites, and one more connection is refused.
  const count = 16, seconds = 10
  // The whole zone shares one command queue, so it needs room for a command from everyone.
  const world = await deployment(t, { transport: { ...transport, connections: count },
    simulation: { ...settings.simulation, queuedCommands: 4 * count } })
  await world.start()
  const players = []
  for (let index = 0; index < count; index++) {
    const name = 'Player' + index, accountId = await world.register(name)
    const session = await world.signIn(name), client = await world.join(session)
    players.push({ accountId, session, client, ...await begin(client) })
  }
  const settled = Math.max(...players.map(({ client }) => Number(client.last().tick)))
  for (const { client } of players) await client.see(({ tick }) => Number(tick) > settled)

  // Everyone sees exactly the characters within the distance, and nothing about their accounts.
  const at = new Map(players.map(({ client, runId }) => [runId, place(entity(client, runId))]))
  const far = (a, b) => Math.hypot(...at.get(a).map((value, axis) => value - at.get(b)[axis])) > settings.visibility.distanceM
  let hidden = 0
  for (const { client, runId } of players) {
    const seen = client.last().entities.filter(({ kind }) => kind === 'character').map(({ id }) => id).sort()
    const expected = [...at.keys()].filter(other => !far(runId, other)).sort()
    assert.deepEqual(seen, expected)
    hidden += count - expected.length
  }
  assert.ok(hidden > 0, 'every site is in sight of every other')
  for (const { client, accountId } of players) {
    const received = JSON.stringify(client.messages)
    for (const other of players) if (other.accountId !== accountId) assert.ok(!received.includes(other.accountId))
  }
  await world.register('Late')
  assert.equal(await refusal(world, (await world.signIn('Late')).token), 503)

  // Everyone changes direction ten times a second.
  const heads = world.db.collection('simulation_checkpoint_heads')
  const waits = [], ages = []
  const first = players[0].client, start = { at: performance.now(), tick: Number(first.last().tick), snapshots: first.messages.length }
  const end = start.at + seconds * 1000
  await Promise.all([...players.map(async ({ client }, index) => {
    for (let turn = index; performance.now() < end; turn++) {
      const sent = performance.now()
      assert.equal((await client.ask({ kind: 'move', x: turn % 2 ? 1 : -1, y: 0 })).status, 'accepted')
      waits.push(performance.now() - sent)
      await delay(Math.max(0, 100 - (performance.now() - sent)))
    }
  }), (async () => {
    while (performance.now() < end) {
      ages.push(Date.now() - (await heads.findOne()).publishedAt.getTime())
      await delay(100)
    }
  })()])
  const passed = (performance.now() - start.at) / 1000
  const rate = (Number(first.last().tick) - start.tick) / passed
  const snapshots = first.messages.slice(start.snapshots).filter(({ kind }) => kind === 'snapshot').length / passed
  waits.sort((a, b) => a - b)
  const oldest = Math.max(...ages)
  t.diagnostic(JSON.stringify({ players: count, seconds: Math.round(passed), ticksPerSecond: Math.round(rate * 10) / 10,
    snapshotsPerSecond: Math.round(snapshots), moves: waits.length, moveMsMedian: Math.round(waits[waits.length >> 1]),
    moveMs95: Math.round(waits[Math.floor(waits.length * .95)]), oldestCheckpointMs: oldest }))
  // Wide bounds, because a test machine is no evidence for production capacity.
  assert.ok(Math.abs(rate - 60) < 6, `${rate} ticks per second`)
  assert.ok(oldest < 30_000)
  for (const { client } of players) assert.equal(client.ws.readyState, WebSocket.OPEN)
})
