import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import motionSource from '../../core/src/world/publications/starter-zone-s000007-motion-v4.json' with { type: 'json' }
import { openVesperMotionSource } from '../../core/src/world/vesper-motion-source.ts'
import { add, cross, dot, length, scale, sub, type Vec3 } from './math.ts'
import { coastedM, coastingPath, coasts, cockpitWorld, planetPath, PLANET_ID, SHIP_ID, STAR_ID, STATION_ID } from './online/cockpitWorld.ts'
import type { OnlineFlight } from './online/world.ts'
import { telemetry, visibleObject } from './worldView/model.ts'
import { onlineWorlds } from './online/worlds.ts'

const [home] = onlineWorlds, { planet: { radiusM, muM3PerS2 } } = home, station = home.station!
const [planetBody, starBody] = ['salimon-fiction:awakening.s000007.p00', 'salimon-fiction:awakening.s000007.star'] as const
const scanner = { bodies: [planetBody, starBody], powered: true, chart: { bodies: '0', routes: '0' }, contacts: [] }
const nowMs = Date.UTC(2027, 1, 3, 4, 5, 6)
/** Core sends this with its snapshots. */
const epochS = nowMs / 1000 - motionSource.reference_unix_seconds
const near = (a: Vec3, b: Vec3, withinM: number) => assert.ok(length(sub(a, b)) <= withinM, `${a} is not ${b}`)
const flight = (positionM: Vec3, velocityMps: Vec3, status: OnlineFlight['status'] = 'orbit', heading: Vec3 = [0, 1, 0]): OnlineFlight =>
  ({ status, positionM, velocityMps, heading, altitudeM: length(positionM) - radiusM, speedMps: length(velocityMps) })

test('the planet, its ridges and its star stand where Core has them', async () => {
  const [world, motion] = ['starter-zone-s000007-v4', 'starter-zone-s000007-motion-v4'].map(name =>
    readFileSync(new URL(`../../core/src/world/publications/${name}.json`, import.meta.url), 'utf8')) as [string, string]
  const digest = (text: string) => createHash('sha256').update(text.trimEnd()).digest('hex')
  const core = await openVesperMotionSource(world, motion, { worldDigest: digest(world), motionDigest: digest(motion) })
  const shown = cockpitWorld({ world: home, positionM: [4, radiusM, -7], scanner }, epochS)
  const seconds = nowMs / 1000 + 69.184
  const sample = core.sample({ day: Math.floor(seconds / 86_400), nanos: Math.round(seconds % 86_400 * 1e9), scale: 'tt' })
  const planet = visibleObject(shown, PLANET_ID)!, star = visibleObject(shown, STAR_ID)!
  assert.equal(planet.radiusM, sample.bodies[0]!.radiusM)
  assert.equal(star.radiusM, sample.bodies[1]!.radiusM)
  near(star.positionM, sample.bodies[1]!.centerM, 1000)
  near(star.velocityMps, scale(sample.originVelocityMps, -1), .01)
  assert.equal(planet.ridges!.phase, Number(core.terrain.seed >> 32n) / 2 ** 32)
  // The planet's path closes and keeps its published distance to the star.
  const { positionsM } = planetPath(home, shown)
  near(positionsM[0]!, [0, 0, 0], 1)
  near(positionsM.at(-1)!, [0, 0, 0], 1000)
  for (const position of positionsM) assert.ok(Math.abs(length(sub(position, star.positionM)) / length(star.positionM) - 1) < 1e-9)
})

test('a Scout is shown at its site, or where Core flies it', () => {
  const parked = cockpitWorld({ world: home, positionM: [4, radiusM, -7], scanner }, epochS)
  assert.deepEqual(parked.ship.positionM, [4, radiusM, -7])
  near(parked.ship.attitude!.ahead, [0, 0, -1], 1e-12)
  // Anywhere else its roof points away from the planet and its bow along the axes of that ground.
  const far = cockpitWorld({ world: home, positionM: scale([.6, 0, .8], radiusM) }, epochS).ship.attitude!
  assert.ok(dot(far.up, [.6, 0, .8]) > .999999 && Math.abs(dot(far.ahead, far.up)) < 1e-12)
  assert.equal(telemetry(parked, visibleObject(parked, PLANET_ID)!).relativeSpeedMps, 0)
  for (const heading of [[0, 1, 0], [1, 0, 0], [0, 0, 1], [0, -1, 0]] as const) {
    const state = flight([0, radiusM + 5000, 0], [30, 0, 0], 'takeoff', heading), { ship } = cockpitWorld({ world: home, positionM: state.positionM, flight: state }, epochS)
    assert.deepEqual([ship.positionM, ship.velocityMps, ship.attitude!.ahead], [state.positionM, state.velocityMps, heading])
    assert.ok(Math.abs(length(ship.attitude!.up) - 1) < 1e-12 && Math.abs(dot(ship.attitude!.up, heading)) < 1e-12)
  }
})

