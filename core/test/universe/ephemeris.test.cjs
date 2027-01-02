const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
const { join } = require('node:path')
const { test } = require('node:test')
const { approvedWorlds } = require('../../dist/world/catalog')
const { openWorldRegistry } = require('../../dist/world/registry')
const { awakeningRecords } = require('../../dist/universe/awakening')
const { SOLAR_MOTION, galactocentric, secondsBetween } = require('../../dist/universe/astrometry')
const { AU_M, LIGHT_YEAR_M, PARSEC_M, SUN, galacticPosition, offsetBetween, translated } = require('../../dist/universe/coordinates')
const { UnknownMotion, galacticMotion, openEphemeris, orbitAt, rotationAt, systemMotion, validityDays } = require('../../dist/universe/ephemeris')
const { fictionDefinition, fictionalGalaxy } = require('../../dist/universe/fiction')
const { horizonsAdapter } = require('../../dist/universe/imports/horizons')
const { galacticPull, localCircle, metresFromCentre } = require('../../dist/universe/potential')
const { REFERENCE_EPOCH } = require('../../dist/universe/records')

const KPC = 1000 * PARSEC_M, size = vector => Math.hypot(...vector), minus = (a, b) => a.map((value, axis) => value - b[axis]), dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
const near = (actual, expected, error, what) => assert.ok(Math.abs(actual - expected) <= error, `${what ?? ''} ${actual} is not ${expected} within ${error}`)
const later = (days, seconds = 0, from = REFERENCE_EPOCH) => { const nanos = from.nanos + Math.round(seconds * 1e9), day = Math.floor(nanos / 864e11); return { day: from.day + days + day, nanos: nanos - day * 864e11, scale: 'tt' } }
const unknown = reason => error => error instanceof UnknownMotion && error.reason === reason
const galaxy = fictionalGalaxy(fictionDefinition([])), slots = [0, 1, 2, 3, 4, 5].flatMap(x => galaxy.systems([3516 + x, 0, 0], [])), made = slots.map(slot => galaxy.bodies(slot))

test('the pull of the galaxy is that of the published model', () => {
  // Values of galpy 1.12.2, `Irrgang13I`, without the black hole. The second model is McMillan (2017), which the density of stars uses.
  for (const [radius, z, out, up] of [[8.2, 0, -2.31959e-10, 0], [8.2, 0.1, -2.317008e-10, -1.822116e-11], [8.2, 1, -2.194623e-10, -6.730277e-11], [4, 0.1, -4.460777e-10, -6.851891e-11], [1, 0.05, -1.675248e-9, -1.50369e-10], [15, 0.5, -1.147142e-10, -1.245834e-11], [8.2, -3, -1.814063e-10, 9.609995e-11]]) {
    const [x, y, pull] = galacticPull([radius * KPC, 0, z * KPC])
    near(x, out, 0.003 * Math.abs(out), 'outwards'); near(pull, up, 0.003 * Math.abs(up) + 1e-15, 'upwards')
    assert.equal(y + 0, 0)
  }
  for (const [radius, z, out, up] of [[8.2, 0.1, -2.14712e-10, -1.74521e-11], [15, 0.5, -1.105371e-10, -9.825799e-12]]) {
    const [x, , pull] = galacticPull([radius * KPC, 0, z * KPC])
    near(x, out, 0.1 * Math.abs(out)); near(pull, up, 0.3 * Math.abs(up))
  }
  near(size(localCircle([8.2 * KPC, 0, 0])), 242_300, 200)
  // The way around the galaxy is the one that the Sun goes too.
  assert.ok(dot(localCircle(metresFromCentre(SUN)), SOLAR_MOTION.velocityMps) > 0)
  for (const place of [[0, 0, 0], [1 * PARSEC_M, 0, 0], [250 * KPC, 0, 0]]) assert.throws(() => galacticPull(place), RangeError)
})

