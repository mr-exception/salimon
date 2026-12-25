const assert = require('node:assert/strict')
const { randomUUID } = require('node:crypto')
const { test } = require('node:test')
const { setTimeout: delay } = require('node:timers/promises')
const { openStarterField } = require('../../dist/exploration/starter-field')
const { gameplayPath } = require('../../dist/gameplay-network/protocol')
const { openStarterCatalog } = require('../../dist/world/catalog')
const { beside, mineral, newCharacter, prepare, run } = require('./cargo-fixture.cjs')
const { briefLease, connect, database, entryPoint, online, settings, until } = require('./fixture.cjs')

const options = { timeout: 60_000 }, kit = 'field-marker-kit:v1'
async function enter(...people) {
  for (const { client } of people) assert.equal((await client.ask({ kind: 'enter' })).status, 'accepted')
  for (const { client } of people) await client.see(({ self }) => self?.notebook)
}
/** What the browser does with the position that it shows for the player's own character. */
async function placeId({ client, runId }) {
  const catalog = await openStarterCatalog(), { source, world } = catalog
  const { position: { offsets } } = client.last().entities.find(({ id }) => id === runId)
  return openStarterField(catalog).placeId({ kind: 'planet-fixed', regionId: world.starter.regionId, supportId: source.arrival.bodyId, position: offsets.map(Number) })
}
async function deployment(person, name = '') {
  return { kind: 'deploy-marker', name, placeId: await placeId(person), carriedRevision: person.client.last().self.cargo.revision }
}
const read = async ({ client }, section, from = 0) => (await client.ask({ kind: 'read-notebook', section, from })).result
const kits = async (world, { runId }) => (await run(world, runId)).carried.inventory.items[kit] ?? 0
const markers = client => client.last().entities.filter(({ marker }) => marker)

test('notes stay private, name only what is in reach and are read in pages', options, async t => {
  const world = await online(t)
  const core = await world.start()
  const writer = await newCharacter(core, await world.account('Writer')), other = await newCharacter(core, await world.account('Other'))
  await prepare(world, writer, await beside(mineral, 1))
  await enter(writer, other)
  const { client } = writer
  const mark = (landmarkId, name = '', note = '') => client.ask({ kind: 'record-mark', name, note, landmarkId })
  const spot = await mark(null, 'Camp', 'Cold at night')
  assert.deepEqual([spot.result.mark.name, spot.result.mark.note, spot.result.mark.provenance, spot.result.revision], ['Camp', 'Cold at night', 'user-note', '1'])
  assert.equal((await mark(mineral)).result.mark.name, 'Mineral outcrop')
  // The same feature again keeps its one mark.
  assert.equal((await mark(mineral, 'Rich vein')).result.revision, '3')
  assert.equal((await mark('starter-s000007:east:mineral')).status, 'rejected')
  assert.equal((await mark('nothing')).status, 'rejected')
  await client.see(({ self }) => self.notebook.marks === '3' && self.notebook.visits === '1')
  const page = await read(writer, 'marks')
  assert.deepEqual([page.revision, page.total, page.entries.map(({ name }) => name).sort()], ['3', 2, ['Camp', 'Rich vein']])
  assert.equal((await read(writer, 'visits')).entries.length, 1)

  const theirs = await read(other, 'marks')
  assert.deepEqual([theirs.total, theirs.entries], [0, []])
  assert.equal(JSON.stringify(other.client.messages).includes('Camp'), false)

  assert.equal((await client.ask({ kind: 'read-notebook', section: 'marks', from: 500 })).result.entries.length, 0)
  await client.ask({ kind: 'leave' })
  assert.equal((await client.ask({ kind: 'read-notebook', section: 'marks', from: 0 })).status, 'rejected')
  assert.equal((await client.ask({ kind: 'record-mark', name: '', note: '', landmarkId: null })).status, 'rejected')
})

