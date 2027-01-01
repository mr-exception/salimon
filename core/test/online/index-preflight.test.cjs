const assert = require('node:assert/strict')
const { spawn } = require('node:child_process')
const { randomBytes } = require('node:crypto')
const { once } = require('node:events')
const { mkdtemp, rm } = require('node:fs/promises')
const { connect: connectTcp, createServer } = require('node:net')
const { tmpdir } = require('node:os')
const { join } = require('node:path')
const { test } = require('node:test')
const { MongoClient } = require('mongodb')
const { database, entryPoint, fakeChronyd, settings, until } = require('./fixture.cjs')

const parse = output => output.split('\n').filter(line => line.startsWith('{')).map(line => JSON.parse(line))
const names = records => records.map(({ event, stage }) => stage ? `${event} ${stage}` : event)

/** A database of an earlier version: it holds an account, but lacks one index of accounts and one of characters. */
async function outdated(t) {
  const env = await database(t)
  await env.account('Veteran')
  const client = new MongoClient(env.mongodbUri)
  env.cleanups.push(() => client.close())
  const db = client.db(env.mongodbDatabase)
  await db.collection('accounts').dropIndex('v7_unverified_expiry')
  await db.collection('characters').dropIndex('v1_run_history')
  const indexes = async name => (await db.collection(name).listIndexes().toArray()).map(index => index.name)
  return { env, db, indexes }
}

/** The entry point of the image with gameplay on, for starts that end before Core. */
async function host(env, overrides = {}) {
  const directory = await mkdtemp(join(tmpdir(), 'salimon-hosting-'))
  env.cleanups.push(() => rm(directory, { recursive: true, force: true }))
  const child = spawn(process.execPath, [join(__dirname, '../../dist/hosting.js')], { stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...env.env, PATH: await fakeChronyd(directory), NODE_ENV: 'test', MONGODB_URI: env.mongodbUri, MONGODB_DATABASE: env.mongodbDatabase, GAMEPLAY_ENABLED: 'true',
      GAMEPLAY_TRANSFER_KEY: randomBytes(32).toString('base64'), GAMEPLAY_SETTINGS: JSON.stringify(settings), AUTO_MIGRATE_INDEXES: 'true', ...overrides } })
  let output = ''
  for (const stream of [child.stdout, child.stderr]) stream.on('data', data => { output += data })
  const closed = once(child, 'close')
  env.cleanups.push(async () => { child.kill('SIGKILL'); await closed })
  return { child, closed, output: () => output }
}

/** Passes everything on to MongoDB until `intercept` takes a client's connection over. */
async function proxy(env, intercept) {
  const target = new URL(env.mongodbUri)
  const port = Number(target.port || 27017), host = target.hostname.replace(/[[\]]/g, '')
  const sockets = new Set()
  const server = createServer(client => {
    const upstream = connectTcp(port, host)
    for (const socket of [client, upstream]) {
      sockets.add(socket)
      socket.on('error', () => undefined)
      socket.on('close', () => { client.destroy(); upstream.destroy() })
    }
    upstream.pipe(client)
    client.on('data', data => { if (!intercept(data, client)) upstream.write(data) })
  }).listen(0, '127.0.0.1')
  await once(server, 'listening')
  env.cleanups.push(() => { for (const socket of sockets) socket.destroy(); server.close() })
  target.host = `127.0.0.1:${server.address().port}`
  return target.href
}

test('an earlier database gets its missing indexes before the clock daemon and the game start', { timeout: 60_000 }, async t => {
  const { env, db, indexes } = await outdated(t)
  const accounts = await db.collection('accounts').find().toArray()
  assert.equal(accounts.length, 1)

  // Without the opt-in Core still refuses, and nobody changes the database.
  const { start: refused } = await entryPoint(env, undefined, { hosting: true })
  await assert.rejects(refused(), error => /core\.index_migration_skipped/.test(error.message) &&
    /"core\.startup_failed".*"database_schema_outdated".*v7_unverified_expiry in accounts/.test(error.message))
  assert.ok(!(await indexes('accounts')).includes('v7_unverified_expiry'))
  // Its claim on the world ended with it, or the next start would wait for that.
  await until(async () => !(await db.collection('simulation_metadata').findOne({ _id: 'universe' }))?.owner, 'The refused Core kept the world')

  const { start } = await entryPoint({ ...env, env: { ...env.env, AUTO_MIGRATE_INDEXES: 'true' } }, undefined, { hosting: true })
  const first = await start()
  const records = parse(first.output()).sort((a, b) => a.time < b.time ? -1 : a.time > b.time ? 1 : 0)
  assert.deepEqual(names(records).slice(0, 9), ['core.index_migration_started accounts', 'core.index_migration_completed accounts',
    'core.index_migration_started characters', 'core.index_migration_completed characters',
    'core.index_migration_started admin', 'core.index_migration_completed admin',
    'core.index_migration_started universe', 'core.index_migration_completed universe', 'fake.chronyd_started'])
  assert.ok(names(records).includes('core.listening'))
  assert.ok((await indexes('accounts')).includes('v7_unverified_expiry'))
  assert.ok((await indexes('characters')).includes('v1_run_history'))
  first.child.kill('SIGTERM')
  assert.deepEqual(await first.exited, [0, null])

  // MongoDB counts the use of an index from when it was built.
  const built = async () => {
    const result = {}
    for (const name of ['accounts', 'sessions', 'characters', 'spawn_bindings', 'transfer_invitations']) {
      for (const index of await db.collection(name).aggregate([{ $indexStats: {} }]).toArray()) result[`${name}.${index.name}`] = [index.spec, index.accesses.since]
    }
    return result
  }
  const before = await built()
  const second = await start()
  assert.deepEqual(await built(), before)
  assert.deepEqual(await db.collection('accounts').find().toArray(), accounts)
  second.child.kill('SIGTERM')
  assert.deepEqual(await second.exited, [0, null])
})

