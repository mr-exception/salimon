import assert from 'node:assert/strict'
import test from 'node:test'
import type { VisibleEntity, VisibleSnapshot } from '../../core/src/gameplay-network/protocol.ts'
import type { Point2 } from '../../core/src/movement/scout-geometry.ts'
import { flightLoops } from './audio/flightAudio.ts'
import { flightEvent } from './flightFeedback.ts'
import type { OnlineFrame } from './online/session.ts'
import { OnlineSound, onlineFootfall, thrustEffort } from './online/sound.ts'
import { readSnapshot, spotOf, type OnlineFlight } from './online/world.ts'
import { onlineWorlds } from './online/worlds.ts'

const [home] = onlineWorlds
const at = ([x, y]: Point2, frameId: string = home.groundFrame, height = '2741085'): Pick<VisibleEntity, 'position' | 'revision'> =>
  ({ revision: '0', position: { frameId, cells: ['0', '0', '0'], offsets: [String(x), height, String(y)] } })
const job = { id: 1, recipeId: 'ration', progress: .5, paused: false }
const ship = { id: 'scout', chargeJ: 5, fabricator: { job }, bench: { job: { ...job, paused: true }, output: { jobId: 7, recipeId: 'x' } } }

function frame({ point = [0, 4.6], outside = false, self = {}, tick = 1, scout = {}, walking = false }: {
  point?: Point2; outside?: boolean; self?: object; tick?: number; scout?: Partial<VisibleEntity>; walking?: boolean
}): OnlineFrame {
  const view = readSnapshot({ tick: String(tick), epochS: 0, catalogRevision: home.revision, entities: [
    { id: 'scout', kind: 'ship', door: 'open', ...at([-30, 0]), ...scout },
    { id: 'rock', kind: 'object', deposit: { itemId: 'biomass', remaining: 3 }, ...at([0, 40]) },
    { id: 'me', kind: 'character', posture: 'standing', ...at(point, outside ? undefined : 'ship:scout') },
  ], self: { characterId: 'me', lastProcessedInputSequence: '0', podId: 'pod-1', ...self } as NonNullable<VisibleSnapshot['self']> })
  const own = { id: 'me', own: true, posture: 'standing', facing: 0, walking, spot: spotOf(view.characters.get('me')!.place, view)! } as const
  return { view, own, characters: [own] }
}

test('the cabin sounds like the machines that Core reports as running', () => {
  const sound = new OnlineSound()
  const working = sound.hear(frame({ self: { ship } }), 0)
  assert.deepEqual(Object.entries(working.loops).flatMap(([id, source]) => source ? [id] : []), ['scoutCore', 'scoutFabricator', 'scoutCockpit', 'scoutVentilation'])
  assert.deepEqual(working.completedJobs, [undefined, 7])
  const dark = sound.hear(frame({ self: { ship: { ...ship, chargeJ: 0, fabricator: { job: { ...job, paused: true } } } } }), 0)
  assert.equal(Object.values(dark.loops).some(Boolean), false)
  // A guest does not learn what runs in this ship.
  const guest = sound.hear(frame({}), 0)
  assert.deepEqual([guest.inside, guest.loops, guest.completedJobs], [true, {}, undefined])
})

test('outside only the door in reach can be heard, and it names its Scout', () => {
  const sound = new OnlineSound()
  const near = sound.hear(frame({ outside: true, point: [-30, 6.4], scout: { door: 'closed' } }), 0)
  assert.deepEqual([near.inside, near.loops, near.door, near.doorId], [false, {}, 'closed', 'scout'])
  assert.equal(near.doorPosition?.cutoffHz, 780)
  const far = sound.hear(frame({ outside: true, point: [0, 40], self: { gathering: { targetId: 'rock', progress: 0 } }, tick: 9 }), 0)
  assert.deepEqual([far.doorPosition, far.doorId], [undefined, undefined])
  assert.deepEqual(far.gathering, { id: 'rock', kind: 'biological', work: 9 })
})

test('steps follow the drawn walk and skip relocations, corrections and flights', () => {
  const world = (nowMs: number, y: number, extra = {}) => ({ tick: 1, nowMs, spot: { space: 'ground', point: [0, y] as const }, walking: true, indoors: false, ...extra })
  assert.deepEqual(onlineFootfall(world(0, 0), world(16, .06), .5), { remainder: .56 })
  assert.equal(onlineFootfall(world(0, 0), world(16, .06), .65).cue?.id, 'stepRegolith')
  assert.equal(onlineFootfall(world(0, 0), world(16, .06, { indoors: true }), .65).cue?.id, 'stepDeck')
  assert.deepEqual(onlineFootfall(world(0, 0), world(0, 0), .65), { remainder: .65 })
  assert.deepEqual(onlineFootfall(world(0, 0), world(16, 5), .65), { remainder: 0 })
  assert.deepEqual(onlineFootfall(world(0, 0), world(16, .06, { walking: false }), .65), { remainder: 0 })
  assert.deepEqual(onlineFootfall(world(0, 0), world(16, .06, { spot: { space: 'scout', point: [0, 0] } }), .65), { remainder: 0 })
})

