const assert = require('node:assert/strict')
const { test } = require('node:test')
const { openGathering } = require('../../dist/online/gathering')
const { applyChange, captureOnline, emptyWorld, lifecycleScope, restoreOnline, stepOnline } = require('../../dist/online/region-state')

const fence = 3
const at = (x, kind = 'planet-fixed') => ({ version: 1, kind, regionId: 'zone', supportId: kind === 'ship-local' ? 'scout' : 'planet', position: [x, 100, 0] })
const outcrop = (id, itemId, initialGrams, x) => ({ id, itemId, initialGrams, frame: at(x) })
const gathering = openGathering([outcrop('ore', 'mineral', 60_000, 0), outcrop('plate', 'biomass', 1000, 10)])
const inventory = (items = {}) => ({ capacityGrams: 10_000, capacitySlots: 12, quantities: {}, items })
const world = (people, extra) => ({ ...emptyWorld, ...extra,
  avatars: Object.fromEntries(Object.entries(people).map(([runId, { frame, ...rest }]) => [runId, { runId, accountId: runId, actorId: runId,
    sessionId: runId, connectionId: runId, presenceRevision: 0, fence, frame, ...rest }])),
  // Everyone carries a tool unless a test says otherwise.
  cargo: Object.fromEntries(Object.entries(people).map(([runId, { items, tool = 1 }]) =>
    [runId, { revision: 0, inventory: inventory({ ...(tool && { 'gathering-tool': tool }), ...items }) }])) })
const act = (state, action, targetId, connectionId = 'a') => gathering.act(state, fence, { kind: 'act', token: 't', connectionId, action, targetId })
const started = (state, targetId, ...runs) => runs.reduce((next, run) =>
  act(act(next, 'equip-tool', 'gathering-tool', run), 'gather', targetId, run), state)
const tick = value => ({ regionId: 'zone', tick: String(value), fence })
/** Step as the region does. Blocked ticks have an outcome pending. */
function run(state, ticks, blocked = new Set()) {
  const requests = []
  for (let step = 0; step < ticks; step++) {
    const next = stepOnline(state, tick(step), [], blocked, gathering.complete)
    requests.push(...next.effects.map(({ payload }) => payload.request))
    state = gathering.work(next.state, fence)
    if (requests.length) break
  }
  return { state, requests }
}
/** The change that the durable settlement of a request reports. */
const settled = (state, { avatar: { runId }, depositId, remaining, work }) => {
  const { revision, inventory: held } = state.cargo[runId]
  const itemId = depositId === 'ore' ? 'mineral' : 'biomass'
  return applyChange(state, { gathered: { runId, depositId, remaining: remaining - 1, work },
    cargo: [{ runId, revision: revision + 1, inventory: { ...held, items: { ...held.items, [itemId]: (held.items[itemId] ?? 0) + 1 } } }] })
}

test('gathering needs the tool in hand, reach, a standing character and room for one item', () => {
  const near = world({ a: { frame: at(2.3) } })
  assert.equal(act(near, 'gather', 'ore'), null)
  assert.equal(act(near, 'equip-tool', 'other-tool'), null)
  const ready = act(near, 'equip-tool', 'gathering-tool')
  assert.equal(act(ready, 'equip-tool', 'gathering-tool'), ready)
  assert.equal(act(ready, 'gather', 'unknown'), null)
  assert.equal(act(ready, 'gather', 'ore', 'stranger'), null)
  const working = act(ready, 'gather', 'ore')
  assert.deepEqual(working.tools, { a: { connectionId: 'a', depositId: 'ore' } })
  assert.equal(act(working, 'gather', 'ore'), working)
  assert.deepEqual(act(working, 'stop-gathering', 'ore').tools, ready.tools)
  assert.deepEqual(act(working, 'stow-tool', 'gathering-tool').tools, {})

  const refuse = (person, target = 'ore', extra) =>
    assert.equal(act(act(world({ a: person }, extra), 'equip-tool', 'gathering-tool'), 'gather', target), null)
  refuse({ frame: at(2.31) })
  // Biomass has the shorter reach.
  refuse({ frame: at(12) }, 'plate')
  refuse({ frame: at(0, 'ship-local') })
  refuse({ frame: at(0), seated: true })
  refuse({ frame: at(0), items: { mineral: 9 } })
  refuse({ frame: at(0) }, 'ore', { walks: { a: { connectionId: 'a', sequence: '1', direction: [1, 0] } } })
  refuse({ frame: at(10) }, 'plate', { deposits: { plate: { depositId: 'plate', remaining: 0, work: {} } } })
})

