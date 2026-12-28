const assert = require('node:assert/strict')
const { test } = require('node:test')
const { captureOnline, emptyWorld, restoreOnline } = require('../../dist/online/region-state')
const { openScanner, SCANNER } = require('../../dist/online/scanner')

const frame = position => ({ version: 1, kind: 'planet-fixed', regionId: 'zone', supportId: 'planet', position })
const bodies = () => [{ id: 'planet', centerM: [0, 0, 0] }, { id: 'near', centerM: [5e11, 0, 0], velocityMps: [0, 0, 4] }, { id: 'far', centerM: [5.1e11, 0, 0] }]
/** Farther away than anything else that a scanner finds here, unless a test looks at it. */
const station = { id: 'station', poseAt: () => ({ positionM: [-SCANNER.shipRangeM * 2, 0, 0], velocityMps: [0, 7, 0] }) }
const scanner = openScanner(Buffer.alloc(32, 7), () => 0, bodies, station, 'world-v1')
const epoch = { day: 0, nanos: 0 }
const machines = pulsed => ({ machines: { scanner: { pulsed } } })
/** Ships at places on one line. Only the ones named by `funded` pay for their pulses. */
const world = (places, funded, extra = {}) => ({ ...emptyWorld,
  ships: Object.fromEntries(Object.entries(places).map(([shipId, x]) => [shipId, { shipId, frame: frame([x, 0, 0]) }])),
  machines: Object.fromEntries(Object.keys(places).map(shipId => [shipId, machines(funded.includes(shipId))])), ...extra })
const pulse = (state, tick) => scanner.pulse(state, { tick: String(tick), epoch })
const found = (state, shipId) => scanner.contacts(state, shipId)?.contacts.map(({ positionM: [x], contact }) => [x, contact.as])

test('a pulse finds ships and wrecks in range, and tells what they are only up close', () => {
  const { detailRangeM, shipRangeM } = SCANNER
  const wreck = { wreckId: 'w', shipId: 'gone', frame: frame([-50, 0, 0]) }
  const flying = { shipId: 'flying', frame: frame([9, 0, 0]), flight: { motion: { positionM: [70, 0, 0], velocityMps: [0, 3, 0] } } }
  const start = world({ own: 0, edge: detailRangeM, unknown: detailRangeM + 1, last: shipRangeM, beyond: shipRangeM + 1 }, ['own'], { wrecks: { w: wreck } })
  const state = { ...start, ships: { ...start.ships, flying }, machines: { ...start.machines, flying: machines(false) } }
  assert.equal(pulse(state, 299), state)
  const after = pulse(state, 300)
  assert.deepEqual(found(after, 'own'), [[-50, 'wreck'], [70, 'ship'], [detailRangeM, 'ship'], [detailRangeM + 1, 'unknown'], [shipRangeM, 'unknown']])
  const { pulsedAt, contacts } = scanner.contacts(after, 'own')
  assert.equal(pulsedAt, '300')
  assert.deepEqual(contacts.map(({ contact }) => contact.velocity), [undefined, [0, 3, 0], undefined, undefined, undefined])
  // A ship without power for its pulse finds nothing.
  assert.equal(scanner.contacts(after, 'flying'), undefined)
  assert.deepEqual(scanner.chart(after, 'flying'), { bodies: [], powered: false, measured: '0' })
})

test('a wreck in orbit is on every scanner with its motion, and a pilot can fly to it', () => {
  const { detailRangeM } = SCANNER, far = detailRangeM * 5
  const wreck = (wreckId, x, flight) => ({ wreckId, shipId: wreckId, frame: frame([1, 0, 0]), ...(flight && { flight: { motion: { positionM: [x, 0, 0], velocityMps: [0, 3, 0] } } }) })
  const state = pulse(world({ own: 0 }, ['own'], { wrecks: { orbiting: wreck('orbiting', far, true), lying: { ...wreck('lying'), frame: frame([-far - 1, 0, 0]) } } }), 300)
  const { contacts: [first, second] } = scanner.contacts(state, 'own')
  assert.deepEqual([first.contact, second.contact], [{ as: 'wreck', velocity: [0, 3, 0] }, { as: 'unknown' }])
  assert.deepEqual([first, second].map(({ id }) => scanner.subjectOf(state, 'own', id)), ['orbiting', undefined])
})

test('the identity of a contact stays the same between pulses and says nothing about the ship', () => {
  const first = pulse(world({ a: 0, b: 10, c: 20 }, ['a', 'c']), 300)
  const second = pulse({ ...first, ships: { ...first.ships, b: { shipId: 'b', frame: frame([12, 0, 0]) } } }, 600)
  const idOf = (state, shipId, x) => scanner.contacts(state, shipId).contacts.find(({ positionM }) => positionM[0] === x).id
  assert.equal(idOf(first, 'a', 10), idOf(second, 'a', 12))
  assert.notEqual(idOf(first, 'a', 10), idOf(first, 'c', 10))
  assert.match(idOf(first, 'a', 10), /^contact:[0-9a-f]{32}$/)
  // Its wreck is the same contact.
  const { b, ...ships } = second.ships
  const crashed = pulse({ ...second, ships, wrecks: { w: { wreckId: 'w', shipId: 'b', frame: frame([13, 0, 0]) } } }, 900)
  assert.deepEqual(found(crashed, 'a'), [[13, 'wreck'], [20, 'ship']])
  assert.equal(idOf(crashed, 'a', 13), idOf(first, 'a', 10))
})

