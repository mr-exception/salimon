const assert = require('node:assert/strict')
const { before, test } = require('node:test')
const { SCOUT_POD_BERTH, SCOUT_POD_EXIT } = require('../../dist/movement/scout-geometry')
const { applyChange, captureOnline, emptyWorld, lifecycleScope, restoreOnline, stepOnline } = require('../../dist/online/region-state')
const { openWalking } = require('../../dist/online/walking')
const { openStarterCatalog } = require('../../dist/world/catalog')

const regionId = 'zone', planetId = 'planet', fence = 3
let ground, walk
before(async () => {
  const { terrain } = (await openStarterCatalog()).source
  ground = { regionId, planetId, radiusM: terrain.radiusM, surfacePointM: terrain.surfacePointM, limitM: 79.99 }
  walk = openWalking(ground)
})
const outside = tangent => ({ version: 1, kind: 'planet-fixed', regionId, supportId: planetId, position: ground.surfacePointM(tangent) })
const aboard = ([x, z], supportId = 'scout') => ({ version: 1, kind: 'ship-local', regionId, supportId, position: [x, 0, z] })
const tangent = ({ position: [x, y, z] }) => [x / y * ground.radiusM, z / y * ground.radiusM]
const local = ({ position: [x, , z] }) => [x, z]
const avatar = (runId, frame, extra) => ({ runId, accountId: runId, actorId: runId, sessionId: runId, connectionId: runId,
  presenceRevision: 0, fence, frame, ...extra })
const held = (runId, direction, sequence = '1') => ({ [runId]: { connectionId: runId, sequence, direction } })
const world = (avatars, walks = {}) => ({ ...emptyWorld, walks,
  avatars: Object.fromEntries(avatars.map(entry => [entry.runId, entry])),
  ships: { scout: { shipId: 'scout', frame: outside([-30, 0]) } } })
const near = (actual, expected, tolerance = 1e-5) =>
  actual.forEach((value, axis) => assert.ok(Math.abs(value - expected[axis]) < tolerance, `${actual} != ${expected}`))
function steps(state, count) {
  for (let step = 0; step < count; step++) state = walk(state, fence)
  return state
}

test('a character walks from its landing point through the aft door to the pod side and back out', () => {
  let state = steps(world([avatar('a', outside([-30, 14]))], held('a', [0, -1])), 60)
  near(tangent(state.avatars.a.frame), [-30, 11.6])
  state = steps(state, 160)
  assert.equal(state.avatars.a.frame.kind, 'ship-local')
  assert.equal(state.avatars.a.frame.supportId, 'scout')
  near(local(state.avatars.a.frame), [0, 5.2])
  state = steps({ ...state, walks: held('a', [0, 1]) }, 60)
  assert.equal(state.avatars.a.frame.kind, 'planet-fixed')
  near(tangent(state.avatars.a.frame), [-30, 7.6])
})

test('walls, the zone limit and other characters stop movement; the same input gives the same path', () => {
  const wall = steps(world([avatar('a', aboard([0, 1.2]))], held('a', [1, 0])), 200)
  near(local(wall.avatars.a.frame), [1.9 - .4 - .46, 1.2])
  const edge = steps(world([avatar('a', outside([0, 78]))], held('a', [0, 1])), 200)
  assert.ok(Math.hypot(...tangent(edge.avatars.a.frame)) <= 79.99 + 1e-6)
  assert.ok(tangent(steps({ ...edge, walks: held('a', [0, -1]) }, 1).avatars.a.frame)[1] < 79.96)

  const pair = world([avatar('a', outside([0, 0])), avatar('b', outside([5, 0]))], { ...held('a', [1, 0]), ...held('b', [-1, 0]) })
  const met = steps(pair, 200)
  assert.ok(Math.abs(tangent(met.avatars.b.frame)[0] - tangent(met.avatars.a.frame)[0] - .92) < 1e-5)
  assert.deepEqual(steps(pair, 200), met)
  // Someone aboard blocks someone outside at the open threshold.
  const doorway = steps(world([avatar('a', outside([-30, 8])), avatar('b', aboard([0, 5]))], held('a', [0, -1])), 200)
  near(tangent(doorway.avatars.a.frame), [-30, 5.92])
  assert.equal(doorway.avatars.a.frame.kind, 'planet-fixed')
})

