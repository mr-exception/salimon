const assert = require('node:assert/strict')
const { randomUUID } = require('node:crypto')
const { once } = require('node:events')
const { connect: connectTcp, createServer } = require('node:net')
const { hashNewPassword } = require('../../dist/auth/password')
const { gameplayPath } = require('../../dist/gameplay-network/protocol')
const { openStarterCatalog } = require('../../dist/world/catalog')
const { gather, machine } = require('./cargo-fixture.cjs')
const { connect, database, entryPoint, rewriteCheckpoint, until } = require('./fixture.cjs')

const password = 'synthetic readiness password'

/** The compiled Core behind its real HTTP sign-in, reached as the trusted ingress would reach it. */
async function deployment(t, overrides, options) {
  const env = await database(t)
  const store = options?.cuttable ? await cuttable(env, env.mongodbUri) : undefined
  const entry = await entryPoint({ ...env, ...(store && { mongodbUri: store.uri }) }, overrides, options)
  const base = `http://127.0.0.1:${entry.port}/api/v1/`
  const url = `ws://127.0.0.1:${entry.port}${gameplayPath}`
  const origin = env.config.clientPublicUrl

  const request = (method, path, { body, headers } = {}) => fetch(base + path, { method,
    headers: { origin, 'x-forwarded-proto': 'https', ...(body && { 'content-type': 'application/json' }), ...headers },
    ...(body && { body: JSON.stringify(body) }) })

  /** An existing player. Registration needs a live CAPTCHA and is covered by the registration tests. */
  async function register(username) {
    const { id } = await env.account(username)
    const passwordHash = await hashNewPassword(password, async () => 'A'.repeat(35) + ':0')
    await env.db.collection('accounts').updateOne({ _id: id }, { $set: { passwordHash, emailVerifiedAt: new Date() } })
    return id
  }
  async function signIn(identifier) {
    const response = await request('POST', 'auth/login', { body: { identifier, password } })
    assert.equal(response.status, 200)
    const cookies = response.headers.getSetCookie()
    assert.ok(cookies.length === 2 && cookies.every(value => /; HttpOnly; Secure; SameSite=Strict/.test(value)))
    const cookie = cookies.map(value => value.split(';')[0]).join('; ')
    const { csrf } = await response.json()
    return { cookie, csrf, token: cookies[0].split(';')[0].split('=')[1],
      call: (method, path, headers = { 'x-csrf-token': csrf }) => request(method, path, { headers: { cookie, ...headers } }) }
  }
  /** Connect as soon as Core admits players again. */
  const join = session => until(async () => connect(url, session.token).catch(() => null), 'Core did not admit the player')
  /** Stop Core with a signal and start it again after some downtime. The browser session of each player outlives it. */
  async function relaunch({ child, exited }, people, signal, downtimeS, edit) {
    child.kill(signal)
    await exited
    await Promise.all(people.map(person => person.client.closed))
    entry.skip(downtimeS)
    if (signal === 'SIGKILL') {
      await env.endAbandonedTransactions()
      // MongoDB's clock did not move, so its lease has to age by the same downtime.
      const { matchedCount } = await env.db.collection('simulation_metadata').updateOne(
        { _id: 'universe', expiresAt: { $lt: new Date(Date.now() + downtimeS * 1000) } }, { $set: { expiresAt: new Date(0) } })
      assert.equal(matchedCount, 1)
    }
    if (edit) await rewriteCheckpoint({ ...env, collection: name => env.db.collection(name) }, { edit })
    const core = await entry.start()
    for (const person of people) person.client = await join(person.session)
    return core
  }
  return { ...env, ...entry, store, url, request, register, signIn, join, relaunch }
}

/** A path to MongoDB that can fail like a network. */
async function cuttable(env, uri) {
  const target = new URL(uri)
  const links = new Set()
  let cut = false
  const server = createServer(socket => {
    if (cut) return void socket.destroy()
    const upstream = connectTcp(Number(target.port), target.hostname)
    for (const [from, to] of [[socket, upstream], [upstream, socket]]) {
      links.add(from)
      from.on('error', () => {}).on('close', () => { links.delete(from); to.destroy() }).pipe(to)
    }
  }).listen(0, '127.0.0.1')
  await once(server, 'listening')
  const via = new URL(uri)
  via.port = String(server.address().port)
  const drop = () => { for (const link of links) link.destroy() }
  // Runs after Core has stopped, because cleanups run in reverse.
  env.cleanups.push(() => { server.close(); drop() })
  return { uri: via.href, cut() { cut = true; drop() }, restore() { cut = false } }
}

const entity = (client, id) => client.last().entities.find(entry => entry.id === id)
const place = entry => entry.position.offsets.map(Number)
const act = (client, action, targetId) => client.ask({ kind: 'interact', action, targetId })

