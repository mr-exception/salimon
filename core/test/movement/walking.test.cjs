const { test } = require('node:test')
const assert = require('node:assert/strict')
const { SCOUT_FIXTURES, SCOUT_POINTS } = require('../../dist/movement/scout-geometry')
const { samplePhysicalSurface, WALK_RADIUS_M } = require('../../dist/movement/surface-physics')
const { planRoute, ROUTE_RANGE_M, SNAP_RANGE_M } = require('../../dist/movement/routing')
const { scoutSolids } = require('../../dist/movement/step')
const { crossesScoutEntry, occupiesScoutEntry, slidingSweeps, walkDisplacement } = require('../../dist/movement/walking')

test('One step walks 40 mm in any direction and rejects malformed input', () => {
  assert.deepEqual(walkDisplacement([0, 0]), [0, 0])
  for (const direction of [[1, 0], [0, -1], [1, 1], [-.6, .8]]) {
    assert.ok(Math.abs(Math.hypot(...walkDisplacement(direction)) - .04) < 1e-15)
  }
  assert.ok(Math.abs(walkDisplacement([.5, 0])[0] - .02) < 1e-15)
  assert.throws(() => walkDisplacement([NaN, 0]), RangeError)
})

test('Only the open aperture boards or leaves the Scout', () => {
  const y = SCOUT_POINTS.entry[1]
  assert.equal(crossesScoutEntry([0, y + .02], [0, y - .02], false), true)
  assert.equal(crossesScoutEntry([0, y - .02], [0, y + .02], true), true)
  // Moving away from, along or beside the threshold keeps the current frame.
  assert.equal(crossesScoutEntry([0, y - .02], [0, y + .02], false), false)
  assert.equal(crossesScoutEntry([0, y], [.04, y], true), false)
  assert.equal(crossesScoutEntry([1.1, y + .02], [1.1, y - .02], false), false)
  assert.equal(crossesScoutEntry([0, -6], [0, -6.04], true), false)
  assert.equal(occupiesScoutEntry([0, y + .6]), true)
  assert.equal(occupiesScoutEntry([0, y + .62]), false)
})

test('Scout fixtures stop a swept character and let it slide', () => {
  const walk = (from, direction, steps) => {
    let [x, y] = from
    for (let step = 0; step < steps; step++) for (const motion of slidingSweeps(walkDisplacement(direction))) {
      const { moveFraction } = samplePhysicalSurface({ x, y, radiusM: WALK_RADIUS_M, motion }, SCOUT_FIXTURES)
      x += motion[0] * moveFraction
      y += motion[1] * moveFraction
    }
    return [x, y]
  }
  // The starboard wall's inner face is at 2.5 m.
  const [x, y] = walk([1.2, .6], [1, -1], 60)
  assert.ok(x <= 2.5 - WALK_RADIUS_M && y < .6)
  // The centre passage runs from the aft door past the partition to the crate.
  assert.ok(Math.abs(walk([0, 5.4], [0, -1], 200)[1] - (-.6 + .5 + WALK_RADIUS_M)) < 1e-6)
})

const box = (x, y, halfWidth, halfHeight, id = `${x}:${y}`) => ({ id, x, y, halfWidth, halfHeight })
const away = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1])
const close = (actual, expected) => assert.ok(actual && away(actual, expected) < 1e-9, `${actual} is not ${expected}`)
/** No part of a route touches anything solid. */
function legal(start, route, solids) {
  assert.ok(route)
  route.forEach((to, index) => {
    const [x, y] = route[index - 1] ?? start
    assert.equal(samplePhysicalSurface({ x, y, radiusM: WALK_RADIUS_M, motion: [to[0] - x, to[1] - y] }, solids).moveFraction, 1)
  })
  assert.equal(samplePhysicalSurface({ x: route.at(-1)[0], y: route.at(-1)[1], radiusM: WALK_RADIUS_M }, solids).collision, false)
}

