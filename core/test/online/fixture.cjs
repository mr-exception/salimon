const assert = require('node:assert/strict')
const { spawn } = require('node:child_process')
const { generateKeyPairSync, randomBytes, randomUUID } = require('node:crypto')
const { once } = require('node:events')
const { mkdtemp, rm, writeFile } = require('node:fs/promises')
const { createServer } = require('node:net')
const { tmpdir } = require('node:os')
const { join } = require('node:path')
const { setTimeout: delay } = require('node:timers/promises')
const { MongoClient } = require('mongodb')
const WebSocket = require('ws')
const { createRuntimeApp } = require('../../dist/app')
const { openAccountRepository } = require('../../dist/accounts/repository')
const { applyLifecycleIndexes } = require('../../dist/characters/run-persistence')
const { loadConfig } = require('../../dist/config')
const { decodeGameplayMessage, gameplayPath, gameplaySubprotocol } = require('../../dist/gameplay-network/protocol')
const { openOnlineGameplay } = require('../../dist/online/gameplay')
const { accountSessions } = require('../../dist/sessions/service')
const { openCheckpointedSimulation } = require('../../dist/simulation/runtime')
const { physicalCheckpointStore } = require('../../dist/simulation/checkpoints')
const { openStarterCatalog, openWorldCatalog, starterWorldPublication } = require('../../dist/world/catalog')
const { localAuthMongoUri, requireLocalReplicaPrimary } = require('../local-auth-mongo.cjs')

const origin = 'https://client.example.test'
const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048,
  publicKeyEncoding: { type: 'spki', format: 'pem' }, privateKeyEncoding: { type: 'pkcs8', format: 'pem' } })
const transport = { connections: 8, handshakeMs: 2000, revalidateMs: 50, ownerRequestMs: 5000, inboundBytes: 1024,
  queuedCommands: 4, commandsPerSecond: 100, outboundBytes: 65_536,
  // Every player of a test shares the loopback address.
  handshakesPerClient: 8, attemptsPerClientPerMinute: 10_000,
  // Tests act much faster than people.
  operationsPerMinute: 100_000, operationBurst: 1000, forecastsPerMinute: 10_000 }
const limits = { pulseMs: 5, leaseMs: 90_000, heartbeatMs: 45_000, ioTimeoutMs: 5000, clockGapMs: 40_000,
  regions: 1, catchUpSteps: 10_000, tickDebt: 100_000, queuedCommands: 8, pendingEffects: 8, snapshotEveryTicks: 2 }
/** A lease that a restart outlasts quickly after its owner is killed. */
const briefLease = { leaseMs: 4000, heartbeatMs: 500, ioTimeoutMs: 2500 }
const visibility = { distanceM: 100 }
/** Reaches across the zone. Its sites can lie more than 100 m apart, and an account's site is not predictable. */
const wholeZone = { distanceM: 200 }
/** Longer than the 300 ticks between two checkpoints. */
const checkpointDueMs = 6000
const settings = {
  epoch: { day: Math.floor(Date.now() / 86_400_000), nanos: 0, scale: 'tt' },
  simulation: { ...limits, pulseMs: 10 }, transport, visibility,
  chrony: { chronycPath: '/usr/bin/chronyc', monitorPort: 12323, leapSecondsPath: '/leap-seconds.list',
    pollMs: 200, commandTimeoutMs: 3000, maxReferenceAgeMs: 60_000 },
  clock: { maxSampleAgeMs: 10_000, maxUncertaintyMs: 5000, maxClockDisagreementMs: 5000 },
}

async function until(check, message = 'Online world did not settle', attempts = 500) {
  for (let attempt = 0; attempt < attempts; attempt++) {
    const result = await check()
    if (result) return result
    await delay(10)
  }
  assert.fail(message)
}

