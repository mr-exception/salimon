import assert from 'node:assert/strict'
import { test } from 'node:test'
import { initialNavigation, qualification } from '../tests/jumpScenario.ts'
import type { Source } from './flightPhysics/kernel.ts'
import type { Vec3 } from './math.ts'
import { advanceJumpNavigation, scheduleJump } from './jumpNavigation.ts'
import { freshModule } from './moduleProgression.ts'
import { configureEmergency, createEmergencyDriver, type OfflineShip } from './offlineEmergency.ts'
import { advanceJournalledNavigation, appendShipEvents, emptyShipJournal, restoreShipJournal } from './shipJournal.ts'

const thruster = { id: 'fixture-thruster', kind: 'thruster', baseDurability: '100/1', wearPerUnit: '1/100' } as const
const vacuum: Source = { schemaVersion: 1, id: 'vacuum', revision: 1, frameId: 'inertial', originEpochS: 0,
  validFromS: 0, validThroughS: 100, bodies: [] }
const body = { id: 'primary', muM3PerS2: 160_000, radiusM: 100, centerAtEpochM: [0, 0, 0], velocityMps: [0, 0, 0], terrain: [] } as const
const reference = (source: Source) => ({ id: source.id, revision: source.revision, frameId: source.frameId, bodyIds: source.bodies.map(item => item.id) })
const profile = { maximumThrustW: 600, distressW: 10, minimumOrbitClearanceM: 20, maximumOrbitRadiusM: 240,
  velocityToleranceMps: 0.02, thruster }
const drive = createEmergencyDriver(vacuum, reference(vacuum), profile)
const fuel = freshModule(thruster)
const known = new Set(['survey-beacon'])
const pulse = (tick: number) => ({ tick, offline: true, known, environment: qualification.environment,
  alert: { id: 'loss-of-guidance', dependentJumps: ['dependent'] } })

function ship(velocity: Vec3 = [0.5, 0, 0], heading: Vec3 = [-1, 0, 0], position: Vec3 = [200, 0, 0]): OfflineShip {
  const navigation = { ...initialNavigation, rotation: { ...initialNavigation.rotation, heading },
    jump: { ...initialNavigation.jump, position, velocity, forward: heading, massKg: 1,
      power: { version: 1 as const, revision: 0, freeQ: 0, capacityQ: 4_000, safetyQ: 3_000, safetyTargetQ: 3_000,
        reservations: [{ consumerId: 'ordinary-flight', remainingQ: 1_000 }] } } }
  return { navigation, flight: { frameId: 'inertial', epochS: 0, massKg: 1, positionM: position, velocityMps: velocity },
    thruster: fuel, policy: null, journal: emptyShipJournal, active: null, contacted: false }
}

test('offline braking spends only authorized protection, cancels dependents, and reconnects idempotently', () => {
  const initial = ship()
  const environment = qualification.environment
  const installed = { ...initial.navigation, jump: { ...initial.navigation.jump, drive: freshModule(environment.definition) } }
  const intent = { kind: 'manual', lightSeconds: '1/1000000' } as const
  const queue = scheduleJump(scheduleJump(installed, 'owner', 'dependent', 10, intent, environment), 'owner', 'independent', 11, intent, environment)
  const state = { ...initial, navigation: queue }
  const policy = { recovery: 'brake', allowProtected: true, cancelDependentJumps: true, sendDistress: true } as const
  assert.throws(() => configureEmergency(state, 'guest', policy), /owner/)
  const configured = configureEmergency(state, 'owner', policy)
  const fired = drive.advance(configured, pulse(1))
  assert.deepEqual(fired.flight.velocityMps, [0, 0, 0])
  assert.equal(fired.navigation.jump.power.safetyQ, 2970)
  assert.deepEqual(fired.navigation.jump.power.reservations, state.navigation.jump.power.reservations)
  assert.deepEqual(fired.navigation.queue.map(item => item.id), ['independent'])
  assert.equal(fired.navigation.failures.dependent, 'cancelled')
  assert.deepEqual(fired.navigation.jump.passengers, state.navigation.jump.passengers)
  assert.equal(fired.journal.events.some(item => item.kind === 'distress'), false)
  const restored = JSON.parse(JSON.stringify(fired)) as OfflineShip
  assert.deepEqual(restoreShipJournal(restored.journal, known), fired.journal)
  assert.throws(() => drive.advance(restored, pulse(1)), /Unverified/)
  const completed = drive.advance(restored, pulse(2))
  assert.equal(completed.journal.events.at(-1)?.id, 'offline-end:loss-of-guidance')
  assert.equal(drive.advance(completed, pulse(3)).journal.events.length, completed.journal.events.length)
  const denied = drive.advance(configureEmergency(state, 'owner', { ...policy, allowProtected: false }), pulse(1))
  assert.deepEqual(denied.flight.velocityMps, state.flight.velocityMps)
  assert.equal(denied.navigation.jump.power.safetyQ, 3000)
  assert.equal(denied.thruster.durability, fuel.durability)
  assert.deepEqual(denied.journal.events.at(-1), { id: 'offline-end:loss-of-guidance', tick: 1, kind: 'offline', result: 'power-shortfall', chargeQ: 0 })
})