test('the coasting path is the one that gravity gives', () => {
  const at: Vec3 = [0, radiusM + 200_000, 0], round = Math.sqrt(muM3PerS2 / length(at))
  const follow = (start: Vec3, velocity: Vec3) => {
    // A small-step integration of the same gravity must stay on the drawn conic.
    const path = coastingPath({ positionM: start, velocityMps: velocity }, home.planet).positionsM
    let position = start, speed = velocity
    const pull = (from: Vec3) => scale(from, -muM3PerS2 / length(from) ** 3)
    for (let step = 0; step < 4000 && length(position) >= radiusM; step++) {
      speed = add(speed, scale(pull(position), .25)); position = add(position, scale(speed, .5)); speed = add(speed, scale(pull(position), .25))
      if (step % 500) continue
      const nearest = Math.min(...path.slice(1).map((end, index) => {
        const from = path[index]!, leg = sub(end, from)
        const share = Math.max(0, Math.min(1, dot(sub(position, from), leg) / dot(leg, leg)))
        return length(sub(position, add(from, scale(leg, share))))
      }))
      assert.ok(nearest < 1000, `${nearest} m off after ${step} steps`)
    }
    return path
  }
  const circle = follow(at, [round, 0, 0])
  for (const point of circle) assert.ok(Math.abs(length(point) - length(at)) < 1)
  near(circle.at(-1)!, at, 1)
  const ellipse = follow(at, [round * 1.1, 40, 0])
  near(ellipse.at(-1)!, at, 1)
  assert.ok(Math.abs(dot(ellipse[90]!, cross(at, [round, 0, 0]))) < 1e6, 'stays in its plane')
  const falling = follow(at, [round * .5, 0, 0])
  assert.ok(falling.length < 300 && Math.abs(length(falling.at(-1)!) - radiusM) < 1, 'ends on the ground')
  const leaving = follow(at, [round * 2, 0, 0])
  assert.ok(leaving.length < 300 && length(leaving.at(-1)!) < radiusM * 51)
  assert.deepEqual(coastingPath({ positionM: at, velocityMps: [0, -30, 0] }, home.planet), { id: SHIP_ID, kind: 'ship', positionsM: [] })
})

test('no path is promised while a program or the ground holds the Scout', () => {
  assert.deepEqual((['takeoff', 'orbit', 'landing', 'drifting', 'down'] as const).map(status => coasts(flight([0, radiusM, 0], [0, 0, 0], status))),
    [false, true, false, true, false])
  assert.equal(coasts(undefined), false)
})

test('the cockpit shows nothing that the scanner has not found, and does not name unknown objects', () => {
  const at: Vec3 = [0, radiusM, 0], contact = (id: string, rest: object) => ({ id: 'contact:' + id, positionM: [30, radiusM, 0] as Vec3, ageS: 5, as: 'ship' as const, ...rest })
  assert.deepEqual(cockpitWorld({ world: home, positionM: at }, epochS).contacts, [])
  assert.deepEqual(cockpitWorld({ world: home, positionM: at, scanner: { ...scanner, bodies: [starBody] } }, epochS).contacts.map(({ id }) => id), [STAR_ID])
  const { contacts } = cockpitWorld({ world: home, positionM: at, scanner: { ...scanner, contacts: [contact('0a1b', {}), contact('0a1c', { velocity: [0, 0, 9] }),
    contact('0a1d', { as: 'wreck' }), contact('0a1e', { as: 'unknown' }), contact('0a1f', { as: 'wreck', velocity: [0, 0, 9] })] } }, epochS)
  assert.deepEqual(contacts.slice(2).map(({ label }) => label), ['Landed Scout A1B', 'Flying Scout A1C', 'Wreck A1D', 'Unknown object A1E', 'Wreck in orbit A1F'])
  assert.deepEqual(contacts.slice(2).map(({ attitude, velocityMps: [, , z] }) => [!!attitude, z]), [[true, 0], [false, 9], [true, 0], [false, 0], [false, 9]])
})

