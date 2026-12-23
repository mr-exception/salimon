const { test } = require('node:test')
const assert = require('node:assert/strict')
const { SCOUT_FIXTURES, SCOUT_POINTS } = require('../../dist/movement/scout-geometry')
const { samplePhysicalSurface, WALK_RADIUS_M } = require('../../dist/movement/surface-physics')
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
