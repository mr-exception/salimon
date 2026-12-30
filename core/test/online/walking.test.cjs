const assert = require('node:assert/strict')
const { before, test } = require('node:test')
const { SCOUT_CHAIR_EXITS, SCOUT_FIXTURES, SCOUT_POD_BERTH, SCOUT_POD_EXITS } = require('../../dist/movement/scout-geometry')
const { samplePhysicalSurface, WALK_RADIUS_M } = require('../../dist/movement/surface-physics')
const { applyChange, captureOnline, emptyWorld, lifecycleScope, restoreOnline, stepOnline } = require('../../dist/online/region-state')
const { openWalking } = require('../../dist/online/walking')
const { openStarterCatalog } = require('../../dist/world/catalog')
const { openGround } = require('../../dist/world/ground')

const regionId = 'zone', planetId = 'planet', fence = 3
let ground, station, walking, walk
before(async () => {
  const catalog = await openStarterCatalog(), { terrain } = catalog.source
  ground = terrain
  station = catalog.station
  walking = openWalking({ regionId, station, planetId, groundM: terrain.groundM, ground: openGround({ radiusM: terrain.radiusM, zoneLimitM: 79.99, outerLimitM: 600 }) })
  walk = walking.walk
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

test('a wreck is open at its aft end and solid everywhere else, and no route leads to a place that nobody knows', () => {
  const frame = outside([10, 0]), wreckId = 'wreck:w'
  const around = (avatars, walks) => ({ ...world(avatars, walks), wrecks: { [wreckId]: { wreckId, shipId: 'gone', frame } } })
  let state = steps(around([avatar('a', outside([10, 7]))], held('a', [0, -1])), 60)
  assert.deepEqual([state.avatars.a.frame.kind, state.avatars.a.frame.supportId], ['wreck-local', wreckId])
  near(local(state.avatars.a.frame), [0, 4.6])
  // Its pod is no place to rest, so the berth holds nobody.
  assert.equal(walk(around([avatar('a', { ...aboard(SCOUT_POD_BERTH), kind: 'wreck-local', supportId: wreckId })], held('a', [1, 0])), fence).avatars.a.frame.kind, 'wreck-local')
  const wall = steps({ ...state, walks: held('a', [1, 0]) }, 200)
  assert.ok(local(wall.avatars.a.frame)[0] < 2.6)
  state = steps({ ...state, walks: held('a', [0, 1]) }, 60)
  assert.equal(state.avatars.a.frame.kind, 'planet-fixed')
  near(tangent(state.avatars.a.frame), [10, 7])
  const side = steps(around([avatar('a', outside([10, -9]))], held('a', [0, 1])), 200)
  assert.equal(side.avatars.a.frame.kind, 'planet-fixed')

  const routed = (shipId, point) => ({ a: { connectionId: 'a', sequence: '1', route: 'planning', destination: { shipId, point } } })
  const arrived = steps(around([avatar('a', outside([20, 0]))], routed(wreckId, [0, 3])), 900)
  assert.equal(arrived.walks.a.route, 'arrived')
  near(local(arrived.avatars.a.frame), [0, 3])
  for (const id of ['other', 'constructor']) {
    assert.equal(steps(around([avatar('a', outside([20, 0]))], routed(id, [0, 3])), 1).walks.a.route, 'failed')
  }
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
  near(local(steps(world([inside], held('a', [-1, 0])), 1).avatars.a.frame), SCOUT_POD_EXITS[0], 1e-12)
  // Every exit stands clear of the Scout's walls and fixtures.
  for (const [x, y] of [...SCOUT_POD_EXITS, ...SCOUT_CHAIR_EXITS]) {
    assert.equal(samplePhysicalSurface({ x, y, radiusM: WALK_RADIUS_M }, SCOUT_FIXTURES).collision, false)
  }
  const aside = steps(world([inside, avatar('b', aboard([-1.2, .5]))], held('a', [1, 0])), 1)
  near(local(aside.avatars.a.frame), SCOUT_POD_EXITS[1], 1e-12)
  const blocked = world([inside, avatar('b', aboard([-1.1, 1])), avatar('c', aboard([-1.1, -.4]))], held('a', [1, 0]))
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

const route = (destination, sequence = '1') => ({ a: { connectionId: 'a', sequence, destination, route: 'planning' } })
const act = (state, action, targetId, connectionId = 'a') => walking.act(state, fence, { kind: 'act', token: 't', connectionId, action, targetId })
const closed = state => ({ ...state, ships: { scout: { ...state.ships.scout, door: 'closed' } } })

test('walking to a spot goes around the hull and through the aft door, and stops when it cannot', () => {
  const beside = { shipId: 'scout', point: [-1.2, .5] }
  const start = world([avatar('a', outside([-30, -12]))], route(beside))
  const done = steps(start, 900)
  assert.equal(done.walks.a.route, 'arrived')
  assert.equal(done.avatars.a.frame.kind, 'ship-local')
  near(local(done.avatars.a.frame), beside.point)
  assert.deepEqual(steps(start, 900), done)
  // Leaving uses ground axes, starting inside the pod.
  const out = steps(world([avatar('a', aboard(SCOUT_POD_BERTH))], route({ shipId: null, point: [-30, 9] })), 900)
  assert.equal(out.walks.a.route, 'arrived')
  near(tangent(out.avatars.a.frame), [-30, 9])

  const refused = state => {
    const after = steps(state, 2)
    assert.equal(after.walks.a.route, 'failed')
    assert.equal(after.avatars.a.frame, state.avatars.a.frame)
  }
  refused(closed(start))
  for (const destination of [{ shipId: 'other', point: [0, 0] },
    { shipId: null, point: [40, -12] }, { shipId: null, point: [-30, -79.995] }]) {
    refused(world([avatar('a', outside([-30, -12]))], route(destination)))
  }
  const stopped = steps(world([avatar('a', outside([0, 0])), avatar('b', outside([5, 0]))], route({ shipId: null, point: [8, 0] })), 300)
  assert.equal(stopped.walks.a.route, 'failed')
  assert.ok(Math.abs(tangent(stopped.avatars.a.frame)[0] - 4.08) < 1e-5)
})

const wayOf = state => walking.way(state, state.avatars.a, state.walks.a)

test('a chosen wall or fixture leads to the nearest legal spot, and its way is told in a visible frame', () => {
  const start = world([avatar('a', outside([-30, 12]))], route({ shipId: 'scout', point: [1.9, 1.8] }))
  assert.equal(wayOf(start), undefined)
  let state = steps(start, 1)
  const planned = wayOf(state), [last] = planned.points.slice(-1)
  assert.deepEqual([planned.frame.kind, planned.chart], ['planet-fixed', ''])
  // The chosen Energy Core stands at the starboard wall, so the way ends in the passage beside it.
  near(last, [-30 + 1.9 - .4 - .46 - .04, 1.8], 1e-6)
  let left = planned.points.length
  while (state.walks.a.route === 'moving') {
    const way = wayOf(state)
    // Turns only disappear, and the end stays, also through the door.
    assert.ok(way.points.length <= left)
    near(way.points.at(-1), last, 1e-6)
    left = way.points.length
    const { frame } = state.avatars.a, [x, y] = frame.kind === 'ship-local' ? local(frame) : [9, 9]
    if (frame.kind === 'ship-local') assert.equal(samplePhysicalSurface({ x, y, radiusM: WALK_RADIUS_M }, SCOUT_FIXTURES).collision, false)
    state = steps(state, 1)
  }
  assert.equal(state.walks.a.route, 'arrived')
  assert.equal(wayOf(state), undefined)
  near(local(state.avatars.a.frame), [1.9 - .4 - .46 - .04, 1.8])

  // Behind the closed door the same request has no legal spot nearby, and one at the hull ends outside it.
  assert.equal(steps(closed(start), 1).walks.a.route, 'moving')
  const outsideOnly = steps(closed(world([avatar('a', outside([-30, 12]))], route({ shipId: 'scout', point: [0, -.6] }))), 1)
  assert.equal(outsideOnly.walks.a.route, 'failed')
  const hull = steps(closed(start), 900)
  assert.deepEqual([hull.walks.a.route, hull.avatars.a.frame.kind], ['arrived', 'planet-fixed'])
  // A door that closes on the way ends it.
  const shut = steps(closed(steps(start, 60)), 300)
  assert.equal(shut.walks.a.route, 'failed')
  assert.equal(wayOf(shut), undefined)
})

const approach = targetId => ({ a: { connectionId: 'a', sequence: '1', approach: targetId, route: 'planning' } })
const finish = (state, outcropAt) => {
  for (let step = 0; step < 1800 && !['arrived', 'failed'].includes(state.walks.a.route); step++) state = walk(state, fence, String(step), outcropAt)
  return state
}

test('walking to something ends where Core lets it be used, on the right side of every wall', () => {
  const machines = { scout: { machines: { locker: { items: { mineral: 2, biomass: 1 }, completedTicks: 300 } } } }
  const near = (extra = {}, walks) => ({ ...world([avatar('a', outside([-34, 3]))], walks), machines, ...extra })
  for (const fixture of ['pod', 'cockpit', 'storage', 'core', 'fabricator', 'bench', 'locker']) {
    const done = finish(near({}, approach('scout:' + fixture)))
    assert.equal(done.walks.a.route, 'arrived', fixture)
    assert.equal(walking.reaches(done.avatars.a, 'scout', fixture), true, fixture)
    // Whoever is already there takes no step.
    const again = finish({ ...done, walks: approach('scout:' + fixture) })
    assert.equal(again.walks.a.route, 'arrived')
    assert.equal(again.avatars.a.frame, done.avatars.a.frame)
    // The outside of the hull is within the same distance, and it does not count.
    assert.equal(finish(closed(near({}, approach('scout:' + fixture)))).walks.a.route, 'failed', fixture)
  }
  // Someone who stands at the best place only moves the walk aside.
  const taken = finish({ ...near({}, approach('scout:fabricator')), avatars: { a: avatar('a', aboard([0, 4.8])), b: avatar('b', aboard([-.75, 3.9])) } })
  assert.equal(taken.walks.a.route, 'arrived')
  assert.equal(walking.reaches(taken.avatars.a, 'scout', 'fabricator'), true)
  for (const id of ['scout:roof', 'scout', 'other:core', 'constructor:core', 'constructor', 'a', 'gone']) {
    assert.equal(finish(near({}, approach(id))).walks.a.route, 'failed', id)
  }
  assert.equal(finish(near({ machines: {} }, approach('scout:locker'))).walks.a.route, 'failed')
})

test('walking to a door stays on the own side and clear of the doorway', () => {
  for (const [start, inside] of [[outside([-30, -12]), false], [aboard([0, 1.2]), true]]) for (const shut of [false, true]) {
    const state = world([avatar('a', start)], approach('scout:entry')), done = finish(shut ? closed(state) : state)
    assert.equal(done.walks.a.route, 'arrived')
    assert.equal(done.avatars.a.frame.kind === 'ship-local', inside)
    assert.ok(act(done, shut ? 'open' : 'close', 'scout:entry'))
  }
})

test('walking to an outcrop, to belongings or to someone ends within reach on the same floor', () => {
  const reach = (state, frame) => Math.hypot(...state.avatars.a.frame.position.map((value, axis) => value - frame.position[axis]))
  const ore = outside([-20, 10])
  const mined = finish(world([avatar('a', outside([-30, 12]))], approach('ore')), id => id === 'ore' ? ore : undefined)
  assert.equal(mined.walks.a.route, 'arrived')
  assert.ok(reach(mined, ore) <= 1.8)
  const bag = frame => ({ loot: { bag: { lootId: 'bag', revision: 0, frame, contents: { items: {}, equipment: [] }, expiresAt: null } } })
  // One lies right behind the wall, and the walk goes in through the door.
  const inside = aboard([1.9, 1]), start = world([avatar('a', outside([-26, 1]))], approach('bag'))
  const fetched = finish({ ...start, ...bag(inside) })
  assert.deepEqual([fetched.walks.a.route, fetched.avatars.a.frame.supportId], ['arrived', 'scout'])
  assert.ok(reach(fetched, inside) <= 1.8)
  assert.equal(finish(closed({ ...start, ...bag(inside) })).walks.a.route, 'failed')
  const met = finish(world([avatar('a', outside([-20, 0])), avatar('b', outside([-10, 0]))], approach('b')))
  assert.equal(met.walks.a.route, 'arrived')
  assert.ok(reach(met, met.avatars.b.frame) <= 1.8 && reach(met, met.avatars.b.frame) >= .92)
})

test('one route is planned per tick, and every waiting character gets its turn', () => {
  const runs = ['a', 'b', 'c']
  const destination = { shipId: null, point: [0, 20] }
  let state = world(runs.map((id, index) => avatar(id, outside([index * 3, 0]))),
    Object.fromEntries(runs.map(id => [id, { connectionId: id, sequence: '1', destination, route: 'planning' }])))
  for (const waiting of [2, 1, 0]) {
    state = walk(state, fence, '7')
    assert.equal(Object.values(state.walks).filter(entry => entry.route === 'planning').length, waiting)
  }
})

test('the aft door opens and closes within reach, blocks the way and never closes on anyone', () => {
  const near = world([avatar('a', outside([-30, 6.7]))], held('a', [0, -1]))
  const shut = act(near, 'close', 'scout:entry')
  assert.equal(shut.ships.scout.door, 'closed')
  assert.equal(act(shut, 'close', 'scout:entry'), shut)
  assert.deepEqual(restoreOnline(captureOnline(shut)).ships, shut.ships)
  const kept = steps(shut, 100)
  assert.equal(kept.avatars.a.frame.kind, 'planet-fixed')
  assert.ok(tangent(kept.avatars.a.frame)[1] >= 5.5 + .15 + .46)
  const reopened = act(kept, 'open', 'scout:entry')
  assert.equal(reopened.ships.scout.door, undefined)
  assert.equal(steps(reopened, 60).avatars.a.frame.kind, 'ship-local')

  assert.equal(act(world([avatar('a', outside([-30, 7]))]), 'close', 'scout:entry'), null)
  assert.equal(act(near, 'close', 'other:entry'), null)
  assert.equal(act(near, 'close', 'scout:entry', 'stranger'), null)
  assert.equal(act(world([avatar('a', outside([-30, 5.8]))]), 'close', 'scout:entry'), null)
  assert.equal(act({ ...near, avatars: { ...near.avatars, b: avatar('b', aboard([1, 5.2])) } }, 'close', 'scout:entry'), null)
})

test('a seated pilot ignores walking and stands beside the chair when that spot is free', () => {
  const pilot = avatar('a', aboard([0, -3.95]), { seated: true, ownedShipId: 'scout' })
  const state = world([pilot], held('a', [1, 0]))
  assert.equal(steps(state, 10).avatars.a, pilot)
  assert.equal(act(state, 'close', 'scout:entry'), null)
  const stood = act({ ...state, walks: {} }, 'stand', 'scout:cockpit').avatars.a
  assert.equal(stood.seated, undefined)
  near(local(stood.frame), [0, -3.1], 1e-12)
  assert.equal(act({ ...state, avatars: { a: stood } }, 'stand', 'scout:cockpit'), null)
  const beside = (...spots) => ({ ...state, avatars: Object.fromEntries([['a', pilot], ...spots.map((spot, index) =>
    ['b' + index, avatar('b' + index, aboard(spot))])]) })
  near(local(act(beside([.5, -3]), 'stand', 'scout:cockpit').avatars.a.frame), [-.95, -3.45], 1e-12)
  assert.equal(act(beside([.5, -3.2], [-.5, -3.2]), 'stand', 'scout:cockpit'), null)
})

test('a relocated character drops earlier input and a settled outcome never restores an old seat', () => {
  const pilot = avatar('a', aboard([0, -3.95]), { seated: true })
  const { seated, ...stood } = { ...pilot, frame: aboard([0, -3.1]) }
  assert.equal(applyChange(world([stood]), { avatars: [pilot], inPlace: ['a'] }).avatars.a.seated, undefined)
  const moved = applyChange(world([stood], held('a', [1, 0], '5')), { avatars: [{ ...stood, frame: aboard(SCOUT_POD_BERTH) }] })
  assert.deepEqual(moved.walks, { a: { connectionId: 'a', sequence: '5' } })
})

test('characters see each other within the set distance, inside or outside a hull', () => {
  const inside = avatar('inside', aboard([0, 1]))
  const close = avatar('close', outside([-30, 10]))
  const far = avatar('far', outside([-30, 60]))
  const withdrawn = { ...avatar('withdrawn', outside([-30, 8])), fence: fence - 1 }
  const state = world([inside, close, far, withdrawn])
  const seen = (viewer, distanceM) => {
    const { avatars, ships } = walking.nearby(state, fence, viewer, distanceM)
    return [...avatars.map(({ runId }) => runId), ...ships.map(({ shipId }) => shipId)]
  }
  assert.deepEqual(seen(inside, 20), ['inside', 'close', 'scout'])
  assert.deepEqual(seen(close, 20), ['inside', 'close', 'scout'])
  assert.deepEqual(seen(far, 20), ['far'])
  assert.deepEqual(seen(far, 100), ['inside', 'close', 'far', 'scout'])
  // The Scout's centre is 10 m away, but it carries someone who is only 9 m away.
  assert.deepEqual(seen(close, 9.5), ['inside', 'close', 'scout'])
  // Something that lies aboard names the ship as well.
  const alone = walking.nearby(world([close]), fence, close, 9.5, [{ frame: aboard([0, 1]) }])
  assert.deepEqual([alone.fixed.length, alone.ships.map(({ shipId }) => shipId)], [1, ['scout']])
})

test('people board, walk and plan routes the same way anywhere on the planet, across the edge of a chart', async () => {
  const charts = openGround({ radiusM: ground.radiusM, zoneLimitM: 79.99, outerLimitM: 600 })
  // The ship stands three metres from the edge of its chart, and the door leads over that edge.
  const chart = charts.chartOf('zn:40:-7'), site = [100, 997]
  const on = point => ({ ...outside([0, 0]), position: ground.groundM(charts.directionOf(chart, point)) })
  const at = frame => charts.pointOn(chart, frame.position)
  const there = (avatars, walks) => ({ ...world(avatars, walks), ships: { scout: { shipId: 'scout', frame: on(site) } } })
  let state = steps(there([avatar('a', on([100, 1013]))], held('a', [0, -1])), 300)
  assert.equal(state.avatars.a.frame.supportId, 'scout')
  state = steps({ ...state, walks: held('a', [0, 1]) }, 250)
  const { frame } = state.avatars.a
  assert.equal(frame.kind, 'planet-fixed')
  assert.notEqual(charts.chartAt(frame.position).id, chart.id)
  near([at(frame)[0]], [100], .05)

  const planned = destination => ({ a: { connectionId: 'a', sequence: '1', route: 'planning', destination } })
  const routed = (state, walk) => steps({ ...state, walks: walk }, 800)
  // Round the hull to its bow, named on the other chart.
  const bow = on([100, 985]), named = charts.chartAt(frame.position)
  state = routed(state, planned({ shipId: null, chart: named.id, point: charts.pointOn(named, bow.position) }))
  assert.equal(state.walks.a.route, 'arrived')
  near(at(state.avatars.a.frame), [100, 985], .01)
  state = routed(state, planned({ shipId: 'scout', point: [0, 4] }))
  assert.equal(state.walks.a.route, 'arrived')
  near(local(state.avatars.a.frame), [0, 4], .01)
  // A spot on an unknown or a far chart is refused.
  for (const chart of ['nowhere', 'xp:1:1', '']) assert.equal(steps({ ...state, walks: planned({ shipId: null, chart, point: [0, 0] }) }, 1).walks.a.route, 'failed')
})

test('nobody outside the starting zone walks into the slopes around it, and a site that a ship lands on is taken', () => {
  const edge = steps({ ...world([avatar('a', outside([603, 0]))], held('a', [-1, 0])), ships: {} }, 200)
  assert.ok(tangent(edge.avatars.a.frame)[0] >= 600 - 1e-6)
  const site = ground.groundM([900, ground.radiusM, 0])
  const state = { ...world([avatar('a', outside([890, 0]))], held('a', [1, 0])), ships: { scout: { shipId: 'scout', frame: outside([-30, 0]), flight: { site, motion: { positionM: [0, 0, 1] } } } } }
  const stopped = tangent(steps(state, 400).avatars.a.frame)[0]
  assert.ok(stopped > 895 && stopped < 898)
})

test('a built locker stops walking, and a planned one does not', () => {
  const machines = completedTicks => ({ scout: { machines: { locker: { items: { mineral: 2, biomass: 1 }, completedTicks } } } })
  const reached = completedTicks => local(steps({ ...world([avatar('a', aboard([-1, -1.5]))], held('a', [-1, 0])), machines: machines(completedTicks) }, 60).avatars.a.frame)
  near(reached(299), [-2.5 + .46, -1.5])
  near(reached(300), [-2.18 + .29 + .46, -1.5])
})

test('two docked Scouts are one floor: people walk, collide and use doors across, and undocked ones are apart', () => {
  const ship = (shipId, other, door) => ({ shipId, frame: outside(shipId === 'scout' ? [-30, 0] : [30, 0]), ...(door && { door }),
    flight: { docked: other, motion: { positionM: [0, 3e6, 0] } } })
  const docked = (avatars, walks, { scout, other } = {}) => ({ ...world(avatars, walks), ships: { scout: ship('scout', 'other', scout), other: ship('other', 'scout', other) } })
  // Aft in one ship is towards the bow in the other, and left and right change places. Held input keeps its direction
  // in the axes of the ship whose ID comes first, here the other one.
  let state = steps(docked([avatar('a', aboard([.3, 4.6]))], held('a', [0, -1])), 60)
  assert.equal(state.avatars.a.frame.supportId, 'other')
  near(local(state.avatars.a.frame), [-.3, 11.3 - 7])
  state = steps({ ...state, walks: held('a', [0, 1]) }, 60)
  assert.equal(state.avatars.a.frame.supportId, 'scout')
  near(local(state.avatars.a.frame), [.3, 4.6])

  // Someone at the other side of the threshold is in the way.
  const met = steps(docked([avatar('a', aboard([0, 4.6])), avatar('b', aboard([0, 5], 'other'))], held('a', [0, -1])), 60)
  near(local(met.avatars.a.frame), [0, 11.3 - 5 - .92])

  // A chosen spot in the other ship is reached around everything on the way, and the walk goes on after a turn of axes.
  let routed = docked([avatar('a', aboard([0, -3]))], { a: { connectionId: 'a', sequence: '1', destination: { shipId: 'other', point: [0, -3] }, route: 'planning' } })
  for (let step = 0; step < 900 && routed.walks.a.route !== 'arrived'; step++) {
    routed = walk(routed, fence, String(step))
    // The way is told in the axes of the ship around the character, so it turns with them at the threshold.
    const way = wayOf(routed), { supportId } = routed.avatars.a.frame
    if (way) assert.equal(way.frame.supportId, supportId)
    if (way) near(way.points.at(-1), supportId === 'other' ? [0, -3] : [0, 11.3 + 3])
  }
  assert.deepEqual([routed.walks.a.route, routed.avatars.a.frame.supportId], ['arrived', 'other'])
  near(local(routed.avatars.a.frame), [0, -3])

  // Something in the other ship is walked to in the same way, and so are both doors.
  const across = finish(docked([avatar('a', aboard([0, -3]))], approach('other:storage')))
  assert.deepEqual([across.walks.a.route, across.avatars.a.frame.supportId], ['arrived', 'other'])
  assert.equal(walking.reaches(across.avatars.a, 'other', 'storage'), true)
  for (const id of ['scout', 'other']) {
    const there = finish(docked([avatar('a', aboard([0, 1.2]))], approach(id + ':entry'), { [id]: 'closed' }))
    assert.deepEqual([there.walks.a.route, there.avatars.a.frame.supportId], ['arrived', 'scout'])
    assert.ok(walking.act(there, fence, { kind: 'act', connectionId: 'a', token: 't', action: 'open', targetId: id + ':entry' }))
  }

  // Either closed door ends the floor.
  for (const doors of [{ scout: 'closed' }, { other: 'closed' }]) {
    const stopped = steps(docked([avatar('a', aboard([0, 4]))], held('a', [0, -1]), doors), 120).avatars.a.frame
    assert.equal(stopped.supportId, 'scout')
    assert.ok(local(stopped)[1] < 5.65)
  }
  const act = (state, action, shipId) => walking.act(state, fence, { kind: 'act', connectionId: 'a', token: 't', action, targetId: shipId + ':entry' })
  const inside = [avatar('a', aboard([0, 4.8]))]
  assert.equal(act(docked(inside), 'close', 'other').ships.other.door, 'closed')
  assert.equal(act(docked(inside, {}, { other: 'closed' }), 'open', 'other').ships.other.door, undefined)
  // Nobody reaches the other door through a closed one.
  assert.equal(act(docked(inside, {}, { scout: 'closed', other: 'closed' }), 'open', 'other'), null)
  assert.equal(act(docked(inside, {}, { scout: 'closed', other: 'closed' }), 'open', 'scout').ships.scout.door, undefined)
  assert.equal(act(docked([...inside, avatar('b', aboard([0, 5.4], 'other'))]), 'close', 'scout'), null)

  // In flight without the other ship no door opens.
  const alone = docked(inside, {}, { scout: 'closed' })
  const { docked: _, ...flight } = alone.ships.scout.flight
  assert.equal(act({ ...alone, ships: { scout: { ...alone.ships.scout, flight } } }, 'open', 'scout'), null)
})

test('people cross between a Scout and the wreck in orbit that it is docked to, and nobody leaves a wreck that drifts alone', () => {
  const under = ground.groundM([.8, .1, .59]), up = under.map(value => value * 1.03)
  const wreckAt = docked => ({ w: { wreckId: 'w', shipId: 'w', createdAt: '0', structure: [], frame: { ...outside([0, 0]), kind: 'open-space', position: up }, flight: { ...(docked && { docked }), motion: { positionM: up } } } })
  const inWreck = point => ({ ...aboard(point, 'w'), kind: 'wreck-local' })
  const joined = (avatars, walks, door) => ({ ...world(avatars, walks), wrecks: wreckAt('scout'),
    ships: { scout: { shipId: 'scout', frame: outside([-30, 0]), ...(door && { door }), flight: { docked: 'w', motion: { positionM: up } } } } })
  const go = (state, shipId, point) => {
    let next = { ...state, walks: { a: { connectionId: 'a', sequence: '1', destination: { shipId, point }, route: 'planning' } } }
    for (let step = 0; step < 900 && !['arrived', 'failed'].includes(next.walks.a.route); step++) next = walk(next, fence, String(step))
    return [next.walks.a.route, next.avatars.a.frame.kind, next.avatars.a.frame.supportId, next]
  }
  const [there, kind, support, visiting] = go(joined([avatar('a', aboard([0, 4.8]))]), 'w', [.7, 4.25])
  assert.deepEqual([there, kind, support], ['arrived', 'wreck-local', 'w'])
  assert.deepEqual(go(visiting, 'w', [0, -2.4]).slice(0, 3), ['arrived', 'wreck-local', 'w'])
  assert.deepEqual(go(visiting, 'scout', [0, 4.8]).slice(0, 3), ['arrived', 'ship-local', 'scout'])
  // Whoever is in one of them sees whoever is in the other.
  assert.deepEqual(walking.nearby(visiting, fence, visiting.avatars.a, 100).wrecks.map(({ wreckId }) => wreckId), ['w'])
  assert.equal(walking.watched(visiting, fence, inWreck([0, 0]), 100), true)

  // The door of the Scout closes the way, and without the Scout the opening leads nowhere.
  assert.equal(steps(joined([avatar('a', inWreck([0, 4]))], held('a', [0, 1]), 'closed'), 120).avatars.a.frame.kind, 'wreck-local')
  const alone = { ...world([avatar('a', inWreck([0, 4]))], held('a', [0, 1])), ships: {}, wrecks: wreckAt() }
  const kept = steps(alone, 120).avatars.a.frame
  assert.deepEqual([kept.kind, local(kept)[1] < 5.65], ['wreck-local', true])
  // Nobody on the ground under it bumps into it.
  const below = { ...world([avatar('a', { ...outside([0, 0]), position: under })]), ships: {}, wrecks: wreckAt() }
  assert.deepEqual(walking.nearby(below, fence, below.avatars.a, 100).wrecks, [])
})

test('the station is one floor with every Scout docked there: people walk, collide and use doors across it', () => {
  const inHall = ([x, z]) => ({ version: 1, kind: 'station-local', regionId, supportId: station.id, position: [x, 0, z] })
  const ship = (shipId, port, door) => ({ shipId, frame: outside([-30, 0]), ...(door && { door }), flight: { moored: { stationId: station.id, port }, motion: { positionM: [0, 3e6, 0] } } })
  const docked = (avatars, walks, doors = {}) => ({ ...world(avatars, walks), stationM: [0, 3e6, 0],
    ships: { scout: ship('scout', 'north', doors.scout), other: ship('other', 'east', doors.other) } })
  const outward = { north: [0, -1], east: [1, 0], south: [0, 1], west: [-1, 0] }

  // Held input keeps its direction on the deck, whichever way the Scout points.
  for (const port of Object.keys(outward)) {
    const [x, z] = outward[port], at = avatars => ({ ...docked(avatars, held('a', [-x, -z])), ships: { scout: ship('scout', port) } })
    let state = steps(at([avatar('a', aboard([0, 4.6]))]), 60)
    assert.deepEqual([state.avatars.a.frame.kind, state.avatars.a.frame.supportId], ['station-local', station.id], port)
    near(local(state.avatars.a.frame), [x * (11.95 - 4.6 - 2.4), z * (11.95 - 4.6 - 2.4)])
    state = steps({ ...state, walks: held('a', [x, z]) }, 60)
    assert.equal(state.avatars.a.frame.supportId, 'scout')
    near(local(state.avatars.a.frame), [0, 4.6])
  }

  // A shut opening, a closed door and other people end the way.
  const stopped = (frame, direction, extra = [], doors) => steps(docked([avatar('a', frame), ...extra], held('a', direction), doors), 200).avatars.a.frame
  for (const direction of [[0, 1], [-1, 0]]) near(local(stopped(inHall([0, 0]), direction)), direction.map(value => value * (6 - .46)))
  const shut = stopped(inHall([0, 0]), [0, -1], [], { scout: 'closed' })
  assert.equal(shut.kind, 'station-local')
  near(local(stopped(inHall([0, 0]), [0, -1], [avatar('b', aboard([0, 5]))])), [0, -(11.95 - 5 - .92)])

  // The door of a Scout is walked to from the hall as well.
  const atDoor = finish(docked([avatar('a', inHall([0, 0]))], approach('other:entry'), { other: 'closed' }))
  assert.deepEqual([atDoor.walks.a.route, atDoor.avatars.a.frame.kind], ['arrived', 'station-local'])
  assert.ok(walking.act(atDoor, fence, { kind: 'act', connectionId: 'a', token: 't', action: 'open', targetId: 'other:entry' }))

  // A route leads from one ship through the hall into another one.
  let routed = docked([avatar('a', aboard([0, -3]))], { a: { connectionId: 'a', sequence: '1', destination: { shipId: 'other', point: [0, -3] }, route: 'planning' } })
  for (let step = 0; step < 1800 && !['arrived', 'failed'].includes(routed.walks.a.route); step++) {
    routed = walk(routed, fence, String(step))
    const way = wayOf(routed)
    if (way) assert.deepEqual([way.frame.supportId, way.points.length > 0], [station.id, true])
  }
  assert.deepEqual([routed.walks.a.route, routed.avatars.a.frame.supportId], ['arrived', 'other'])
  near(local(routed.avatars.a.frame), [0, -3])

  // The door of a docked ship can be used from both sides, but not from across the hall.
  const act = (state, action, shipId) => walking.act(state, fence, { kind: 'act', connectionId: 'a', token: 't', action, targetId: shipId + ':entry' })
  assert.equal(act(docked([avatar('a', inHall([0, -5.5]))]), 'close', 'scout').ships.scout.door, 'closed')
  assert.equal(act(docked([avatar('a', inHall([0, -5.5]))], {}, { scout: 'closed' }), 'open', 'scout').ships.scout.door, undefined)
  assert.equal(act(docked([avatar('a', aboard([0, 4.8]))]), 'close', 'scout').ships.scout.door, 'closed')
  assert.equal(act(docked([avatar('a', inHall([0, -5.5]))]), 'close', 'other'), null)

  // Whoever stays behind when the ship leaves is still on the deck and gets back from the opening.
  const left = { ...docked([avatar('a', inHall([0, -6.2]))], held('a', [0, 1])), ships: {} }
  const back = steps(left, 60).avatars.a.frame
  assert.equal(back.kind, 'station-local')
  assert.ok(local(back)[1] > -5)
})

test('only the seated owner lets ships dock, and the choice survives a checkpoint', () => {
  const state = world([avatar('a', aboard([0, -3.95]), { ownedShipId: 'scout', seated: true }), avatar('b', aboard([0, -3.1]))])
  const act = (connectionId, action, state) => walking.act(state, fence, { kind: 'act', connectionId, token: 't', action, targetId: 'scout:cockpit' })
  assert.equal(act('b', 'allow-docking', state), null)
  const allowed = act('a', 'allow-docking', state)
  assert.equal(restoreOnline(captureOnline(allowed)).ships.scout.docking, 'allowed')
  assert.equal(act('a', 'refuse-docking', allowed).ships.scout.docking, undefined)
})