test('a ship close enough to see is shown once, as it is now, while others stay where the pulse found them', () => {
  // Both circle at 3.4 km/s, and the pulse is four seconds old.
  const distanceM = radiusM + 100_000, speedMps = Math.sqrt(muM3PerS2 / distanceM), at = (angle: number): Vec3 => [distanceM * Math.sin(angle), distanceM * Math.cos(angle), 0]
  const along = (angle: number): Vec3 => [speedMps * Math.cos(angle), -speedMps * Math.sin(angle), 0], turned = 4 * speedMps / distanceM
  const contact = (id: string, angle: number) => ({ id: 'contact:' + id, as: 'ship' as const, positionM: at(angle - turned), velocity: along(angle - turned), ageS: 4 })
  const place = at(50 / distanceM), scout = { world: home, positionM: at(0), flight: flight(at(0), along(0)), scanner: { ...scanner, contacts: [contact('0a1b', 50 / distanceM), contact('0a1c', .1)] },
    beside: [{ id: 'other', space: 'other', at: [0, 0] as const, positionM: place, closed: true, flight: flight(place, along(0)) }] }
  const [other, ...contacts] = cockpitWorld(scout, epochS).contacts.slice(2)
  assert.deepEqual([other!.label, other!.positionM, other!.attitude?.ahead], ['Scout beside you', place, [0, 1, 0]])
  assert.deepEqual(contacts.map(({ label, positionM }) => [label, positionM]), [['Flying Scout A1C', at(.1 - turned)]])
  near(coastedM(contact('0a1c', .1), home.planet), at(.1), 1)

  // Two docked Scouts are drawn aft to aft, whichever way the flight heads.
  const [beside] = scout.beside, apart = add(at(0), [0, 0, 11.3])
  const pair = cockpitWorld({ ...scout, flight: { ...scout.flight, status: 'docked', dockedTo: 'other' }, beside: [{ ...beside, positionM: apart }] }, epochS)
  assert.deepEqual([pair.ship, pair.contacts[2]!].map(({ label, attitude }) => [label, attitude!.ahead.map(Math.round), attitude!.up]),
    [['Your Scout', [0, 0, -1], [0, 1, 0]], ['Docked Scout', [0, 0, 1], [0, 1, 0]]])
  // An abandoned Scout looks and is called different.
  const named = (dockedTo?: string) => cockpitWorld({ ...scout, flight: { ...scout.flight, ...(dockedTo && { dockedTo }) }, beside: [{ ...beside, wreck: true }] }, epochS).contacts[2]!
  assert.deepEqual([named(), named('other')].map(({ label, wreck }) => [label, wreck]), [['Wreck beside you', true], ['Docked wreck', true]])
})

test('the station is drawn on its published way, and right behind a Scout that is docked with it', () => {
  const now = station.poseAt(epochS), before = station.poseAt(epochS - 4)
  const found = { id: 'contact:0a1b', as: 'station' as const, positionM: before.positionM, velocity: before.velocityMps, ageS: 4 }
  const [seen] = cockpitWorld({ world: home, positionM: [0, radiusM, 0], scanner: { ...scanner, bodies: [], contacts: [found] } }, epochS).contacts
  assert.deepEqual([seen!.label, seen!.station, seen!.attitude!.up], ['Station', true, now.heading])
  near(seen!.positionM, now.positionM, .2)

  // The report about the Scout is a little older than the picture, and both still fit together.
  for (const { id } of station.ports) {
    const side = station.sideOf(now, id), at = add(before.positionM, scale(side, 11.95))
    const docked = { ...flight(at, before.velocityMps, 'docked', now.heading), port: id }
    const { ship, contacts } = cockpitWorld({ world: home, positionM: at, flight: docked, scanner: { ...scanner, bodies: [], contacts: [found] } }, epochS)
    assert.deepEqual(contacts.map(({ id }) => id), [STATION_ID])
    near(contacts[0]!.positionM, before.positionM, 1e-6)
    near(ship.attitude!.ahead, side, 1e-6)
  }
})
