const assert = require('node:assert/strict')
const { openStarterCatalog } = require('../../dist/world/catalog')

const biomass = 'starter-s000007:west:biomass', mineral = 'starter-s000007:west:mineral'
const run = (world, runId) => world.db.collection('characters').findOne({ _id: runId })
const act = (client, action, targetId) => client.ask({ kind: 'interact', action, targetId })
const removed = async (world, id) => (await world.db.collection('world_outcrop_depletion').findOne({ outcropId: id }))?.removedGrams ?? 0

async function newCharacter(core, account) {
  const client = await core.connect(await account.login())
  const { result } = await client.ask({ kind: 'provision' })
  return { client, account, ...result }
}

const tool = { 'gathering-tool': 1 }
/** Skip the walk and earlier work: set a character's place and load before it enters. It has had its first tool, and may have lost it. */
async function prepare(world, { runId }, frame, items = {}) {
  const { frame: landing } = await run(world, runId)
  await world.db.collection('characters').updateOne({ _id: runId },
    { $set: { frame: { ...landing, ...frame }, 'carried.inventory.items': items, 'carried.toolIssued': true } })
}
async function beside(id, metres) {
  const { source, world } = await openStarterCatalog()
  const [x, z] = world.resources.outcrops.find(outcrop => outcrop.id === id).tangent_xz_meters
  return { position: source.terrain.surfacePointM([x + metres, z]) }
}
/** A place in a Scout's cargo bay, within reach of its storage. */
const inBay = (shipId, z = 4.25) => ({ kind: 'ship-local', supportId: shipId, position: [.7, 0, z] })

/** Walk on a route of Core and tell how it ended. A late snapshot can still show the end of the walk before this one. */
async function walkRoute(client, frameId, [x, y]) {
  const { status, sequence } = await client.ask({ kind: 'walk-to', frameId, x, y })
  assert.equal(status, 'accepted')
  await client.see(({ self }) => self?.lastProcessedInputSequence === sequence && ['arrived', 'failed'].includes(self.route))
  return client.last().self.route
}

async function gather(client, id) {
  assert.equal((await act(client, 'equip-tool', 'gathering-tool')).status, 'accepted')
  assert.equal((await act(client, 'gather', id)).status, 'accepted')
}

/** A transfer against the contents that this client currently sees. */
function move(client, direction, count = 1, itemId = 'mineral') {
  const { cargo, storage: [{ id, revision }] } = client.last().self
  return { kind: 'move-items', containerId: id, direction, itemId, count, carriedRevision: cargo.revision, storedRevision: revision }
}

/** A place beside one of a Scout's machines. */
const machinePlaces = { core: [.9, 0, 1.8], fabricator: [-.6, 0, 3.9],
  /** Also within reach of the Core. */
  bench: [1, 0, .9],
  /** Beside the locker mount, outside its footprint. */
  locker: [-1.3, 0, -1.5] }
const atMachine = (shipId, machine) => ({ kind: 'ship-local', supportId: shipId, position: machinePlaces[machine] })

/** A machine request against the load and ship that this client currently sees. */
function machine(client, kind, values) {
  const { cargo, ship } = client.last().self
  return { kind, ...values, carriedRevision: cargo.revision, shipRevision: ship.revision }
}

/** What the Core started with and has converted, less paid work and what is left, went to ship systems and the scanner. */
const startJ = 45_000_000_000, itemJ = { mineral: 500_000_000, biomass: 1_000_000_000 }, reserveJ = 3_000_000_000
const systemsJ = ({ self: { ship } }, gainedJ = 0) => startJ + gainedJ - ship.chargeJ
/** For every live tick between two snapshots, ship systems draw 5 kW and the scanner 300 W. Its pulses take 1 kJ each. */
const drawnBetween = (before, after) => {
  const [from, to] = [before, after].map(({ tick }) => Number(tick))
  return (to - from) * 5300 / 60 + 1000 * (Math.floor(to / 300) - Math.floor(from / 300))
}

module.exports = { act, atMachine, beside, biomass, drawnBetween, gather, inBay, itemJ, machine, mineral, move, newCharacter, prepare, removed, reserveJ, run, systemsJ, tool, walkRoute }
