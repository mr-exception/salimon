const assert = require('node:assert/strict')
const { generateKeyPairSync, randomBytes, randomUUID } = require('node:crypto')
const { once } = require('node:events')
const { createServer, request } = require('node:http')
const { setTimeout: delay } = require('node:timers/promises')
const { test } = require('node:test')
const { MongoClient } = require('mongodb')
const WebSocket = require('ws')
const { createRuntimeApp } = require('../../dist/app')
const { openAccountRepository } = require('../../dist/accounts/repository')
const { clientAddress } = require('../../dist/admission')
const { loadConfig } = require('../../dist/config')
const { attachGameplayGateway } = require('../../dist/gameplay-network/gateway')
const { decodeGameplayMessage, gameplayPath, gameplaySubprotocol } = require('../../dist/gameplay-network/protocol')
const { accountSessions } = require('../../dist/sessions/service')
const { id: regionId, start: startSimulation } = require('../simulation/checkpoint-worker.cjs')
const { localAuthMongoUri, requireLocalReplicaPrimary } = require('../local-auth-mongo.cjs')

const origin = 'https://client.example.test'
const limits = { connections: 8, handshakeMs: 2000, revalidateMs: 100, ownerRequestMs: 1000, inboundBytes: 1024,
  queuedCommands: 4, commandsPerSecond: 8, outboundBytes: 8192 }
const command = (sequence, intent = { kind: 'move', x: 1, y: 0 }) =>
  JSON.stringify({ version: 21, kind: 'command', sequence, intent,
    ...(intent.kind === 'interact' ? { operationId: 'interact-1' } : {}) })

function entity(id, kind = 'ship') {
  return { id, kind, revision: '90071992547409931234', position: {
    frameId: 'local', cells: ['90071992547409930', '0', '-12'], offsets: ['1e-29', '0', '-0.25'],
  } }
}

function ownerFixture() {
  let ready = true
  let response = { snapshot: {
    tick: '90071992547409931234', epochS: 0, catalogRevision: 'world-v1',
    entities: [entity('visible'), entity('hidden'), entity('contact', 'scanner-contact'),
      entity('unknown-contact', 'scanner-contact')],
  }, interest: new Set(['visible', 'unknown-contact']), scanner: new Set(['contact', 'hidden']) }
  let onAdmit
  const inputs = []
  const authority = {
    ready: () => ready,
    async admit(connection, value) {
      if (onAdmit) await onAdmit(connection, value)
      if (!connection.current()) return 'rejected'
      inputs.push({ connection, value })
      return 'accepted'
    },
    observe: async () => response,
  }
  return { authority, inputs, setReady: value => { ready = value }, setObservation: value => { response = value },
    setOnAdmit: value => { onAdmit = value } }
}

function open(url, token = 'session:one', options = {}) {
  const ws = new WebSocket(url, options.protocol ?? gameplaySubprotocol, {
    handshakeTimeout: 2500, headers: {
      ...(options.origin !== null ? { Origin: options.origin ?? origin } : {}),
      ...(token ? { Cookie: '__Host-salimon-access=' + token } : {}), ...options.headers,
    },
  })
  const messages = []
  ws.on('message', data => messages.push(decodeGameplayMessage(data.toString())))
  ws.on('error', () => {})
  const closed = new Promise(resolve => ws.once('close', resolve))
  return { ws, messages, closed }
}

async function until(check) {
  for (let attempt = 0; attempt < 160; attempt++) {
    if (check()) return
    await delay(10)
  }
  assert.fail('Gameplay transport did not settle')
}

async function reject(url, token, options, status) {
  const { ws } = open(url, token, options)
  const [, response] = await once(ws, 'unexpected-response')
  assert.equal(response.statusCode, status)
  response.resume()
  ws.terminate()
}

/** Access that lasts until the test takes it away. */
function grant(accountId, sessionId, gone = () => false) {
  return { accountId, sessionId, access: () => gone() ? 'denied' : 'allowed', settled: async () => {}, onDenied() {}, release() {} }
}