test('a system follows its path through the galaxy within the stated error for a thousand years', () => {
  for (const [place, velocity] of [[[8.2, 0, 0.02], SOLAR_MOTION.velocityMps], [[3, 2, -0.1], [-60_000, 190_000, 40_000]], [[0.2, 0, 0.1], [0, -150_000, 90_000]]]) {
    const position = galacticPosition([0, 0, 0], place.map(value => value * KPC)), start = metresFromCentre(position)
    const motion = galacticMotion({ frame: 'galactocentric-v1', epoch: REFERENCE_EPOCH, position, velocityMps: velocity, basis: 'authored', from: 'x', errorM: null }, 'x')
    // Runge and Kutta, with steps of a year, for the difference from the straight way.
    let away = [0, 0, 0], speed = [0, 0, 0]
    const step = 31_557_600, pull = (time, by) => galacticPull(start.map((value, axis) => value + velocity[axis] * time + by[axis])), move = (a, b, h) => a.map((value, axis) => value + h * b[axis])
    for (let year = 0; year < 1000; year++) {
      const t = year * step, a1 = pull(t, away), v2 = move(speed, a1, step / 2), a2 = pull(t + step / 2, move(away, speed, step / 2)), v3 = move(speed, a2, step / 2), a3 = pull(t + step / 2, move(away, v2, step / 2)), v4 = move(speed, a3, step), a4 = pull(t + step, move(away, v3, step))
      away = away.map((value, axis) => value + step / 6 * (speed[axis] + 2 * v2[axis] + 2 * v3[axis] + v4[axis]))
      speed = speed.map((value, axis) => value + step / 6 * (a1[axis] + 2 * a2[axis] + 2 * a3[axis] + a4[axis]))
    }
    const { position: end, velocityMps, errorM } = motion.at(later(365_250)), straight = translated(position, velocity.map(value => value * 1000 * step))
    const wrong = size(minus(offsetBetween(end, straight), away))
    assert.ok(wrong <= errorM && errorM < 0.01 * LIGHT_YEAR_M, `${wrong} ${errorM}`)
    near(size(minus(velocityMps, velocity)), size(speed), 1)
  }
  const sun = galacticMotion({ frame: 'galactocentric-v1', epoch: REFERENCE_EPOCH, position: SUN, velocityMps: SOLAR_MOTION.velocityMps, basis: 'authored', from: 'x', errorM: null }, 'sun')
  near(sun.at(later(365_250)).errorM / 1e7, 1, 1)
  // No jump at midnight, and no lost metres after a thousand years.
  for (const days of [0, 1, 365_249]) {
    const a = sun.at(later(days, 86_399.5)), b = sun.at(later(days, 86_400.5)), way = offsetBetween(b.position, a.position)
    for (const axis of [0, 1, 2]) near(way[axis], a.velocityMps[axis], 1e-2)
  }
  assert.throws(() => sun.at(later(validityDays + 1)), unknown('outside_validity'))
  assert.throws(() => sun.at({ day: 1, nanos: -1, scale: 'tt' }), RangeError)
})

