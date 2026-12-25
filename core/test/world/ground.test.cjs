const assert = require('node:assert/strict')
const { test } = require('node:test')
const { openGround } = require('../../dist/world/ground')
const { cross, dot, length, normal, scale, sub } = require('../../dist/world/vector')

const radiusM = 2_741_085
const ground = openGround({ radiusM, zoneLimitM: 79.99, outerLimitM: 600 })
/** Evenly spread directions, the same on every run. */
const directions = Array.from({ length: 2000 }, (_, i) => {
  const z = 1 - (2 * i + 1) / 2000, r = Math.sqrt(1 - z * z), angle = Math.PI * (3 - Math.sqrt(5)) * i
  return [r * Math.cos(angle), r * Math.sin(angle), z]
})

test('the starting zone keeps its published axes', () => {
  const chart = ground.chartAt([999, radiusM, -999])
  assert.deepEqual([chart.id, chart.right, chart.down], ['', [1, 0, 0], [0, 0, 1]])
  ground.pointOn(chart, [30, radiusM, -61]).forEach((value, axis) => assert.ok(Math.abs(value - [30, -61][axis]) < 1e-9))
  assert.deepEqual(ground.directionOf(chart, [30, -61]), [30, radiusM, -61])
  assert.notEqual(ground.chartAt([1001, radiusM, 0]).id, '')
})

test('every place has one chart with square axes, and its points lead back to it', () => {
  for (const direction of [...directions, [1, 1, 1], [0, 0, -1], [1, 0, 1]]) {
    const position = scale(normal(direction), radiusM + 1800), chart = ground.chartAt(position)
    assert.deepEqual(ground.chartOf(chart.id), chart)
    const { up, right, down } = chart
    for (const [a, b] of [[up, right], [right, down], [down, up]]) assert.ok(Math.abs(dot(a, b)) < 1e-12)
    assert.ok(length(sub(cross(right, up), down)) < 1e-12)
    const point = ground.pointOn(chart, position)
    assert.ok(Math.hypot(...point) < 1500)
    const [x, y, z] = sub(scale(normal(ground.directionOf(chart, point)), length(position)), position)
    assert.ok(Math.hypot(x, y, z) < 1e-6)
    // One metre on the chart is one metre of ground.
    const step = sub(scale(normal(ground.directionOf(chart, [point[0] + 1, point[1]])), radiusM), scale(normal(position), radiusM))
    assert.ok(Math.abs(length(step) - 1) < 1e-5)
    assert.equal(ground.pointOn(chart, scale(position, -1)), undefined)
  }
  for (const id of ['yp:0:0', 'xp:9999:0', 'xx:0:0', 'xp:-0:1', 'xp:1', 'xp:01:1']) assert.equal(ground.chartOf(id), undefined, id)
})

test('nobody walks over the steep slopes around the starting zone, from either side', () => {
  const chart = ground.chartOf('')
  const inside = ground.beyondWalking(chart, [70, 0]), outside = ground.beyondWalking(chart, [700, 0])
  assert.ok(inside([79, 0]) < 0 && inside([81, 0]) > 0 && inside([700, 0]) > 0)
  assert.ok(outside([601, 0]) < 0 && outside([599, 0]) > 0 && outside([0, 0]) > 0)
  const near = ground.chartAt([1100, radiusM, 0]), far = ground.chartAt([1, 0, 0])
  const centre = ground.pointOn(near, [0, radiusM, 0])
  assert.ok(ground.beyondWalking(near, [0, 0])([centre[0] + 500, centre[1]]) > 0)
  assert.equal(ground.beyondWalking(far, [0, 0])([1, 1]), -Infinity)
})
