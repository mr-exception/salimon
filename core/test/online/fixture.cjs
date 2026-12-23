const assert = require('node:assert/strict')
const { generateKeyPairSync, randomBytes, randomUUID } = require('node:crypto')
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
const { openWorldCatalog, starterWorldPublication } = require('../../dist/world/catalog')
const { localAuthMongoUri, requireLocalReplicaPrimary } = require('../local-auth-mongo.cjs')

const origin = 'https://client.example.test'
const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048,
  publicKeyEncoding: { type: 'spki', format: 'pem' }, privateKeyEncoding: { type: 'pkcs8', format: 'pem' } })
const transport = { connections: 8, handshakeMs: 2000, revalidateMs: 50, ownerRequestMs: 5000, inboundBytes: 1024,
  queuedCommands: 4, commandsPerSecond: 100, outboundBytes: 65_536 }
const limits = { pulseMs: 5, leaseMs: 90_000, heartbeatMs: 45_000, ioTimeoutMs: 5000, clockGapMs: 40_000,
  regions: 1, catchUpSteps: 10_000, tickDebt: 100_000, queuedCommands: 8, pendingEffects: 8, snapshotEveryTicks: 2 }

async function until(check, message = 'Online world did not settle') {
  for (let attempt = 0; attempt < 500; attempt++) {
    const result = await check()
    if (result) return result
    await delay(10)
  }
  assert.fail(message)
}

/** Disposable database, real B1 sessions and environment for the compiled Core composition. */
async function database(t) {
  const mongodbUri = localAuthMongoUri()
  const mongodbDatabase = 'salimon_online_test_' + randomUUID().replaceAll('-', '')
  const client = new MongoClient(mongodbUri)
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

  async function account(username) {
    const { id } = await repository.transaction(session => repository.insertAccount({
      username, email: username + '@example.test', termsVersion: 'terms', privacyVersion: 'privacy',
    }, session))
    const identity = await repository.models.identities.create({ accountId: id, issuer: 'https://issuer.example.test',
      subject: username, createdAt: new Date() })
    return { id, login: async () => (await auth.issueFederated(id, identity.id)).access }
  }
  return { db, config, env, mongodbUri, mongodbDatabase, auth, account, cleanups }
}

async function online(t) {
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
    const { simulation, transport: gameplay } = await openOnlineGameplay(db, { transferKey, limits: transport }, region =>
      openCheckpointedSimulation(db, starterWorldPublication, { epoch, liveTick, monotonicNs }, limits, [region], now))
    let closeError
    // Record a refused final checkpoint so that Core still releases its other connections.
    const owner = { ...simulation, close: () => simulation.close().catch(error => { closeError = error }) }
    const app = await createRuntimeApp(env.config, env.env, owner, gameplay)
    await app.listen(0, '127.0.0.1')
    await until(() => gameplay.authority.ready())
    const url = (await app.getUrl()).replace(/^http/, 'ws') + gameplayPath
    let closed
    const core = { app, simulation, url, close: () => closed ??= app.close().then(() => closeError), connect: token => connect(url, token) }
    cleanups.push(core.close)
    return core
  }

  /** Advance the shared clock in steps that keep checkpoints fresh. */
  async function elapse(core, seconds) {
    const metrics = () => Object.values(core.simulation.metrics())[0]
    for (let left = seconds; left > 0; left -= 20) {
      offset += BigInt(Math.min(left, 20)) * 1_000_000_000n
      await until(() => metrics().checkpointAgeMs < 5000 && metrics().lagTicks === '0')
    }
  }
  return { ...env, start, elapse, collection: name => db.collection(name) }
}

async function connect(url, token) {
  const ws = new WebSocket(url, gameplaySubprotocol, { handshakeTimeout: 2500,
    headers: { Origin: origin, Cookie: '__Host-salimon-access=' + token, 'X-Forwarded-Proto': 'https' } })
  const messages = []
  let sequence = 0
  ws.on('message', data => messages.push(decodeGameplayMessage(data.toString())))
  ws.on('error', () => {})
  const closed = new Promise(resolve => ws.once('close', resolve))
  const last = () => messages.findLast(message => message.kind === 'snapshot')
  await until(() => last(), 'Gameplay connection was not accepted')
  return {
    ws, messages, closed, last,
    /** Send one intent and wait for its durable receipt. */
    async ask(intent, operationId = ['enter', 'move', 'walk-to'].includes(intent.kind) ? undefined : randomUUID()) {
      const id = String(++sequence)
      ws.send(JSON.stringify({ version: 1, kind: 'command', sequence: id, intent, ...(operationId && { operationId }) }))
      return until(() => messages.find(message => message.kind === 'receipt' && message.sequence === id),
        intent.kind + ' was not acknowledged')
    },
    see: check => until(() => last() && check(last()), 'Expected snapshot was not published'),
  }
}

module.exports = { connect, database, online, until, limits, transport }