test('orbits keep their laws over long times', () => {
  const G = 6.6743e-11
  for (const eccentricity of [0, 0.0167, 0.6, 0.97]) {
    const gm = G * 1.98841e30, a = AU_M, orbit = { semiMajorAxisM: a, eccentricity, periodS: 2 * Math.PI * Math.sqrt(a ** 3 / gm), meanAnomalyRad: 0, axes: [[1, 0, 0], [0, 1, 0]], epoch: REFERENCE_EPOCH, basis: 'authored', from: 'x' }
    near(orbitAt(orbit, REFERENCE_EPOCH, 'x').positionM[0], a * (1 - eccentricity), 1e-3)
    for (const days of [0, 17, 100, 182, 301, 365_000, -365_000]) for (const seconds of [0, 12_345.678]) {
      const epoch = later(days, seconds), { positionM, velocityMps } = orbitAt(orbit, epoch, 'x'), r = size(positionM)
      near(dot(velocityMps, velocityMps) / 2 - gm / r, -gm / (2 * a), 1e-9 * gm / r, 'energy')
      near((positionM[0] * velocityMps[1] - positionM[1] * velocityMps[0]) / Math.sqrt(gm * a * (1 - eccentricity ** 2)), 1, 1e-9, 'area')
      const ahead = orbitAt(orbit, later(days, seconds + 1), 'x').positionM, behind = orbitAt(orbit, later(days, seconds - 1), 'x').positionM
      for (const axis of [0, 1, 2]) near((ahead[axis] - behind[axis]) / 2, velocityMps[axis], 0.01)
    }
  }
  // A whole number of turns, far away in time, comes back to the same place.
  const day = { semiMajorAxisM: 1e9, eccentricity: 0.3, periodS: 86_400, meanAnomalyRad: 1, axes: [[1, 0, 0], [0, 1, 0]], epoch: REFERENCE_EPOCH, basis: 'authored', from: 'x' }
  assert.deepEqual(orbitAt(day, later(365_250), 'x'), orbitAt(day, REFERENCE_EPOCH, 'x'))
  const spin = { axis: [0, 0, 1], reference: [1, 0, 0], periodS: 86_400, epoch: REFERENCE_EPOCH, basis: 'authored', from: 'x' }
  const { meridian, spinRadPerS } = rotationAt(spin, later(1000, 21_600), 'x')
  near(meridian[1], 1, 1e-12); near(spinRadPerS[2], 2 * Math.PI / 86_400, 1e-18)
})

test('the published planets move exactly as in the running game', async () => {
  const { worlds } = await openWorldRegistry(approvedWorlds), records = awakeningRecords(worlds)
  for (const { bundle, source, station } of worlds) {
    const systemId = bundle.starId.replace('.star', ''), motion = systemMotion(records.filter(record => record.systemId === systemId)), epoch0 = { ...source.referenceEpoch }
    for (const [days, seconds] of [[0, 0], [1, 1.5], [3650, 77_000], [-400, 5]]) {
      const epoch = later(days, seconds, epoch0), here = motion.between(bundle.bodyId, bundle.starId, epoch), game = source.sample(epoch)
      assert.ok(size(minus(here.positionM, game.originM)) < 0.02 && size(minus(here.velocityMps, game.originVelocityMps)) < 1e-7)
      if (station) {
        const pose = station.poseAt(secondsBetween(epoch, epoch0)), ship = motion.between(station.id, bundle.bodyId, epoch)
        assert.ok(size(minus(ship.positionM, pose.positionM)) < 0.05 && size(minus(ship.velocityMps, pose.velocityMps)) < 1e-4)
      }
    }
    // Their neighbourhood has no velocity of its own, so all of it moves together with the stars around it.
    assert.equal(motion.assumedVelocity, true)
    near(size(motion.at(bundle.starId, epoch0).velocityMps), 242_000, 3000)
  }
  // Nobody published where the other planets of the cohort are on their way.
  assert.throws(() => systemMotion(records.filter(record => record.systemId === 'salimon-fiction:awakening.s000000')).at('salimon-fiction:awakening.s000000.p00', REFERENCE_EPOCH), unknown('no_orbit'))
})