async function localGateway(t, settings = {}, { authenticate, trustProxy } = {}) {
  const server = createServer()
  const owner = ownerFixture()
  const revoked = new Set()
  const gateway = attachGameplayGateway(server, {
    origins: [origin], limits: { ...limits, ...settings }, authority: owner.authority,
    authenticate: authenticate ?? (async token => token.startsWith('session:') && !revoked.has(token) ? grant('account', token, () => revoked.has(token)) : null),
    ...(trustProxy && { clientAddress: request => clientAddress(request, trustProxy) }),
  })
  t.after(() => new Promise(resolve => {
    gateway.close()
    server.close(resolve)
  }))
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  return { ...owner, revoked, gateway, url: 'ws://127.0.0.1:' + server.address().port + gameplayPath }
}

test('loopback gameplay snapshots preserve exact coordinates and apply interest and scanner grants', async t => {
  const fixture = await localGateway(t)
  const { url, inputs } = fixture
  await reject(url, '', {}, 401)
  await reject(url, 'invalid', {}, 401)
  await reject(url, 'session:one', { origin: null }, 403)
  await reject(url, 'session:one', { origin: origin + '.other.test' }, 403)
  await reject(url, 'session:one', { protocol: 'other.protocol' }, 400)

  const current = open(url)
  await until(() => current.messages.length === 2)
  assert.equal(current.messages[0].kind, 'connected')
  assert.deepEqual(current.messages[1].entities, [entity('visible'), entity('contact', 'scanner-contact')])
  assert.equal(current.messages[1].tick, '90071992547409931234')
  current.ws.send(command('1', { kind: 'interact', action: 'open', targetId: 'visible' }))
  current.ws.send(command('2'))
  await until(() => current.messages.filter(message => message.kind === 'receipt').length === 2)
  const receipts = current.messages.filter(message => message.kind === 'receipt')
  assert.deepEqual(receipts.map(receipt => [receipt.sequence, receipt.operationId, receipt.status]),
    [['1', 'interact-1', 'accepted'], ['2', undefined, 'accepted']])
  assert.deepEqual(inputs.map(entry => entry.connection.sessionId), ['session:one', 'session:one'])
  current.ws.send(command('2'))
  assert.equal(await current.closed, 1008)
  assert.equal(inputs.length, 2)

  const replacement = open(url, 'session:two')
  await until(() => replacement.messages.length === 2)
  replacement.ws.send(command('3'))
  assert.equal(await replacement.closed, 1008)
  assert.equal(inputs.length, 2)

  const malformed = open(url)
  await until(() => malformed.messages.length === 2)
  malformed.ws.send(JSON.stringify({ ...JSON.parse(command('1')), accountId: 'client-selected' }))
  assert.equal(await malformed.closed, 1008)
  assert.equal(inputs.length, 2)

  const oversized = open(url)
  await until(() => oversized.messages.length === 2)
  oversized.ws.send('x'.repeat(limits.inboundBytes + 1))
  assert.equal(await oversized.closed, 1009)
  assert.equal(inputs.length, 2)
})