test('only a carried tool can be taken in hand and used, and learned work goes with the character', () => {
  const bare = world({ a: { frame: at(0), tool: 0 } })
  assert.equal(act(bare, 'equip-tool', 'gathering-tool'), null)
  assert.equal(act({ ...bare, tools: { a: { connectionId: 'a' } } }, 'gather', 'ore'), null)

  // The tool leaves the load at the same tick at which its item would be finished.
  const start = started(world({ a: { frame: at(0) } }), 'ore', 'a')
  const almost = run(start, 60).state
  const { 'gathering-tool': gone, ...rest } = almost.cargo.a.inventory.items
  assert.equal(gone, 1)
  const without = applyChange(almost, { cargo: [{ runId: 'a', revision: 1, inventory: inventory(rest) }] })
  const stopped = run(without, 60)
  assert.deepEqual(stopped.requests, [])
  assert.deepEqual(stopped.state.tools.a, { connectionId: 'a', stopped: 'no-tool' })
  assert.equal(gathering.progress(stopped.state, 'a').stopped, 'no-tool')
  assert.deepEqual(stopped.state.deposits, almost.deposits)

  // Any other tool finishes that work, as fast as this character has learned to.
  const again = applyChange(stopped.state, { cargo: [{ runId: 'a', revision: 2, inventory: inventory({ 'gathering-tool': 1 }) }] })
  assert.equal(run(act(again, 'gather', 'ore'), 1).requests[0].carriedRevision, 2)
})

test('an item takes its full work, and nothing is credited before its outcome settles', () => {
  const start = started(world({ a: { frame: at(0) } }), 'ore', 'a')
  assert.deepEqual(run(start, 60).requests, [])
  const { state, requests: [request] } = run(start, 61)
  assert.equal(request.kind, 'gather')
  assert.equal(request.remaining, 60)
  assert.equal(state.cargo.a.revision, 0)
  assert.equal(gathering.remaining(state, { id: 'ore' }), 60)
  // Work continues while the outcome is pending, by one more item at most.
  const waiting = run(state, 200, new Set([lifecycleScope]))
  assert.deepEqual(waiting.requests, [])
  assert.equal(waiting.state.deposits.ore.work.a, 2 * request.work)

  // The tool upgrade shortens the same work from 60 ticks to 40.
  const upgraded = { ...start, cargo: { a: { ...start.cargo.a, toolUpgrades: ['r1-playtest-gathering-tool-v1'] } } }
  assert.deepEqual(run(upgraded, 40).requests, [])
  assert.equal(run(upgraded, 41).requests.length, 1)
  const done = settled(waiting.state, request)
  assert.equal(done.deposits.ore.remaining, 59)
  assert.equal(done.cargo.a.revision, 1)
  assert.deepEqual(done.tools.a, { connectionId: 'a', depositId: 'ore' })
  assert.equal(run(done, 1).requests[0].carriedRevision, 1)
  // An outcome that never reached the world was refused. Work stops instead of repeating it.
  const refused = run(state, 1)
  assert.deepEqual(refused.requests, [])
  assert.equal(refused.state.tools.a.stopped, 'refused')
})

test('two characters share one balance and stop when it is spent', () => {
  let state = started(world({ a: { frame: at(10) }, b: { frame: at(11) } }), 'plate', 'a', 'b')
  const credited = []
  for (let item = 0; item < 2; item++) {
    const next = run(state, 100)
    credited.push(next.requests[0].avatar.runId)
    state = settled(next.state, next.requests[0])
  }
  assert.deepEqual(credited.sort(), ['a', 'b'])
  const spent = run(state, 100)
  assert.deepEqual(spent.requests, [])
  assert.deepEqual(['a', 'b'].map(id => spent.state.tools[id].stopped), ['depleted', 'depleted'])
  assert.deepEqual(spent.state.deposits.plate, { depositId: 'plate', remaining: 0, work: {} })
  assert.equal(act(spent.state, 'gather', 'plate'), null)
})

test('moving stops work, keeps partial work for the same character and outcrop, and a full load stops it too', () => {
  const half = run(started(world({ a: { frame: at(0), items: { mineral: 8 } } }), 'ore', 'a'), 30).state
  const moving = run({ ...half, walks: { a: { connectionId: 'a', sequence: '1', direction: [1, 0] } } }, 5).state
  assert.deepEqual(moving.tools.a, { connectionId: 'a', stopped: 'moved' })
  assert.deepEqual(moving.deposits.ore.work, half.deposits.ore.work)
  const { state, requests: [request] } = run(act({ ...moving, walks: {} }, 'gather', 'ore'), 31)
  const full = run(settled(state, request), 1).state
  assert.equal(full.tools.a.stopped, 'full')
  assert.equal(full.cargo.a.inventory.items.mineral, 9)
})

test('ending a connection drops the tool; checkpoints keep balances and partial work only', () => {
  const state = run(started(world({ a: { frame: at(0) } }), 'ore', 'a'), 10).state
  const lost = stepOnline(state, tick(1), [{ sequence: '1', entities: ['x'], command: { kind: 'lost', connectionId: 'a' } }], new Set()).state
  assert.deepEqual(lost.tools, {})
  const restored = restoreOnline(captureOnline(state))
  assert.deepEqual(restored.deposits, state.deposits)
  assert.deepEqual([restored.tools, restored.cargo], [{}, {}])
  // Replaying a later item over an older checkpoint never leaves negative work.
  const replayed = applyChange(restored, { gathered: { runId: 'a', depositId: 'ore', remaining: 59, work: 960 } })
  assert.deepEqual(replayed.deposits.ore, { depositId: 'ore', remaining: 59, work: {} })
})