test('A free destination stays exact, and one inside something solid leads beside it', () => {
  const solids = [box(0, 0, 1, 1)], reach = 1 + WALK_RADIUS_M + .04
  assert.deepEqual(planRoute([-5, 0], [5, .3], solids).at(-1), [5, .3])
  assert.deepEqual(planRoute([-5, 0], [-reach, 0], solids), [[-reach, 0]])
  // The near side is where the click was, also when the walk goes around.
  const around = planRoute([-5, 0], [.8, .1], solids)
  close(around.at(-1), [reach, .1])
  assert.ok(around.length > 1)
  legal([-5, 0], around, solids)
  // From the middle every side is equally far, so the shortest walk decides, and then the order.
  close(planRoute([-5, 0], [0, 0], solids).at(-1), [-reach, 0])
  close(planRoute([0, 5], [0, 0], solids).at(-1), [0, reach])
  assert.deepEqual(planRoute([-5, 5], [0, 0], solids), planRoute([-5, 5], [0, 0], solids.slice().reverse()))
  // The middle of something large is not near any place, and neither is one that nobody may enter.
  assert.equal(planRoute([-9, 0], [0, 0], [box(0, 0, SNAP_RANGE_M, SNAP_RANGE_M)]), null)
  assert.equal(planRoute([-5, 0], [0, 0], solids, ([x]) => x < -4), null)
  close(planRoute([-5, 0], [.8, 0], solids, ([x]) => x < 1).at(-1), [.8, -reach])
  assert.equal(planRoute([0, 0], [ROUTE_RANGE_M + 1, 0], [box(ROUTE_RANGE_M + 1, 0, .5, .5)]), null)
})

test('Overlapping and adjoining solids lead to the nearest place that is free of all of them', () => {
  const reach = WALK_RADIUS_M + .04
  // An inner corner, a gap that is too narrow to stand in, and one that is just wide enough.
  const corner = [box(0, 0, 2, .2), box(-2, 1.8, .2, 2)]
  const inside = planRoute([3, 3], [-1.8, .3], corner)
  close(inside.at(-1), [-1.8 + reach, .2 + reach])
  legal([3, 3], inside, corner)
  const narrow = [box(0, 0, 1, 1), box(2.9, 0, 1, 1)]
  const past = planRoute([1.45, -5], [1.45, -.6], narrow)
  close(past.at(-1), [1.45, -1 - reach])
  legal([1.45, -5], past, narrow)
  const wide = [box(0, 0, 1, 1), box(3.1, 0, 1, 1)]
  close(planRoute([1.55, -5], [1.2, 0], wide).at(-1), [1 + reach, 0])
})

test('A place behind a wall or a closed door does not count, however near it is', () => {
  // The middle of the yard is nearer than anything outside, but nobody gets in.
  const yard = [box(0, -2, 2, .2), box(0, 2, 2, .2), box(-2, 0, .2, 2), box(2, 0, .2, 2)]
  close(planRoute([-6, 0], [1.9, 0], yard).at(-1), [2.2 + WALK_RADIUS_M + .04, 0])
  close(planRoute([0, 0], [1.9, 0], yard).at(-1), [1.8 - WALK_RADIUS_M - .04, 0])

  const scout = closed => scoutSolids({ shipId: 'scout', at: [0, 0], closed })
  const outside = [0, 9], crate = [0, -.6], wall = [-2.55, -1.5]
  const inward = planRoute(outside, wall, scout(false))
  legal(outside, inward, scout(false))
  assert.ok(inward.at(-1)[0] > -2.5)
  const kept = planRoute(outside, wall, scout(true))
  legal(outside, kept, scout(true))
  assert.ok(kept.at(-1)[0] < -2.8)
  legal(outside, planRoute(outside, crate, scout(false)), scout(false))
  assert.equal(planRoute(outside, crate, scout(true)), null)
  // The door itself leads to the side that the character is on.
  assert.ok(planRoute(outside, [0, 5.4], scout(true)).at(-1)[1] > 5.65)
  assert.ok(planRoute([0, 4], [0, 5.6], scout(true)).at(-1)[1] < 5.35)
  // Every fixture can be walked to from the door.
  for (const { id, x, y } of SCOUT_FIXTURES) {
    const route = planRoute(outside, [x, y], scout(false))
    legal(outside, route, scout(false))
    assert.ok(away(route.at(-1), [x, y]) <= SNAP_RANGE_M, id)
  }
})

test('Many Scouts around do not exhaust the search for a place beside something solid', () => {
  const site = [], scouts = [[0, 0], [16, 0], [32, 0], [0, 20], [16, 20]]
  for (const at of scouts) site.push(...scoutSolids({ shipId: String(at), at, closed: true }))
  const route = planRoute([8, 10], [2.55, .5], site)
  legal([8, 10], route, site)
  assert.ok(route.at(-1)[0] > 2.8)
})