test('nested bodies share their frames', () => {
  const pair = made.find(records => records.filter(({ kind }) => kind === 'star').length === 2), motion = systemMotion(pair), [a, b] = pair.filter(({ kind }) => kind === 'star'), moons = made.flat().filter(({ kind }) => kind === 'moon')
  for (const days of [0, 1000, 300_000]) {
    // Two stars stay on opposite sides of their common centre.
    const first = motion.between(a.id, motion.id, later(days)), second = motion.between(b.id, motion.id, later(days))
    assert.ok(size(first.positionM.map((value, axis) => value * a.quantities.massKg.value + second.positionM[axis] * b.quantities.massKg.value)) < 1e-6 * size(first.positionM) * a.quantities.massKg.value)
  }
  for (const moon of moons.slice(0, 40)) {
    const system = systemMotion(made.find(records => records[0].id === moon.systemId)), epoch = later(200_000, 1234.5), local = system.between(moon.id, moon.parentId, epoch), { axis, meridian } = system.rotation(moon.id, epoch)
    // The same through the whole galaxy, to the precision of its cells.
    const [far, close] = [system.at(moon.id, epoch), system.at(moon.parentId, epoch)]
    assert.ok(size(minus(offsetBetween(far.position, close.position), local.positionM)) < 0.02)
    assert.ok(size(minus(minus(far.velocityMps, close.velocityMps), local.velocityMps)) < 1e-6)
    // It always shows its planet about the same side.
    assert.ok(dot(meridian, local.positionM) / size(local.positionM) < -0.99 && Math.abs(dot(axis, local.positionM)) < 1e-6 * size(local.positionM))
  }
  // A new process, or a system that was loaded again, gives the same bits.
  const epoch = later(777, 0.25), again = galaxy.bodies(slots[0])
  for (const { id } of made[0].slice(1)) assert.deepEqual(systemMotion(again).at(id, epoch), systemMotion(made[0]).at(id, epoch))
  assert.throws(() => systemMotion(made[0]).at('salimon-fiction:mw1.1_1_1.s0001.a', epoch), unknown('not_in_system'))
})

test('measured motion of the Solar System holds only inside of its samples', async () => {
  const bodies = ['10', '399', '301'], parameters = horizonsAdapter.check({ start: '2000-01-01', stop: '2000-01-02', bodies, stepHours: 12 })
  const pages = bodies.map((code, index) => ({ cursor: String(index), text: readFileSync(join(__dirname, `fixtures/horizons/${code}.json`), 'utf8') }))
  const { records, documents } = await horizonsAdapter.assemble(pages, parameters), open = documents.map(text => JSON.parse(text))
  const motion = systemMotion(records, open.map(openEphemeris)), [sun, earth, moon] = open.map(({ body }) => body), noon = { day: 10_957, nanos: 432e11, scale: 'tt' }
  // At a sample it is the sample.
  const sample = open[1].states[1], at = motion.between(earth, motion.id, noon)
  assert.ok(size(minus(at.positionM, galactocentric(sample.slice(0, 3)))) < 1e-3)
  near(size(motion.between(earth, sun, noon).positionM) / AU_M, 0.98329, 1e-4)
  near(size(motion.between(moon, earth, noon).positionM), 402_448e3, 1e6)
  // Without the sample in the middle the step is twice as long, and it is still close.
  for (const [document, error] of [[open[0], 1], [open[1], 100], [open[2], 50_000]]) {
    const rough = openEphemeris({ ...document, stepS: 86_400, states: [document.states[0], document.states[2]] }).at(noon), fine = openEphemeris(document).at(noon)
    assert.ok(size(minus(rough.positionM, fine.positionM)) < error, `${document.body} ${size(minus(rough.positionM, fine.positionM))}`)
  }
  for (const time of [{ day: 10_956, nanos: 864e11 - 1, scale: 'tt' }, { day: 10_958, nanos: 1, scale: 'tt' }]) assert.throws(() => motion.between(earth, sun, time), unknown('outside_ephemeris'))
})

test('a real star without a measured velocity has no place at another time', () => {
  const state = { frame: 'galactocentric-v1', epoch: REFERENCE_EPOCH, position: SUN, velocityMps: null, basis: 'inferred', from: 'x', errorM: 5 }
  const star = galacticMotion(state, 'star')
  assert.equal(star.at(REFERENCE_EPOCH).errorM, 5)
  assert.throws(() => star.at(later(1)), unknown('no_velocity'))
  const lost = galacticMotion({ ...state, position: galacticPosition([0, 0, 0], [0, 0, 0]) }, 'lost')
  assert.throws(() => lost.at(REFERENCE_EPOCH), unknown('outside_validity'))
})
