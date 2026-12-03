import { test } from 'node:test'
import assert from 'node:assert/strict'
import { flightLoops } from './audio/flightAudio.ts'
import { canDisturbGround, flightEvent, observeFlight } from './flightFeedback.ts'
import { geologicalDefinition } from './planetDefinition.ts'
import { startingScoutLocation, surfaceScoutLocation, transitionScout } from './scoutLocation.ts'
import { TAKEOFF_TICKS } from './takeoff.ts'

const parked = startingScoutLocation()
const launch = transitionScout({ ...parked, boardingDoor: 'closed' }, { kind: 'begin-takeoff' })
const launchAt = (age: number) => observeFlight({ ...launch, ship: { ...launch.ship, tick: launch.launch!.startTick + age } })

test('admitted launch has one startup, a normalized lift envelope and silence while coasting', () => {
  const start = launchAt(0)
  assert.deepEqual(start, { phase: 'startup', effort: 0, bound: false })
  assert.equal(flightEvent(observeFlight(parked), start), 'startup')
  assert.equal(flightEvent(start, launchAt(10)), undefined)
  const lift = launchAt(TAKEOFF_TICKS / 2)
  assert.deepEqual(lift, { phase: 'lift', effort: 1, bound: false })
  assert.equal(flightLoops(lift, true)?.flightDrive?.level, .7)
  assert.equal(flightLoops(lift, false), undefined)
  const airborne = { ...launch, launch: null, ship: { ...launch.ship, mode: 'flying' as const, velocityMps: [90, 0, 0] as const } }
  assert.equal(observeFlight(airborne).phase, 'coast')
  assert.equal(flightLoops(observeFlight(airborne), true), undefined)
  const thrust = observeFlight({ ...airborne, ship: { ...airborne.ship, throttle: -80 } })
  assert.deepEqual(thrust, { phase: 'reverse', effort: .4, bound: false })
  assert.ok(Math.abs(flightLoops(thrust, true)!.flightDrive!.level! - .28) < 1e-12)
})

test('touchdown requires a validated surface and only loose regolith permits dust', () => {
  const landing = { phase: 'landing', effort: 0, bound: false } as const
  assert.equal(flightLoops(landing, true)?.flightLanding?.level, .19)
  assert.equal(flightLoops(landing, false), undefined)
  assert.equal(flightEvent(landing, observeFlight(parked)), 'touchdown')
  assert.equal(flightEvent(launchAt(359), observeFlight(parked)), undefined)
  assert.equal(flightEvent(landing, observeFlight({ ...parked, binding: null })), undefined)
  assert.equal(canDisturbGround(parked), false)
  const { bodyId, version, digest, radiusM } = geologicalDefinition('vesper-moon')
  const definition = { bodyId, version, digest }
  const loose = surfaceScoutLocation({ bodyId, radialM: [-(radiusM + 5), 0, 0], yaw: 0, definition })
  const ice = surfaceScoutLocation({ bodyId, radialM: [0, radiusM + 5, 0], yaw: 0, definition })
  assert.equal(canDisturbGround(loose), true)
  assert.equal(canDisturbGround(ice), false)
  assert.equal(canDisturbGround({ ...loose, binding: null }), false)
})