test('a verified single-body capture needs paid impulse and enters the qualified orbit envelope', () => {
  const source = { ...vacuum, id: 'orbital', bodies: [body] }
  const orbital = createEmergencyDriver(source, reference(source), profile)
  const approach = ship([0, 33, 0], [0, -1, 0])
  let state = configureEmergency(approach, 'owner', { recovery: 'orbit', allowProtected: true, cancelDependentJumps: false, sendDistress: false })
  for (let tick = 1; tick <= 15; tick++) state = orbital.advance(state, pulse(tick))
  assert(state.journal.events.some(event => event.kind === 'offline' && event.result === 'orbit-verified'))
  assert(state.journal.events.some(event => event.kind === 'emergency' && event.result === 'thrust' && event.chargeQ > 0))
  assert(Math.hypot(...state.flight.velocityMps) < 33)
  assert.equal(state.contacted, false)
  assert(state.navigation.jump.power.safetyQ < approach.navigation.jump.power.safetyQ)
})

test('reconnect ends an active offline maneuver without a second debit or alert replay', () => {
  const configured = configureEmergency(ship([20, 0, 0]), 'owner', {
    recovery: 'brake', allowProtected: true, cancelDependentJumps: false, sendDistress: false,
  })
  const braking = drive.advance(configured, pulse(1))
  assert.equal(braking.active?.alertId, 'loss-of-guidance')
  assert(braking.navigation.jump.power.safetyQ < configured.navigation.jump.power.safetyQ)
  const stored = JSON.parse(JSON.stringify(braking)) as OfflineShip
  const restored = { ...stored, journal: restoreShipJournal(stored.journal, known) }

  const reconnected = drive.advance(restored, { ...pulse(2), offline: false })
  assert.equal(reconnected.active, null)
  assert.deepEqual(reconnected.flight.velocityMps, braking.flight.velocityMps)
  assert.equal(reconnected.navigation.jump.power.safetyQ, braking.navigation.jump.power.safetyQ)
  assert.deepEqual(reconnected.journal.events.at(-1), {
    id: 'offline-end:loss-of-guidance', tick: 2, kind: 'offline', result: 'authority-ended', chargeQ: 0,
  })
  const replay = drive.advance(reconnected, pulse(3))
  assert.equal(replay.active, null)
  assert.equal(replay.navigation.jump.power.safetyQ, braking.navigation.jump.power.safetyQ)
  assert.strictEqual(replay.journal, reconnected.journal)
})

test('distress is a paid one-shot boundary and never changes pod or passenger custody', () => {
  const initial = ship([0, 0, 0])
  const state = configureEmergency({ ...initial, navigation: { ...initial.navigation, jump: { ...initial.navigation.jump,
    power: { ...initial.navigation.jump.power, capacityQ: 4011, freeQ: 11 } } } }, 'owner',
    { recovery: 'none', allowProtected: false, cancelDependentJumps: false, sendDistress: true })
  const fired = drive.advance(state, pulse(1))
  assert.equal(fired.navigation.jump.power.freeQ, 1)
  assert.equal(fired.navigation.jump.power.safetyQ, 3000)
  assert.deepEqual(fired.navigation.jump.passengers, initial.navigation.jump.passengers)
  assert.equal(fired.journal.events.filter(event => event.kind === 'distress').length, 1)
  assert.equal(drive.advance(fired, pulse(2)).navigation.jump.power.freeQ, 1)
  assert.equal(drive.advance(state, { ...pulse(1), offline: false }).navigation.jump.power.freeQ, 11)
})

test('journal co-commits travel, validates discovery scope, and rejects conflicting or duplicate receipts', () => {
  const env = { ...qualification.environment, destinationReady: true }
  const initialized = { ...initialNavigation, jump: { ...initialNavigation.jump, drive: freshModule(env.definition) } }
  const queued = scheduleJump(initialized, 'owner', 'survey', 1, { kind: 'manual', lightSeconds: '1/1000000' }, env)
  const first = advanceJournalledNavigation({ navigation: queued, journal: emptyShipJournal }, nav => advanceJumpNavigation(nav, 1, qualification), known)
  const arrived = advanceJournalledNavigation(first, nav => advanceJumpNavigation(nav, 2, { ...qualification, environment: env }), known)
  assert.deepEqual(arrived.journal.events.map(event => event.kind), ['departure', 'arrival', 'wear'])
  const discovery = { id: 'discovery:beacon', tick: 3, kind: 'discovery', knownId: 'survey-beacon' } as const
  const updated = appendShipEvents(arrived.journal, [discovery], known)
  assert.strictEqual(appendShipEvents(updated, [discovery], known), updated)
  assert.throws(() => appendShipEvents(updated, [{ ...discovery, tick: 4 }], known), /Conflicting/)
  assert.throws(() => appendShipEvents(updated, [{ ...discovery, id: 'unknown', knownId: 'hidden' }], known), /unavailable/)
  assert.throws(() => restoreShipJournal({ version: 1, events: [discovery, discovery] }, known), /Duplicate/)
})

test('contact leaves a lifecycle handoff instead of granting free recovery', () => {
  const source = { ...vacuum, id: 'surface', bodies: [body] }
  const hazard = createEmergencyDriver(source, reference(source), profile)
  const approach = ship([-120, 0, 0], [1, 0, 0], [101, 0, 0])
  const state = configureEmergency(approach, 'owner', { recovery: 'brake', allowProtected: false, cancelDependentJumps: false, sendDistress: false })
  const resolved = hazard.advance(state, pulse(1))
  assert.equal(resolved.contacted, true)
  assert.equal(resolved.journal.events.at(-1)?.id, 'offline-end:loss-of-guidance')
  assert.deepEqual(resolved.navigation.jump.passengers, state.navigation.jump.passengers)
  assert.equal(resolved.navigation.jump.power.safetyQ, state.navigation.jump.power.safetyQ)
  assert.throws(() => hazard.advance(resolved, pulse(2)), /Unverified emergency tick/)
})