test('a full notebook arrives in pages of one revision', options, async t => {
  const world = await online(t)
  let core = await world.start()
  const writer = await newCharacter(core, await world.account('Writer'))
  await enter(writer)
  assert.equal((await writer.client.ask({ kind: 'record-mark', name: '', note: '', landmarkId: null })).status, 'accepted')
  assert.equal(await core.close(), undefined)
  const journals = world.collection('field_journals'), row = await journals.findOne({ _id: writer.runId })
  const [mark] = row.marks.entries
  const entries = Array.from({ length: 256 }, (_, index) => ({ ...mark, id: 'mark:v1:' + String(index).padStart(3, '0'), name: '名'.repeat(48), note: '注'.repeat(160) }))
  await journals.updateOne({ _id: writer.runId }, { $set: { 'marks.entries': entries } })
  core = await world.start()
  writer.client = await core.connect(await writer.account.login())
  await enter(writer)
  const pages = []
  for (let from = 0; from < 256; from += 32) pages.push(await read(writer, 'marks', from))
  assert.deepEqual(pages.flatMap(page => page.entries), entries)
  assert.equal(new Set(pages.map(({ revision }) => revision)).size, 1)
  // Another mark does not fit.
  assert.equal((await writer.client.ask({ kind: 'record-mark', name: '', note: '', landmarkId: null })).status, 'rejected')
  assert.equal((await read(writer, 'marks')).revision, '1')
})

test('a deployed marker is there for everyone, but only its character names it and finds the way to it', options, async t => {
  const world = await online(t)
  let core = await world.start()
  const owner = await newCharacter(core, await world.account('Owner')), passer = await newCharacter(core, await world.account('Passer'))
  await prepare(world, owner, await beside(mineral, 1), { [kit]: 2 })
  await prepare(world, passer, await beside(mineral, 3), { [kit]: 1 })
  await enter(owner, passer)
  const { client } = owner
  const operation = randomUUID(), wanted = await deployment(owner, 'North camp')
  assert.equal((await client.ask({ ...wanted, placeId: '0'.repeat(16) })).status, 'rejected')
  assert.equal((await client.ask({ ...wanted, carriedRevision: '9' })).status, 'rejected')
  assert.equal(await kits(world, owner), 2)
  const deployed = await client.ask(wanted, operation)
  assert.deepEqual([deployed.status, deployed.result.name, deployed.result.carriedRevision], ['accepted', 'North camp', '1'])
  assert.deepEqual((await client.ask(wanted, operation)).result, deployed.result)
  assert.equal((await client.ask({ ...wanted, carriedRevision: '1' })).status, 'rejected')
  assert.equal(await kits(world, owner), 1)
  const { markerId } = deployed.result

  // Others see a marker without a name or an owner, and gain nothing from its identity.
  await passer.client.see(() => markers(passer.client).length)
  const [seen] = markers(passer.client)
  assert.deepEqual(Object.keys(seen).sort(), ['id', 'kind', 'marker', 'position', 'revision'])
  assert.equal(seen.id, markerId)
  assert.equal((await passer.client.ask({ kind: 'rename-marker', markerId, name: 'Mine', markerRevision: '0' })).status, 'rejected')
  assert.equal((await passer.client.ask({ kind: 'follow-marker', markerId })).status, 'rejected')
  assert.equal((await read(passer, 'markers')).total, 0)
  assert.equal(JSON.stringify(passer.client.messages).includes('North camp'), false)

  await client.ask({ kind: 'rename-marker', markerId, name: 'Base', markerRevision: '0' })
  await client.see(({ self }) => self.notebook.markers === '2')
  assert.deepEqual((await read(owner, 'markers')).entries.map(({ id, name, revision }) => [id, name, revision]), [[markerId, 'Base', '1']])
  assert.equal((await client.ask({ kind: 'follow-marker', markerId })).status, 'accepted')
  await client.ask({ kind: 'move', x: 1, y: 0 })
  await client.see(({ self }) => self.guidance?.distanceM > 1)
  await client.ask({ kind: 'move', x: 0, y: 0 })
  assert.ok(client.last().self.guidance.direction[0] < -.99)
  await client.ask({ kind: 'follow-marker', markerId: null })
  await client.see(({ self }) => !self.guidance)

  // It stays after a restart and after its character has left.
  assert.equal(await core.close(), undefined)
  core = await world.start()
  owner.client = await core.connect(await owner.account.login())
  passer.client = await core.connect(await passer.account.login())
  await enter(owner, passer)
  assert.equal(markers(owner.client).length, 1)
  assert.equal(owner.client.last().self.guidance, undefined)
  assert.equal((await owner.client.ask({ kind: 'follow-marker', markerId })).status, 'accepted')
  await owner.client.ask({ kind: 'leave' })
  await owner.client.see(({ self }) => !self)
  await passer.client.see(({ entities }) => !entities.some(({ id }) => id === owner.runId))
  assert.equal(markers(passer.client).length, 1)
  assert.equal(core.simulation.ready(), true)
})

