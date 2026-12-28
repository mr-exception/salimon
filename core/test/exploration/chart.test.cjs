const assert = require('node:assert/strict')
const { test } = require('node:test')
const { MAX_CHART_BODIES, observe, plotRoute, requireScans } = require('../../dist/exploration/chart')

const star = { id: 'star', positionM: [5, 0, 0], velocityMps: [0, 0, 1] }, planet = { id: 'planet', positionM: [0, 0, 0] }
const scan = observe(observe(undefined, [star, planet], '300', 'v1'), [planet], '600', 'v1')

test('a chart is bounded, and a full one still updates what it knows', () => {
  const many = Array.from({ length: MAX_CHART_BODIES + 5 }, (_, index) => ({ id: 'body-' + index, positionM: [index, 0, 0] }))
  const full = observe(undefined, many, '300', 'v1'), later = observe(full, many, '600', 'v1')
  assert.deepEqual([full.bodies.length, Object.keys(later.observed).length, later.observed['body-0'].lastTick], [MAX_CHART_BODIES, MAX_CHART_BODIES, '600'])
  requireScans({ own: later }, '600')
})

test('a checkpoint with a scanner history that no pulse can have made is refused', () => {
  const { observed: { star: seen } } = scan
  const withStar = change => ({ own: { ...scan, observed: { ...scan.observed, star: { ...seen, ...change } } } })
  for (const good of [{}, { own: { pulsedAt: '300', bodies: ['star'] } }, { own: scan }, withStar({ firstTick: null })]) requireScans(good, '600')
  for (const bad of [null, [], { own: null }, { own: { ...scan, pulsedAt: 600 } }, { own: { ...scan, bodies: ['star'] } }, { own: { ...scan, bodies: ['star', 'star', 'planet'] } },
    withStar({ firstTick: '301' }), withStar({ firstTick: undefined }), withStar({ lastTick: '601' }), withStar({ positionM: [1, null, 0] }), withStar({ positionM: [1, 0] }),
    withStar({ velocityMps: 'fast' }), withStar({ catalogRevision: undefined }), { own: { ...scan, observed: [] } }]) {
    assert.throws(() => requireScans(bad, '600'), /Invalid scanner history/)
  }
  assert.throws(() => requireScans({ own: scan }, '599'), /Invalid scanner history/)
})

test('a route copies what was measured, and refuses every other place', () => {
  const known = { scan, shipM: [1, 2, 3], tick: '700', frameId: 'planet:zone', catalogRevision: 'v1' }
  const request = { name: ' To the star ', note: '', frameId: 'planet:zone', originId: null, destinationId: 'star' }
  assert.deepEqual(plotRoute(request, known), { name: 'To the star', note: '', frameId: 'planet:zone', catalogRevision: 'v1', recordedAtTick: '700',
    origin: { positionM: [1, 2, 3], observedAtTick: '700' }, destination: { bodyId: 'star', positionM: [5, 0, 0], velocityMps: [0, 0, 1], observedAtTick: '300' } })
  assert.equal(plotRoute({ ...request, name: '', originId: 'planet' }, known).origin.observedAtTick, '600')
  for (const [change, facts, reason] of [[{ frameId: 'ship:own' }, {}, /frame/], [{ destinationId: 'far' }, {}, /never measured/], [{ destinationId: 'constructor' }, {}, /never measured/],
    [{ originId: 'far' }, {}, /never measured/], [{ originId: 'star' }, {}, /two different/], [{ name: 'x'.repeat(49) }, {}, /name/], [{}, { scan: undefined }, /never measured/],
    [{}, { scan: { pulsedAt: '300', bodies: ['star'] } }, /never measured/], [{}, { catalogRevision: 'v2' }, /another revision/]]) {
    assert.throws(() => plotRoute({ ...request, ...change }, { ...known, ...facts }), reason)
  }
})