/** Send an intent that Core must accept. */
async function accepted(client, intent, operationId) {
  const answer = await client.ask(intent, operationId)
  assert.equal(answer.status, 'accepted', JSON.stringify([intent, answer]))
  return answer.result
}
/** Walk on a route of Core to a place in a frame. */
async function walk(core, client, frameId, [x, y]) {
  const { status, sequence } = await client.ask({ kind: 'walk-to', frameId, x, y })
  assert.equal(status, 'accepted')
  const ended = () => client.last().self.lastProcessedInputSequence === sequence && ['arrived', 'failed'].includes(client.last().self.route)
  while (!ended()) await core.advance(2)
  assert.equal(client.last().self.route, 'arrived')
}

/** Wait for a checkpoint of everything that a player has seen, so that a kill can only lose what comes later.
 * Core writes a checkpoint first and names it as the newest one after that. Only then does it count.
 * `behindTicks` accepts one from a little earlier. */
async function saved({ db }, core, client, { behindTicks = 0, stepS = 1 } = {}) {
  const { tick } = client.last()
  const newest = async () => {
    const { entries: [{ digest }] } = await db.collection('simulation_checkpoint_heads').findOne({})
    return db.collection('simulation_checkpoint_manifests').findOne({ _id: digest }, { projection: { tick: 1 } })
  }
  const done = async () => BigInt((await newest())?.tick ?? -1) >= BigInt(tick) - BigInt(behindTicks)
  for (let steps = 0; !await done() && steps < 120; steps++) await core.advance(stepS)
  assert.ok(await done(), 'No checkpoint')
}

/** Provision and enter one character. */
async function begin(client) {
  const { status, result } = await client.ask({ kind: 'provision' }, randomUUID())
  assert.equal(status, 'accepted')
  assert.equal((await client.ask({ kind: 'enter' })).result.kind, 'admitted')
  await client.see(({ self }) => self?.characterId === result.runId)
  return result
}

/** Mine what a stabilizer takes, make one and store it. It returns the ID of the new unit. */
async function makeStabilizer(core, { client, runId, shipId }) {
  const { world: { resources } } = await openStarterCatalog(), inside = 'ship:' + shipId, ship = () => client.last().self.ship
  async function ready(check, label, stepS) {
    for (let steps = 0; !check() && steps < 120; steps++) {
      const { tick } = client.last()
      await core.advance(stepS)
      // A slow line would hide that there is enough already, and too much of one thing leaves no room for the other.
      await client.see(seen => BigInt(seen.tick) >= BigInt(tick) + BigInt(stepS * 60 - 30))
    }
    assert.ok(check(), label)
  }
  async function mine(material, count) {
    const from = place(entity(client, runId))
    const [{ id, tangent_xz_meters: [x, z] }] = resources.outcrops.filter(({ id }) => id.endsWith(':' + material))
      .sort((a, b) => Math.hypot(a.tangent_xz_meters[0] - from[0], a.tangent_xz_meters[1] - from[2]) - Math.hypot(b.tangent_xz_meters[0] - from[0], b.tangent_xz_meters[1] - from[2]))
    await walk(core, client, 'planet:starter-s000007', [x + 1.2, z])
    await gather(client, id)
    await ready(() => (client.last().self.cargo.items[material] ?? 0) >= count, material, 1)
    await accepted(client, { kind: 'interact', action: 'stop-gathering', targetId: id })
  }
  // The clock may bring some more of the first material, and light biomass still leaves room for the rest.
  await mine('biomass', 2)
  await mine('mineral', 4)
  await walk(core, client, inside, [0, 4.8])
  await walk(core, client, inside, [1, .9])
  await client.see(ship)
  await accepted(client, machine(client, 'start-job', { machine: 'bench', recipeId: 'stabilizer:basic' }))
  await ready(() => ship().bench.output, 'No stabilizer', 5)
  await accepted(client, machine(client, 'claim-output', { machine: 'bench', jobId: ship().bench.output.jobId }))
  await walk(core, client, inside, [.7, 4.25])
  await client.see(({ self }) => self.storage && self.cargo.gear?.some(({ definitionId }) => definitionId === 'stabilizer:basic'))
  const { cargo, storage: [{ id: containerId, revision: storedRevision }] } = client.last().self
  const gearId = cargo.gear.find(({ definitionId }) => definitionId === 'stabilizer:basic').id
  await accepted(client, { kind: 'move-gear', containerId, direction: 'store', gearId, carriedRevision: cargo.revision, storedRevision })
  return gearId
}

module.exports = { accepted, act, begin, deployment, entity, makeStabilizer, place, saved, walk }