test('reconnect replaces pending work, revocation closes idle sockets and outage stops new admission', async t => {
  const fixture = await localGateway(t)
  const first = open(fixture.url)
  await until(() => first.messages.length === 2)
  const { promise: waiting, resolve: entered } = Promise.withResolvers()
  const { promise: blocked, resolve: release } = Promise.withResolvers()
  fixture.setOnAdmit(async () => { entered(); await blocked })
  first.ws.send(command('1'))
  await waiting
  const pending = [open(fixture.url, 'session:two'), open(fixture.url, 'session:three')]
  await until(() => pending.every(client => client.messages.some(message => message.kind === 'connected')))
  assert.equal(await first.closed, 1008)
  release()
  fixture.setOnAdmit(undefined)
  await until(() => pending.filter(client => client.ws.readyState === WebSocket.OPEN).length === 1)
  const active = pending.find(client => client.ws.readyState === WebSocket.OPEN)
  assert.equal(fixture.inputs.length, 0)
  active.ws.send(command('1'))
  await until(() => fixture.inputs.length === 1)
  fixture.revoked.add(fixture.inputs[0].connection.sessionId)
  assert.equal(await active.closed, 1008)

  const last = open(fixture.url, 'session:four')
  await until(() => last.messages.length === 2)
  fixture.setReady(false)
  fixture.gateway.publish()
  assert.equal(await last.closed, 1013)
  assert.equal(last.messages.at(-1).kind, 'unavailable')
  await reject(fixture.url, 'session:five', {}, 503)
})

test('uncertain access holds everything back, and ends the connection only when it lasts', async t => {
  let access = 'allowed', opened = 0, settle = Promise.withResolvers(), denied
  const released = new Set()
  const { url, inputs, gateway } = await localGateway(t, { ownerRequestMs: 150 }, { authenticate: async (_, id = ++opened) => ({ accountId: 'account', sessionId: 'session',
    access: () => access, settled: () => settle.promise, onDenied(listener) { denied = listener }, release() { released.add(id) } }) })
  const player = open(url)
  await connected(player)
  access = 'uncertain'
  const before = player.messages.length
  gateway.publish()
  player.ws.send(command('1'))
  await delay(60)
  assert.equal(player.messages.length, before)
  assert.equal(inputs.length, 0)
  access = 'allowed'
  settle.resolve()
  await until(() => player.messages.some(message => message.kind === 'receipt'))
  assert.equal(inputs.length, 1)

  // An idle player whose access ends hears it at once.
  access = 'denied'
  denied()
  assert.equal(await player.closed, 1008)
  access = 'allowed'
  const last = open(url)
  await connected(last)
  access = 'uncertain'
  settle = Promise.withResolvers()
  assert.equal(await last.closed, 1013)
  assert.equal(released.size, 2)
  // Access that a refused connection had opened is given back too.
  access = 'allowed'
  open(url, 'session:one', { protocol: 'salimon.gameplay.v1' })
  await until(() => released.size === 3)
})

test('a page of another version is told so without replacing the current one', { timeout: 10_000 }, async t => {
  const { url, inputs } = await localGateway(t)
  await reject(url, 'invalid', { protocol: 'salimon.gameplay.v1' }, 401)
  const current = open(url)
  await until(() => current.messages.some(message => message.kind === 'snapshot'))
  const outdated = open(url, 'session:one', { protocol: 'salimon.gameplay.v1' })
  outdated.ws.on('open', () => outdated.ws.send(command('1')))
  const [code, reason] = await once(outdated.ws, 'close')
  assert.deepEqual([code, reason.toString()], [1008, 'Unsupported version'])
  assert.equal(outdated.messages.length, 0)
  assert.equal(inputs.length, 0)
  current.ws.send(command('1'))
  await until(() => inputs.length === 1)
})

test('queue, rate and outbound budgets close incompatible or slow consumers', async t => {
  const queue = await localGateway(t, { queuedCommands: 1 })
  const blocked = open(queue.url)
  await until(() => blocked.messages.length === 2)
  const hold = Promise.withResolvers()
  queue.setOnAdmit(() => hold.promise)
  blocked.ws.send(command('1'))
  blocked.ws.send(command('2'))
  assert.equal(await blocked.closed, 1008)
  hold.resolve()
  assert.equal(queue.inputs.length, 0)

  const rate = await localGateway(t, { commandsPerSecond: 1 })
  const rapid = open(rate.url)
  await until(() => rapid.messages.length === 2)
  rapid.ws.send(command('1'))
  await until(() => rate.inputs.length === 1)
  rapid.ws.send(command('2'))
  assert.equal(await rapid.closed, 1008)
  assert.equal(rate.inputs.length, 1)

  const slow = await localGateway(t, { outboundBytes: 240_000 })
  const consumer = open(slow.url)
  await until(() => consumer.messages.length === 2)
  consumer.ws.pause()
  const many = Array.from({ length: 950 }, (_, index) => entity('visible-' + index))
  slow.setObservation({ snapshot: { tick: '90071992547409931235', epochS: 0, catalogRevision: 'world-v1', entities: many },
    interest: new Set(many.map(value => value.id)), scanner: new Set() })
  try {
    for (let attempt = 0; attempt < 100; attempt++) {
      slow.gateway.publish()
      await delay(5)
    }
  } finally { consumer.ws.resume() }
  assert.equal(await Promise.race([consumer.closed, delay(2500, 'open')]), 1006)
})