const { radiusM, muM3PerS2 } = home.planet
const flight = (heightM: number, up: number, status: OnlineFlight['status'] = 'takeoff'): OnlineFlight =>
  ({ status, altitudeM: heightM, speedMps: Math.abs(up), positionM: [0, radiusM + heightM, 0], velocityMps: [0, up, 0], heading: [0, 1, 0] })

test('thrust is what gravity does not explain', () => {
  const gravity = muM3PerS2 / radiusM ** 2, seconds = 1 / 30
  assert.ok(Math.abs(thrustEffort(flight(0, 0), flight(0, 0), seconds, home.planet) - .5) < 1e-9, 'hovering')
  assert.equal(thrustEffort(flight(0, 0), flight(0, -gravity * seconds), seconds, home.planet), 0, 'falling')
  assert.equal(thrustEffort(flight(0, 0), flight(0, 100), seconds, home.planet), 1)
  assert.equal(thrustEffort(flight(0, 0), flight(0, 100), 5, home.planet), 0, 'after a gap')
})

test('a flight starts its engine once, thrusts, coasts and touches down', () => {
  const sound = new OnlineSound()
  const away = (heightM: number, up: number, status: OnlineFlight['status']) => ({ ...at([0, 0], 'planet', String(radiusM + heightM)), door: 'closed' as const,
    flight: { status, velocity: [0, up, 0] as const, heading: [0, 1, 0] as const } })
  const hear = (tick: number, scout: Partial<VisibleEntity> = {}) => sound.hear(frame({ tick, scout }), tick).flight
  hear(1)
  const landed = hear(2), startup = hear(4, away(0, 0, 'takeoff'))
  assert.equal(flightEvent(landed, startup), 'startup')
  hear(38, away(0, 0, 'takeoff'))
  const lift = hear(40, away(0, 0, 'takeoff'))
  assert.equal(lift.phase, 'lift')
  assert.ok(flightLoops(lift, true)?.flightDrive)
  const gravity = muM3PerS2 / (radiusM + 1e5) ** 2
  hear(50, away(1e5, 0, 'landing'))
  const waiting = hear(52, away(1e5, -gravity / 30, 'landing'))
  assert.deepEqual([waiting.phase, flightLoops(waiting, true)], ['coast', undefined])
  assert.equal(hear(54, away(1e5, 0, 'landing')).phase, 'reverse')
  const descent = hear(56, away(20, -1, 'landing'))
  assert.equal(flightEvent(descent, hear(58)), 'touchdown')
  // Someone who enters a flying Scout, or leaves it for a landed one, hears neither.
  const joined = new OnlineSound().hear(frame({ scout: away(0, 0, 'takeoff') }), 0).flight
  assert.equal(joined.phase, 'coast')
  assert.equal(flightEvent(descent, new OnlineSound().hear(frame({}), 0).flight), undefined)
})

test('warnings and music use what the player already sees', () => {
  const { warnings, music } = new OnlineSound().hear(frame({ self: { vitals: { health: 40, hunger: 0, fatigue: .1 } } }), 0)
  assert.deepEqual(warnings.map(({ id, level }) => [id, level]), [['hunger', 'warning'], ['fatigue', 'advisory'], ['health', 'critical']])
  assert.deepEqual([music.knownDanger, music.travelling], [true, false])
})

test('hazards warn by what they do now, and only worn modules count', () => {
  const module = (id: string, remaining: string, suitId = 'suit') => ({ id, definitionId: 'module:radiation:t1', remaining, location: { kind: 'installed', suitId, slot: 0 } })
  const gear = [{ id: 'suit', definitionId: 'suit:basic', remaining: '1000/1', location: { kind: 'equipped' } },
    { id: 'spare', definitionId: 'suit:basic', remaining: '1000/1', location: { kind: 'inventory' } }, module('worn', '99/2'), module('unused', '1/1', 'spare')]
  const heard = (exposure: object) => new OnlineSound().hear(frame({ outside: true, self: { vitals: { health: 200, hunger: 1, fatigue: 1 }, cargo: { gear },
    climate: { temperatureC: -20, radiation: 1, toxicity: 0 }, exposure } }), 0).warnings.map(({ id, level }) => [id, level])
  assert.deepEqual(heard({ radiation: 30, poison: 0, harm: ['temperature'] }), [['live-exposure', 'warning'], ['exposure-buildup', 'advisory'], ['module-wear', 'warning']])
  assert.deepEqual(heard({ radiation: 100, poison: 0, harm: ['radiation'] }), [['live-exposure', 'warning'], ['module-wear', 'warning']])
})