test('nobody marks or deploys from a pod, and there is no way shown from there', options, async t => {
  const world = await online(t)
  const core = await world.start()
  const owner = await newCharacter(core, await world.account('Owner'))
  await prepare(world, owner, await beside(mineral, 1), { [kit]: 1 })
  await enter(owner)
  const { result: { markerId } } = await owner.client.ask(await deployment(owner))
  await owner.client.see(({ self }) => self.notebook.markers === '1')
  await owner.client.ask({ kind: 'follow-marker', markerId })
  await owner.client.see(({ self }) => self.guidance?.distanceM < .1)
  // It wakes up in its pod, with a kit again.
  await owner.client.ask({ kind: 'leave' })
  await owner.client.see(({ self }) => !self)
  await world.collection('characters').updateOne({ _id: owner.runId }, { $set: { 'carried.inventory.items': { [kit]: 1 } } })
  await enter(owner)
  assert.equal((await owner.client.ask({ kind: 'record-mark', name: '', note: '', landmarkId: null })).status, 'rejected')
  assert.equal((await owner.client.ask({ kind: 'deploy-marker', name: '', placeId: markerId.slice('marker:'.length), carriedRevision: owner.client.last().self.cargo.revision })).status, 'rejected')
  await owner.client.ask({ kind: 'follow-marker', markerId })
  // Snapshots from before it left can still arrive.
  assert.deepEqual(await owner.client.see(({ self }) => self.guidance?.unavailable && self.guidance), { markerId, unavailable: true })
  assert.equal(await kits(world, owner), 1)
})

test('killing Core while a marker is deployed never loses or repeats a kit or a marker', { timeout: 120_000 }, async t => {
  const env = await database(t)
  const { port, start } = await entryPoint(env, { simulation: { ...settings.simulation, ...briefLease } })
  const core = { connect: token => connect(`ws://127.0.0.1:${port}${gameplayPath}`, token) }
  let process = await start()
  const owner = await newCharacter(core, await env.account('Owner'))
  await prepare(env, owner, await beside(mineral, 1), { [kit]: 3 })
  const placed = () => env.db.collection('field_markers').countDocuments()
  let deployed = 0
  /** Go to a spot without a marker. */
  async function walkOn({ client, runId }) {
    const at = ({ entities }) => Number(entities.find(({ id }) => id === runId).position.offsets[0])
    const beyond = Math.max(at(client.last()), ...markers(client).map(({ position }) => Number(position.offsets[0]))) + .5
    await client.ask({ kind: 'move', x: 1, y: 0 })
    await client.see(snapshot => at(snapshot) > beyond)
    await client.ask({ kind: 'move', x: 0, y: 0 })
    const { tick } = client.last()
    await client.see(snapshot => BigInt(snapshot.tick) > BigInt(tick) + 10n)
  }
  await enter(owner)
  for (const moment of ['sent', 'settling', 'committed']) {
    await walkOn(owner)
    const { client } = owner
    let intent = await deployment(owner), operationId = randomUUID()
    void client.ask(intent, operationId).catch(() => {})
    if (moment === 'settling') await delay(15)
    if (moment === 'committed') await until(async () => await placed() > deployed)
    assert.ok(process.child.kill('SIGKILL'))
    await process.exited
    await client.closed
    await env.endAbandonedTransactions()
    await until(async () => (await env.db.collection('simulation_metadata').findOne({ _id: 'universe' })).expiresAt < new Date())
    process = await start()
    assert.equal(await kits(env, owner) + await placed(), 3)
    owner.client = await until(async () => core.connect(await owner.account.login()).catch(() => null))
    await enter(owner)
    const committed = await placed() > deployed
    let answer = await owner.client.ask(intent, operationId)
    // A crash also takes back the last steps, so an uncommitted request can name a spot that is no longer the character's.
    if (!committed && answer.status === 'rejected') {
      await walkOn(owner)
      answer = await owner.client.ask(intent = await deployment(owner), operationId = randomUUID())
    }
    assert.equal(answer.status, 'accepted')
    assert.deepEqual((await owner.client.ask(intent, operationId)).result, answer.result)
    deployed++
    assert.deepEqual([await kits(env, owner), await placed()], [3 - deployed, deployed])
  }
})