/** Every `account:session` token is its own account, and `held` tokens wait until the test lets them go. */
function accounts() {
  const held = new Map()
  const seen = []
  return { held, seen, authenticate: async token => {
    seen.push(token)
    await held.get(token)?.promise
    const [accountId, sessionId] = token.split(':')
    return sessionId ? grant(accountId, sessionId) : null
  } }
}
const connected = client => until(() => client.messages.some(message => message.kind === 'snapshot'))

test('waiting authentications have their own places, and a slot is taken until its work ends', async t => {
  const { held, seen, authenticate } = accounts()
  for (const name of ['a:1', 'b:1', 'c:1', 'd:1']) held.set(name, Promise.withResolvers())
  // Each client has an address of its own behind the ingress.
  const from = address => ({ headers: { 'X-Forwarded-For': address } })
  const { url } = await localGateway(t, { connections: 1, pendingHandshakes: 3, handshakeMs: 150 },
    { authenticate, trustProxy: (_, hop) => hop === 0 })
  const player = open(url, 'player:1', from('192.0.2.9'))
  await connected(player)
  const slow = [open(url, 'a:1', from('192.0.2.1')), open(url, 'b:1', from('192.0.2.1'))]
  await until(() => seen.includes('a:1') && seen.includes('b:1'))
  await reject(url, 'c:1', from('192.0.2.1'), 429)
  // A forged first entry does not hide the address that the ingress wrote.
  await reject(url, 'c:1', from('203.0.113.7, 192.0.2.1'), 429)
  slow.push(open(url, 'c:1', from('192.0.2.2')))
  await until(() => seen.includes('c:1'))
  await reject(url, 'd:1', from('192.0.2.3'), 503)
  assert.ok(!seen.includes('d:1'))
  // The deadline ended every waiting socket, but the work behind them still runs.
  assert.deepEqual(await Promise.all(slow.map(client => client.closed)), [1006, 1006, 1006])
  await reject(url, 'd:1', from('192.0.2.3'), 503)
  for (const { resolve } of held.values()) resolve()
  await delay(20)
  // Their places are free again. The world is still full, and the player never noticed.
  await reject(url, 'd:1', from('192.0.2.3'), 503)
  await reject(url, 'nobody', from('192.0.2.3'), 401)
  player.ws.send(command('1'))
  await until(() => player.messages.some(message => message.kind === 'receipt'))
  // Someone with a place can take it over from another page, also when all places are taken.
  const again = open(url, 'player:2', from('192.0.2.9'))
  await connected(again)
  assert.equal(await player.closed, 1008)
  assert.equal(again.ws.readyState, WebSocket.OPEN)
})