/** Disposable database, real B1 sessions and environment for the compiled Core composition. */
async function database(t, clientOrigin = origin) {
  const base = localAuthMongoUri()
  const mongodbDatabase = 'salimon_online_test_' + randomUUID().replaceAll('-', '')
  // The name identifies this database's transactions among those of parallel tests.
  const mongodbUri = base + (base.includes('?') ? '&' : '?') + 'appName=' + mongodbDatabase
  const client = new MongoClient(base)
  const db = client.db(mongodbDatabase)
  const repository = await openAccountRepository({ mongodbUri, mongodbDatabase })
  const cleanups = []
  t.after(async () => {
    try {
      for (const cleanup of cleanups.reverse()) await cleanup()
      await repository.close()
      await db.dropDatabase()
    } finally { await client.close() }
  })
  await requireLocalReplicaPrimary(client)
  await repository.applyIndexes()
  await applyLifecycleIndexes(db)
  const config = loadConfig({ NODE_ENV: 'test', API_PUBLIC_URL: 'https://core.example.test', CLIENT_PUBLIC_URL: clientOrigin,
    MONGODB_URI: mongodbUri, MONGODB_DATABASE: mongodbDatabase })
  const keys = Object.fromEntries(['AUTH_ABUSE_KEY', 'AUTH_CSRF_KEY', 'AUTH_OIDC_FLOW_KEY', 'MAIL_PAYLOAD_KEY', 'MAIL_SUPPRESSION_KEY']
    .map(name => [name, randomBytes(32).toString('base64')]))
  const env = { ...keys, AUTH_ENABLED: 'true', MAIL_PROVIDER: 'ses', AUTH_TRUSTED_PROXY_IPS: '127.0.0.1',
    AUTH_JWT_KEY_ID: 'fixture', AUTH_JWT_PRIVATE_KEY: privateKey, AUTH_JWT_PUBLIC_KEYS: JSON.stringify([['fixture', publicKey]]),
    GOOGLE_CLIENT_ID: 'fixture', GOOGLE_CLIENT_SECRET: 'fixture', GOOGLE_REDIRECT_URI: config.apiPublicUrl + '/api/v1/auth/google/callback',
    TURNSTILE_SECRET_KEY: 'fixture', TERMS_VERSION: 'terms', PRIVACY_POLICY_VERSION: 'privacy' }
  const auth = await accountSessions({ repository, abuseKey: Buffer.from(keys.AUTH_ABUSE_KEY, 'base64'),
    csrfKey: Buffer.from(keys.AUTH_CSRF_KEY, 'base64'), validateCaptcha: async () => false,
    keyring: { issuer: config.apiPublicUrl, audience: clientOrigin, activeKeyId: 'fixture', privateKey,
      publicKeys: new Map([['fixture', publicKey]]) } })

  async function account(username) {
    const { id } = await repository.transaction(session => repository.insertAccount({
      username, email: username + '@example.test', termsVersion: 'terms', privacyVersion: 'privacy',
    }, session))
    const identity = await repository.models.identities.create({ accountId: id, issuer: 'https://issuer.example.test',
      subject: username, createdAt: new Date() })
    return { id, login: async () => (await auth.issueFederated(id, identity.id)).access }
  }
  /** End transactions that a killed Core left open. MongoDB would otherwise hold their locks for a minute. */
  async function endAbandonedTransactions() {
    const admin = client.db('admin')
    const open = await admin.aggregate([{ $currentOp: { allUsers: true, idleSessions: true } },
      { $match: { appName: mongodbDatabase, transaction: { $exists: true } } }]).toArray()
    if (open.length) await admin.command({ killSessions: open.map(({ lsid: { id } }) => ({ id })) })
  }
  return { db, config, env, mongodbUri, mongodbDatabase, auth, account, cleanups, endAbandonedTransactions }
}