test('an index that cannot be added stops the start, names itself and stays as it was', { timeout: 60_000 }, async t => {
  const { env, db } = await outdated(t)
  const accounts = db.collection('accounts'), characters = db.collection('characters')
  const definitions = async () => [await accounts.listIndexes().toArray(), await characters.listIndexes().toArray()]
  async function fails(category, stage, collection, index) {
    const before = await definitions()
    const { closed, output } = await host(env)
    assert.deepEqual(await closed, [1, null])
    const records = parse(output()), last = records.at(-1)
    assert.deepEqual([last.event, last.category, last.stage, last.attempt, last.collection, last.index],
      ['core.index_migration_failed', category, stage, 1, collection, index], output())
    assert.doesNotMatch(output(), new RegExp(['fake', 'core\\.startup', 'core\\.listening', 'mongodb:', env.mongodbDatabase, 'twice'].join('|')))
    assert.deepEqual((await definitions()).map((list, i) => list.slice(0, before[i].length)), before)
  }
  await accounts.createIndex({ emailVerifiedAt: 1 }, { name: 'v7_unverified_expiry' })
  await fails('database_index_conflict', 'accounts', 'accounts', 'v7_unverified_expiry')
  await accounts.dropIndex('v7_unverified_expiry')
  await accounts.createIndex({ emailVerifiedAt: 1, verificationDeadline: 1 }, { name: 'made_by_hand' })
  await fails('database_index_conflict', 'accounts', 'accounts', 'v7_unverified_expiry')
  await accounts.dropIndex('made_by_hand')

  await characters.dropIndex('v1_living_account')
  await characters.insertMany(['a', 'b'].map(_id => ({ _id, accountId: 'twice', version: 1, status: 'alive' })))
  await fails('duplicate_key', 'characters', 'characters', 'v1_living_account')
  assert.equal(await characters.countDocuments({ accountId: 'twice' }), 2)
})

test('an invalid opt-in starts nothing', async t => {
  const env = await database(t)
  const { closed, output } = await host(env, { AUTO_MIGRATE_INDEXES: 'yes' })
  assert.deepEqual(await closed, [1, null])
  assert.deepEqual(parse(output()).map(({ event, variable }) => [event, variable]),
    [['core.invalid_configuration', 'AUTO_MIGRATE_INDEXES'], ['core.process_ended', undefined]])
})

test('a connection that is lost during the migration is tried again', { timeout: 30_000 }, async t => {
  const { env, indexes } = await outdated(t)
  let lost = 0
  const uri = await proxy(env, (data, client) => data.includes('createIndexes') && lost++ === 0 && client.destroy())
  const { child, closed, output } = await host(env, { MONGODB_URI: uri })
  await until(() => output().includes('fake.chronyd_started'), 'The migration did not recover', 2000)
  child.kill('SIGTERM')
  assert.deepEqual(await closed, [0, null])
  assert.ok((await indexes('accounts')).includes('v7_unverified_expiry'))
  assert.ok((await indexes('characters')).includes('v1_run_history'))
})

test('a stop ends the wait for an unavailable database and a command without an answer', { timeout: 30_000 }, async t => {
  const { env, indexes } = await outdated(t)
  const closedPort = createServer().listen(0, '127.0.0.1')
  await once(closedPort, 'listening')
  const { port } = closedPort.address()
  closedPort.close()
  await once(closedPort, 'close')
  let held = false
  const silent = await proxy(env, data => { held ||= data.includes('createIndexes'); return held })
  for (const [uri, reached] of [
    [`mongodb://127.0.0.1:${port}/?replicaSet=rs0&directConnection=true`, output => output.includes('core.index_migration_retry')],
    [silent, () => held],
  ]) {
    const { child, closed, output } = await host(env, { MONGODB_URI: uri })
    await until(() => reached(output()), 'The migration did not start', 1000)
    const stoppedAt = performance.now()
    child.kill('SIGTERM')
    assert.deepEqual(await closed, [0, null], output())
    assert.ok(performance.now() - stoppedAt < 5000)
    assert.doesNotMatch(output(), /core\.index_migration_failed|fake|core\.startup/)
  }
  assert.ok(!(await indexes('accounts')).includes('v7_unverified_expiry'))
})