test('a client may not try too often, and an invalid upgrade costs no place', async t => {
  const { seen, authenticate } = accounts()
  const { url } = await localGateway(t, { pendingHandshakes: 1, handshakesPerClient: 1, attemptsPerClientPerMinute: 4 }, { authenticate })
  const { hostname, port, pathname } = new URL(url)
  for (let attempt = 0; attempt < 2; attempt++) {
    const answer = await new Promise((resolve, fail) => request({ hostname, port, path: pathname, headers: { Origin: origin, Connection: 'Upgrade',
      Upgrade: 'websocket', 'Sec-WebSocket-Protocol': gameplaySubprotocol, Cookie: '__Host-salimon-access=a:1' } }, resolve).on('error', fail).end())
    assert.equal(answer.statusCode, 400)
    answer.resume()
  }
  const player = open(url, 'a:1')
  await connected(player)
  await reject(url, 'nobody', {}, 401)
  const { ws } = open(url, 'b:1')
  const [, response] = await once(ws, 'unexpected-response')
  assert.equal(response.statusCode, 429)
  assert.ok(Number(response.headers['retry-after']) > 50)
  response.resume()
  assert.equal(player.ws.readyState, WebSocket.OPEN)
  assert.ok(!seen.includes('b:1'))
})

test('a handshake that was overtaken cannot displace the newer connection', async t => {
  const { held, authenticate } = accounts()
  held.set('a:old', Promise.withResolvers())
  const { url } = await localGateway(t, {}, { authenticate })
  const old = open(url, 'a:old')
  const refused = once(old.ws, 'unexpected-response')
  await delay(30)
  const current = open(url, 'a:new')
  await connected(current)
  held.get('a:old').resolve()
  const [, response] = await refused
  assert.equal(response.statusCode, 503)
  response.resume()
  current.ws.send(command('1'))
  await until(() => current.messages.some(message => message.kind === 'receipt'))
})

test('a new connection does not refill the command budget of its account', async t => {
  const { url, inputs } = await localGateway(t, { commandsPerSecond: 2 })
  const first = open(url)
  await connected(first)
  first.ws.send(command('1'))
  first.ws.send(command('2'))
  await until(() => inputs.length === 2)
  const second = open(url, 'session:two')
  await connected(second)
  second.ws.send(command('1'))
  assert.equal(await second.closed, 1008)
  await delay(1000)
  const third = open(url, 'session:three')
  await connected(third)
  third.ws.send(command('1'))
  await until(() => inputs.length === 3)
})

test('the heartbeat ends only a connection whose client is gone', async t => {
  const { url, inputs, setOnAdmit } = await localGateway(t, { heartbeatMs: 120, heartbeatTimeoutMs: 60 }, accounts())
  const idle = open(url, 'idle:1'), gone = open(url, 'gone:1')
  await Promise.all([connected(idle), connected(gone)])
  let connection
  setOnAdmit(value => { connection = value })
  gone.ws.send(command('1'))
  await until(() => inputs.length === 1)
  gone.ws.pause()
  await until(() => connection.signal.aborted)
  assert.equal(connection.signal.reason, 'lost')
  gone.ws.resume()
  assert.equal(await gone.closed, 1006)
  // A stall of Core lets the deadline pass while the answer already waits. That is not the player's fault.
  for (let round = 0; round < 3; round++) {
    await delay(130)
    const until = performance.now() + 90
    while (performance.now() < until) { /* stalled */ }
  }
  await delay(200)
  assert.equal(idle.ws.readyState, WebSocket.OPEN)
})