/** Start the compiled entry point with a synthetic Chrony source. `advancing` lets the caller move Core's clock forward. */
/** A stand-in for the clock daemon that tells when it was started. Without the daemon of the image this shows the order of a start. */
async function fakeChronyd(directory) {
  await writeFile(join(directory, 'chronyd'), `#!${process.execPath}
console.error(JSON.stringify({ time: new Date().toISOString(), event: 'fake.chronyd_started' }))
setInterval(() => undefined, 1000)
`, { mode: 0o700 })
  return directory + ':' + process.env.PATH
}

/** `hosting` starts Core as its image does. */
async function entryPoint(env, overrides, { advancing = false, hosting = false } = {}) {
  const directory = await mkdtemp(join(tmpdir(), 'salimon-chrony-'))
  env.cleanups.push(() => rm(directory, { recursive: true, force: true }))
  const chronycPath = join(directory, 'tracking.cjs')
  const leapSecondsPath = join(directory, 'leap-seconds.list')
  const clockFile = join(directory, 'clock-offset-ms')
  await writeFile(clockFile, '0')
  let offsetMs = 0
  await writeFile(chronycPath, `#!${process.execPath}
const offsetMs = Number(require('node:fs').readFileSync(${JSON.stringify(clockFile)}, 'utf8'))
console.log(['C0000201', '192.0.2.1', 2, ((Date.now() + offsetMs) / 1000).toFixed(3), '0.001', 0, 0, 0, 0, 0, '0.0005', '0.00025', 1, 'Normal'].join(','))
`, { mode: 0o700 })
  await writeFile(leapSecondsPath, '#@ ' + (Math.floor(Date.now() / 1000) + 30 * 86_400 + 2_208_988_800) + '\n3692217600 37\n')
  const path = hosting && await fakeChronyd(directory)
  const probe = createServer().listen(0, '127.0.0.1')
  await once(probe, 'listening')
  const { port } = probe.address()
  probe.close()
  await once(probe, 'close')
  const transferKey = randomBytes(32).toString('base64')

  async function start() {
    const child = spawn(process.execPath, [...(advancing ? ['--require', join(__dirname, 'advancing-clock.cjs')] : []),
      join(__dirname, '../../dist', hosting ? 'hosting.js' : 'main.js')], { stdio: ['ignore', 'pipe', 'pipe', ...(advancing ? ['ipc'] : [])],
      env: { ...env.env, ...(path && { PATH: path }), ...(advancing && { TEST_CLOCK_FILE: clockFile, TEST_CLOCK_OFFSET_MS: String(offsetMs) }), GAMEPLAY_ENABLED: 'true', GAMEPLAY_TRANSFER_KEY: transferKey,
        NODE_ENV: 'test', HOST: '127.0.0.1', PORT: String(port), AWS_REGION: 'eu-central-1',
        API_PUBLIC_URL: env.config.apiPublicUrl, CLIENT_PUBLIC_URL: env.config.clientPublicUrl,
        CORS_ALLOWED_ORIGINS: env.config.clientPublicUrl, MONGODB_URI: env.mongodbUri, MONGODB_DATABASE: env.mongodbDatabase,
        GAMEPLAY_SETTINGS: JSON.stringify({ ...settings, ...overrides, chrony: { ...settings.chrony, chronycPath, leapSecondsPath } }) } })
    let output = '', unsavedMs = 0, savedAt
    for (const stream of [child.stdout, child.stderr]) stream.on('data', data => { output += data })
    const exited = once(child, 'exit')
    env.cleanups.push(async () => {
      // A killed process can leave a transaction open, and MongoDB holds its locks for a minute.
      child.kill('SIGTERM')
      await Promise.race([exited, delay(5000, undefined, { ref: false })])
      child.kill('SIGKILL')
      await exited
    })
    await until(async () => {
      assert.equal(child.exitCode, null, output)
      return fetch(`http://127.0.0.1:${port}/api/v1/health/ready`).then(response => response.ok, () => false)
      // Core first flies everything in orbit through its downtime, which takes a while after days.
    }, 'Core did not become ready', 3000)
    return { child, exited, output: () => output,
      /** Move Core's clock forward while it runs. MongoDB answers in real time, so wait for each due checkpoint
       * instead of letting a slow machine run Core into its lease and staleness limits. */
      async advance(seconds) {
        const heads = env.db.collection('simulation_checkpoint_heads')
        for (let leftMs = seconds * 1000; leftMs > 0;) {
          const advanceMs = Math.min(leftMs, checkpointDueMs - unsavedMs)
          child.send({ advanceMs })
          offsetMs = (await once(child, 'message'))[0].offsetMs
          leftMs -= advanceMs
          unsavedMs += advanceMs
          if (unsavedMs < checkpointDueMs) continue
          savedAt = await until(async () => {
            // Each region saves on its own.
            const now = new Map((await heads.find({}).toArray()).map(({ _id, publishedAt }) => [_id, publishedAt.getTime()]))
            return now.size > 0 && [...now].every(([id, at]) => at !== savedAt?.get(id)) && now
          }, 'Core stopped saving checkpoints: ' + output)
          unsavedMs = 0
        }
      } }
  }
  /** Let time pass while Core is down. */
  const skip = seconds => { offsetMs += seconds * 1000 }
  return { port, start, skip }
}