test('no walk leaves or enters the hull except through the aft door', () => {
  // Fixed pseudo-random input: a small linear congruential generator.
  let seed = 1
  const random = () => (seed = seed * 48271 % 2147483647) / 2147483647
  for (const start of [aboard([0, 1.2]), aboard([0, -3.1]), outside([-30, 7]), outside([-26, 0]), outside([-30, -8])]) {
    let state = world([avatar('a', start)])
    for (let leg = 0; leg < 300; leg++) {
      const angle = random() * 2 * Math.PI
      const before = state.avatars.a.frame
      state = steps({ ...state, walks: held('a', [Math.cos(angle), Math.sin(angle)]) }, 1 + Math.floor(random() * 40))
      const { frame } = state.avatars.a
      const [x, z] = frame.kind === 'ship-local' ? local(frame) : tangent(frame).map((value, axis) => value - [-30, 0][axis])
      const inside = Math.abs(x) < 2.65 && z > -4.35 && z < 5.5 || Math.abs(x) < 1.85 && z > -6.1 && z <= -4.35
      assert.equal(inside, frame.kind === 'ship-local', `${start.kind} ${before.position} -> ${x},${z}`)
      if (Math.hypot(x, z) > 25) state = world([avatar('a', start)])
    }
  }
})

test('leaving the pod takes one clear step, and an obstructed exit keeps the occupant inside', () => {
  const inside = avatar('a', aboard(SCOUT_POD_BERTH))
  near(local(steps(world([inside], held('a', [-1, 0])), 1).avatars.a.frame), SCOUT_POD_EXIT, 1e-12)
  const blocked = world([inside, avatar('b', aboard([-1, .9]))], held('a', [1, 0]))
  assert.equal(steps(blocked, 5).avatars.a.frame, inside.frame)
})

test('only the live connection controls a character, and input stops with it', () => {
  const tick = { regionId, tick: '1', fence }
  const command = value => ({ sequence: '1', entities: ['x'], command: value })
  const move = (connectionId, sequence) => command({ kind: 'move', connectionId, sequence, direction: [1, 0] })
  const start = world([avatar('a', outside([0, 0]))])
  // Walking is admitted while a lifecycle request is still settling.
  const moving = stepOnline(start, tick, [move('a', '4'), move('stranger', '9')], new Set([lifecycleScope])).state
  assert.deepEqual(moving.walks, held('a', [1, 0], '4'))
  assert.notEqual(walk(moving, fence).avatars.a.frame, start.avatars.a.frame)
  for (const kind of ['lost', 'outage']) {
    assert.deepEqual(stepOnline(moving, tick, [command({ kind, connectionId: 'a' })], new Set()).state.walks, {})
  }
  const graced = world([avatar('a', outside([0, 0]), { grace: { expiresAtTick: '99' } })])
  assert.deepEqual(stepOnline(graced, tick, [move('a', '1')], new Set()).state.walks, {})
  assert.equal(walk({ ...moving, avatars: { a: { ...start.avatars.a, connectionId: 'next' } } }, fence).avatars.a.frame, start.avatars.a.frame)
  assert.equal(walk(moving, fence + 1), moving)
  assert.deepEqual(restoreOnline(captureOnline(moving)).walks, {})
})

test('a settled outcome keeps the walked position unless it moved the character', () => {
  const start = world([avatar('a', outside([0, 0]))], held('a', [1, 0]))
  const walked = steps(start, 10)
  const settled = { ...start.avatars.a, presenceRevision: 1 }
  const kept = applyChange(walked, { avatars: [settled], inPlace: ['a'] }).avatars.a
  assert.equal(kept.presenceRevision, 1)
  assert.equal(kept.frame, walked.avatars.a.frame)
  const moved = { ...settled, frame: aboard(SCOUT_POD_BERTH) }
  assert.deepEqual(applyChange(walked, { avatars: [moved] }).avatars.a, moved)
  assert.deepEqual(applyChange(walked, { removed: ['a'] }).walks, {})
})