test('compiled Core joins real B1 sessions, trusted ingress and live simulation readiness', { timeout: 15_000 }, async t => {
  const mongodbUri = localAuthMongoUri()
  const mongodbDatabase = 'salimon_socket_test_' + randomUUID().replaceAll('-', '')
  const client = new MongoClient(mongodbUri)
  const repository = await openAccountRepository({ mongodbUri, mongodbDatabase })
  let app
  t.after(async () => {
    try {
      await app?.close()
      await repository.close()
      await client.db(mongodbDatabase).dropDatabase()
    } finally { await client.close() }
  })
  await requireLocalReplicaPrimary(client)
  await repository.applyIndexes()
  const account = await repository.transaction(session => repository.insertAccount({
    username: 'SocketScout', email: 'socket@example.test', termsVersion: 'terms', privacyVersion: 'privacy',
  }, session))
  const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048,
    publicKeyEncoding: { type: 'spki', format: 'pem' }, privateKeyEncoding: { type: 'pkcs8', format: 'pem' } })
  const config = loadConfig({ NODE_ENV: 'test', API_PUBLIC_URL: 'https://core.example.test', CLIENT_PUBLIC_URL: origin,
    MONGODB_URI: mongodbUri, MONGODB_DATABASE: mongodbDatabase })
  const keys = Object.fromEntries(['AUTH_ABUSE_KEY', 'AUTH_CSRF_KEY', 'AUTH_OIDC_FLOW_KEY', 'MAIL_PAYLOAD_KEY', 'MAIL_SUPPRESSION_KEY']
    .map(name => [name, randomBytes(32).toString('base64')]))
  const env = { ...keys, AUTH_ENABLED: 'true', MAIL_PROVIDER: 'ses', AUTH_TRUSTED_PROXY_IPS: '127.0.0.1',
    AUTH_JWT_KEY_ID: 'fixture', AUTH_JWT_PRIVATE_KEY: privateKey, AUTH_JWT_PUBLIC_KEYS: JSON.stringify([['fixture', publicKey]]),
    GOOGLE_CLIENT_ID: 'fixture', GOOGLE_CLIENT_SECRET: 'fixture', GOOGLE_REDIRECT_URI: config.apiPublicUrl + '/api/v1/auth/google/callback',
    TURNSTILE_SECRET_KEY: 'fixture', TERMS_VERSION: 'terms', PRIVACY_POLICY_VERSION: 'privacy' }
  const auth = await accountSessions({ repository, abuseKey: Buffer.from(keys.AUTH_ABUSE_KEY, 'base64'),
    csrfKey: Buffer.from(keys.AUTH_CSRF_KEY, 'base64'), validateCaptcha: async () => false,
    keyring: { issuer: config.apiPublicUrl, audience: origin, activeKeyId: 'fixture', privateKey,
      publicKeys: new Map([['fixture', publicKey]]) } })
  const identity = await repository.models.identities.create({ accountId: account.id, issuer: 'https://issuer.example.test',
    subject: 'fixture-subject', createdAt: new Date() })
  const credential = await auth.issueFederated(account.id, identity.id)
  assert.ok(credential)
  const fixture = ownerFixture()
  let time = 0n
  const simulation = await startSimulation(client.db(mongodbDatabase), () => time)
  fixture.setOnAdmit(connection => {
    if (connection.current()) simulation.admit(regionId, { kind: 'move' }, ['pilot'])
  })
  app = await createRuntimeApp(config, env, simulation, { limits, authority: fixture.authority })
  await app.listen(0, '127.0.0.1')
  const url = (await app.getUrl()).replace(/^http/, 'ws') + gameplayPath
  const ingress = { headers: { 'X-Forwarded-Proto': 'https' } }
  await reject(url, credential.access, {}, 403)
  await reject(url, 'invalid', ingress, 401)
  await reject(url, credential.refresh, ingress, 401)
  const session = open(url, credential.access, ingress)
  await until(() => session.messages.length === 2)
  session.ws.send(command('1'))
  await until(() => fixture.inputs.length === 1)
  const admitted = fixture.inputs[0].connection
  assert.equal(admitted.accountId, account.id)
  assert.equal(simulation.metrics()[regionId].queuedCommands, 1)
  time += 16_666_667n
  simulation.advance()
  assert.equal(simulation.metrics()[regionId].tick, '1')
  assert.equal(simulation.metrics()[regionId].queuedCommands, 0)
  await auth.revoke(account.id, admitted.sessionId)
  assert.equal(await session.closed, 1008)
  await reject(url, credential.access, ingress, 401)

  await simulation.close()
  const sibling = await auth.issueFederated(account.id, identity.id)
  assert.ok(sibling)
  await reject(url, sibling.access, ingress, 503)
})