async function online(t, options = {}) {
  const env = await database(t)
  const { db, cleanups } = env
  const transferKey = randomBytes(32)
  const catalog = await openWorldCatalog(starterWorldPublication)
  const epoch = catalog.requireSource(starterWorldPublication).referenceEpoch
  let offset = 0n
  const began = process.hrtime.bigint()
  const now = () => process.hrtime.bigint() + offset

  async function start() {
    // The fixture stands in for the qualified UTC anchor on the same monotonic timeline.
    const monotonicNs = now()
    const liveTick = ((monotonicNs - began) * 60n / 1_000_000_000n).toString()
    const { simulation, transport: gameplay } = await openOnlineGameplay(db, { transferKey, limits: { ...transport, ...options.transport }, visibility: options.visibility ?? visibility, ...options.world }, (regions, universe) =>
      openCheckpointedSimulation(db, universe, { epoch, liveTick, monotonicNs }, { ...limits, regions: regions.length }, regions, now))
    let closeError
    // Record a refused final checkpoint so that Core still releases its other connections.
    const owner = { ...simulation, close: () => simulation.close().catch(error => { closeError = error }) }
    const app = await createRuntimeApp(env.config, env.env, owner, gameplay)
    let closed
    const close = () => closed ??= app.close().then(() => closeError)
    // Also when it never becomes ready. Otherwise it would keep the whole test run waiting.
    cleanups.push(close)
    await app.listen(0, '127.0.0.1')
    await until(() => gameplay.authority.ready(), 'Core did not become ready', 3000)
    const url = (await app.getUrl()).replace(/^http/, 'ws') + gameplayPath
    return { app, simulation, url, close, connect: token => connect(url, token) }
  }

  /** Advance the shared clock in steps that keep checkpoints fresh. */
  async function elapse(core, seconds) {
    const regions = () => Object.values(core.simulation.metrics())
    for (let left = seconds; left > 0; left -= 20) {
      const step = Math.min(left, 20)
      // Without the ticks, a look before the next pulse of Core would take the time as already passed.
      const due = regions().map(({ tick }) => BigInt(tick) + BigInt(step) * 60n)
      offset += BigInt(step) * 1_000_000_000n
      await until(() => regions().every(({ checkpointAgeMs, lagTicks, tick }, index) =>
        checkpointAgeMs < 5000 && lagTicks === '0' && BigInt(tick) >= due[index]))
    }
  }
  /** Let time pass while Core is down. */
  const skip = seconds => { offset += BigInt(seconds) * 1_000_000_000n }
  return { ...env, transferKey, start, elapse, skip, collection: name => db.collection(name) }
}

