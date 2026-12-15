import assert from 'node:assert/strict'
import { test } from 'node:test'
import { ItemCatalog } from './itemInventory/ledger.ts'
import { coreFuelMass, decodeCoreFuelQueue, emptyCoreFuelQueue, generateCoreFuel, loadCoreFuel, takeWaitingCoreFuel, transferCoreFuel, validateCoreFuelQueue } from './coreFuelQueue.ts'

const catalog = new ItemCatalog([
  { id: 'a', unitGrams: 100, stackLimit: 4, unique: false, yieldJoules: 2 },
  { id: 'b', unitGrams: 200, stackLimit: 4, unique: false, yieldJoules: 3 },
  { id: 'c', unitGrams: 300, stackLimit: 4, unique: false, yieldJoules: 3 },
  { id: 'inert', unitGrams: 100, stackLimit: 4, unique: false },
])

test('five unstacked positions include active fuel and only waiting positions are removable', () => {
  const full = ['c', 'b', 'a', 'a', 'b'].reduce((queue, id, slot) => loadCoreFuel(catalog, queue, slot, id), emptyCoreFuelQueue())
  assert.throws(() => loadCoreFuel(catalog, full, 3, 'a'), /occupied/)
  assert.throws(() => loadCoreFuel(catalog, full, 5, 'a'), /invalid/)
  assert.throws(() => loadCoreFuel(catalog, emptyCoreFuelQueue(), 0, 'inert'), /eligible/)
  const started = generateCoreFuel(catalog, full, 1, 300n)
  assert.equal(started.generatedJ60, 1n)
  assert.equal(started.queue[1]?.generatedJ60, 1n)
  assert.throws(() => takeWaitingCoreFuel(catalog, started.queue, 1), /waiting/)
  const removed = takeWaitingCoreFuel(catalog, started.queue, 4)
  assert.equal(removed.itemId, 'b')
  assert.deepEqual(coreFuelMass(catalog, removed.queue), { waitingGrams: 500n, activeInputGrams: 200n })
})

test('partial conversion survives a restart, pauses at full reserve and never preempts active fuel', () => {
  const queue = loadCoreFuel(catalog, emptyCoreFuelQueue(), 4, 'a')
  const started = generateCoreFuel(catalog, queue, 1000, 11n)
  const armed = loadCoreFuel(catalog, started.queue, 0, 'b')
  const saved = JSON.stringify(armed, (_key, value) => typeof value === 'bigint' ? value.toString() : value)
  const restored = decodeCoreFuelQueue(catalog, JSON.parse(saved))
  assert.deepEqual(restored, armed)
  const paused = generateCoreFuel(catalog, restored, 1000, 0n)
  assert.deepEqual(paused.queue, restored)
  assert.equal(paused.generatedJ60, 0n)
  const continued = generateCoreFuel(catalog, paused.queue, 200, 200n)
  assert.deepEqual(continued.completed, ['a'])
  assert.equal(continued.queue[0]?.generatedJ60, 91n)
  assert.equal(continued.generatedJ60, 200n)
  const ended = generateCoreFuel(catalog, continued.queue, 1000, 1000n)
  assert.equal(ended.generatedJ60 + continued.generatedJ60 + started.generatedJ60, 300n)
  assert.deepEqual(ended.completed, ['b'])
  assert.deepEqual(ended.queue, emptyCoreFuelQueue())
  assert.deepEqual(coreFuelMass(catalog, ended.queue), { waitingGrams: 0n, activeInputGrams: 0n })
})

test('invalid progress and multiple active positions are rejected', () => {
  const queue = emptyCoreFuelQueue()
  assert.throws(() => decodeCoreFuelQueue(catalog, [{ itemId: 'a', generatedJ60: '01' }, ...queue.slice(1)]), /snapshot/)
  assert.throws(() => validateCoreFuelQueue(catalog, [{ itemId: 'a', generatedJ60: 120n }, ...queue.slice(1)]), /progress/)
  assert.throws(() => validateCoreFuelQueue(catalog, [{ itemId: 'a', generatedJ60: 1n }, { itemId: 'b', generatedJ60: 1n }, ...queue.slice(2)]), /Multiple/)
})


test('revision and carry admission keep both sides of rejected fuel transfers intact', () => {
  const items = { a: { gramsPerItem: 100, stackSize: 4 } }
  const carried = { capacityGrams: 100, capacitySlots: 1, quantities: {}, items: { a: 1 } }
  const empty = emptyCoreFuelQueue()
  assert.throws(() => transferCoreFuel(catalog, empty, carried, 1, { kind: 'load', itemId: 'a', slot: 0, revision: 0 }, {}, items), /Stale/)
  const loaded = transferCoreFuel(catalog, empty, carried, 1, { kind: 'load', itemId: 'a', slot: 0, revision: 1 }, {}, items)
  assert.deepEqual(loaded.inventory.items, {})
  assert.deepEqual(coreFuelMass(catalog, loaded.queue), { waitingGrams: 100n, activeInputGrams: 0n })
  assert.throws(() => transferCoreFuel(catalog, loaded.queue, carried, 2, { kind: 'take', slot: 0, revision: 2 }, {}, items), /capacity/i)
  assert.equal(loaded.queue[0]?.itemId, 'a')
  const removed = transferCoreFuel(catalog, loaded.queue, loaded.inventory, 2, { kind: 'take', slot: 0, revision: 2 }, {}, items)
  assert.deepEqual(removed.inventory, carried)
  assert.deepEqual(removed.queue, empty)
})