test('contacts stay where they were last found for three hours, and planets and stars for good', () => {
  const seen = pulse(world({ own: 0, other: 10 }, ['own', 'other']), 300)
  assert.deepEqual(scanner.chart(seen, 'own'), { bodies: ['planet', 'near'], powered: true, measured: '300' })
  const moved = { ...seen, ships: { ...seen.ships, other: { shipId: 'other', frame: frame([40, 0, 0]) } }, machines: { own: machines(false), other: machines(true) } }
  const last = 300 + SCANNER.memoryTicks
  let state = pulse(pulse(moved, 600), last - 300)
  assert.deepEqual(found(state, 'own'), [[10, 'ship']])
  assert.deepEqual(Object.keys(state.sightings), ['300', String(last - 300)])
  // A restart keeps them, and the time that Core was down counts.
  const restored = restoreOnline(captureOnline(state))
  assert.deepEqual([restored.scans, restored.sightings], [state.scans, state.sightings])
  assert.deepEqual(found(scanner.recover(restored, String(last - 1)), 'own'), [[10, 'ship']])
  assert.equal(found(scanner.recover(restored, String(last)), 'own'), undefined)
  state = pulse(state, last)
  assert.equal(found(state, 'own'), undefined)
  assert.deepEqual(scanner.chart(state, 'own'), { bodies: ['planet', 'near'], powered: false, measured: '300' })
  // Checkpoints from before the scanner hold nothing about it.
  const old = captureOnline(state).map(chunk => {
    const { version, entries } = JSON.parse(Buffer.from(chunk.payload, 'base64').toString())
    return { ...chunk, payload: Buffer.from(JSON.stringify({ version, entries })).toString('base64') }
  })
  assert.deepEqual([restoreOnline(old).scans, restoreOnline(old).sightings], [{}, {}])
})

test('only paid pulses measure planets and stars, and their last sample stays after a blackout and a restart', () => {
  const measured = (state, shipId = 'own') => scanner.measured(state, shipId, 'planet:zone', 0)
  const first = pulse(world({ own: 0, dark: 5 }, ['own']), 300)
  const seen = (positionM, firstTick, lastTick, velocityMps) => ({ source: 'own-scanner', catalogRevision: 'world-v1', frameId: 'planet:zone', positionM, ...(velocityMps && { velocityMps }), firstTick, lastTick })
  assert.deepEqual(measured(first), { kind: 'chart', section: 'bodies', revision: '300', from: 0, total: 2,
    entries: [{ id: 'planet', observed: seen([0, 0, 0], '300', '300') }, { id: 'near', observed: seen([5e11, 0, 0], '300', '300', [0, 0, 4]) }] })
  // Nobody learns what another ship measured, and a page never names what was not found.
  assert.deepEqual(measured(first, 'dark').entries, [])
  assert.equal(JSON.stringify(measured(first)).includes('far'), false)
  // The ship flies away from one of them, which keeps its old sample.
  const away = pulse({ ...first, ships: { ...first.ships, own: { shipId: 'own', frame: frame([-1, 0, 0]) } } }, 600)
  assert.deepEqual(measured(away).entries.map(({ observed: { firstTick, lastTick } }) => [firstTick, lastTick]), [['300', '600'], ['300', '300']])
  const dark = pulse({ ...away, machines: { own: machines(false), dark: machines(false) } }, 600 + SCANNER.memoryTicks)
  assert.deepEqual(measured(scanner.recover(restoreOnline(captureOnline(dark), String(600 + SCANNER.memoryTicks)), '999999')), measured(away))
})

test('bodies known from before measurements stay known, without an invented time or place', () => {
  const old = { ...world({ own: 0 }, ['own']), scans: { own: { pulsedAt: '300', bodies: ['far', 'planet'] } } }
  const restored = { ...restoreOnline(captureOnline(old), '300'), machines: old.machines }
  assert.deepEqual(scanner.measured(restored, 'own', 'f', 0).entries, [{ id: 'far', observed: null }, { id: 'planet', observed: null }])
  const { entries } = scanner.measured(pulse(restored, 600), 'own', 'f', 0)
  assert.deepEqual(entries.map(({ id, observed }) => [id, observed && [observed.firstTick, observed.lastTick]]),
    [['far', null], ['planet', [null, '600']], ['near', ['600', '600']]])
})

test('one snapshot shows at most the 32 nearest contacts', () => {
  const places = Object.fromEntries(Array.from({ length: 40 }, (_, index) => ['ship' + index, index * 100]))
  const contacts = found(pulse(world(places, ['ship0']), 300), 'ship0')
  assert.deepEqual([contacts.length, contacts.at(-1)[0]], [32, 3200])
})

test('a pulse always knows the station for what it is, and a pilot can name it as a target', () => {
  const near = openScanner(Buffer.alloc(32, 7), epoch => epoch.nanos, bodies, { id: 'station', poseAt: epochS => ({ positionM: [SCANNER.detailRangeM * 2, epochS, 0], velocityMps: [0, 7, 0] }) }, 'world-v1')
  const state = near.pulse(world({ a: 0, b: SCANNER.detailRangeM * 2 }, ['a']), { tick: '300', epoch: { day: 0, nanos: 5 } })
  const { contacts } = near.contacts(state, 'a')
  assert.deepEqual(contacts.map(({ positionM, contact }) => [positionM[1], contact]), [[0, { as: 'unknown' }], [5, { as: 'station', velocity: [0, 7, 0] }]])
  assert.equal(near.subjectOf(state, 'a', contacts[1].id), 'station')
  assert.equal(near.subjectOf(state, 'a', contacts[0].id), 'b')
})