/** Leave a stopped database with one checkpoint, as another version of Core would have written it.
 * It can report the newest outcomes as missing, so that recovery applies them again. */
async function rewriteCheckpoint(world, { publication = starterWorldPublication, edit = state => state, missing = 0 }) {
  const { timeline, fence } = await world.collection('simulation_metadata').findOne({ _id: 'universe' })
  const epoch = JSON.parse(timeline)[1]
  const transact = (_fence, action) => world.db.client.withSession(session => session.withTransaction(() => action(session)))
  const store = publication => physicalCheckpointStore(world.db, publication, epoch, transact, 5000)
  const { starter: { regionId } } = (await openStarterCatalog()).world
  const { value: { manifest, state } } = await store(starterWorldPublication).retained(regionId, fence).next()
  await world.collection('simulation_checkpoint_heads').deleteMany({})
  await world.collection('simulation_checkpoint_manifests').deleteMany({})
  const written = store(publication)
  const watermark = String(BigInt(manifest.watermark) - BigInt(missing))
  await written.publish(await written.stage({ regionId, fence, tick: manifest.tick, epoch: manifest.epoch }, watermark, edit(state)))
  return { epoch, tick: manifest.tick, watermark }
}

/** An edit for `rewriteCheckpoint` of the entries that one kind of chunk holds. */
const editEntries = (kind, edit) => chunks => chunks.map(chunk => {
  if (chunk.kind !== kind) return chunk
  const { entries, ...rest } = JSON.parse(Buffer.from(chunk.payload, 'base64').toString())
  edit(entries)
  return { ...chunk, payload: Buffer.from(JSON.stringify({ ...rest, entries })).toString('base64') }
})

/** The full name of each operation. A retry repeats it, also on another connection. */
const operationNames = new Map()

async function connect(url, token, protocol = 'https') {
  const ws = new WebSocket(url, gameplaySubprotocol, { handshakeTimeout: 2500,
    headers: { Origin: origin, Cookie: '__Host-salimon-access=' + token, 'X-Forwarded-Proto': protocol } })
  const messages = []
  let sequence = 0
  ws.on('message', data => messages.push(decodeGameplayMessage(data.toString())))
  ws.on('error', () => {})
  const closed = new Promise(resolve => ws.once('close', resolve))
  const last = () => messages.findLast(message => message.kind === 'snapshot')
  await until(() => last(), 'Gameplay connection was not accepted')
  const named = operationId => {
    if (/^w\d+:/.test(operationId)) return operationId
    if (!operationNames.has(operationId)) operationNames.set(operationId, messages.findLast(({ kind }) => kind === 'window').window + ':' + operationId)
    return operationNames.get(operationId)
  }
  return {
    ws, messages, closed, last, named,
    /** Send one intent and wait for its durable receipt. */
    async ask(intent, operationId = ['enter', 'move', 'walk-to', 'approach', 'read-notebook', 'read-chart', 'follow-marker'].includes(intent.kind) ? undefined : randomUUID(), { exact = false } = {}) {
      const id = String(++sequence)
      ws.send(JSON.stringify({ version: 23, kind: 'command', sequence: id, intent, ...(operationId && { operationId: exact ? operationId : named(operationId) }) }))
      return until(() => messages.find(message => message.kind === 'receipt' && message.sequence === id),
        intent.kind + ' was not acknowledged')
    },
    see: check => until(() => last() && check(last()), 'Expected snapshot was not published'),
  }
}

/** Loot of characters and crashed ships only. An abandoned Scout with its own cargo circles in every world. */
const notInOrbit = { wreckId: { $not: /^wreck:orbital-/ } }

module.exports = { notInOrbit, origin, briefLease, connect, database, editEntries, entryPoint, fakeChronyd, online, rewriteCheckpoint, settings, wholeZone, until, transport }
