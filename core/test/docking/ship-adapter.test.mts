import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { test } from 'node:test'
import { createRelativeFlight, type RelativeFlightState, type TargetSample } from '../../../client/src/flightPhysics/relativeFlight.ts'
import { validatePowerLedger } from '../../../client/src/flightPhysics/powerLedger.ts'
import { freshModule, type ModuleDefinition } from '../../../client/src/moduleProgression.ts'
import type { Vec3 } from '../../../client/src/math.ts'
import type { openShipDocking as OpenShipDocking, ShipDockingWorld } from '../../src/docking/ship-adapter.ts'

const require = createRequire(import.meta.url)
const { openShipDocking } = require('../../dist/docking/ship-adapter') as { openShipDocking: typeof OpenShipDocking }
const { fixture, command } = require('../characters/fixture.cjs')
const zero: Vec3 = [0, 0, 0]
const heading: Vec3 = [1, 0, 0]
const up: Vec3 = [0, 1, 0]
const rotation = { heading, up, omega: zero }
const module: ModuleDefinition = { id: 'fixture-thruster', kind: 'thruster', baseDurability: '1000000/1', wearPerUnit: '1/1' }
const actuation = { aheadWatts: 1500, reverseWatts: 900, rotationWatts: 180, torqueNm: 450, maxAngularSpeedRadS: 2, priority: 1, module }
const tuning = { positionGain: .8, velocityGain: 1.7, orientationGain: 3, approachSpeedMps: 4, alignmentRad: .35,
  positionToleranceM: .12, velocityToleranceMps: .06, orientationToleranceRad: .03, angularVelocityToleranceRadS: .03 }
const source = { bodyId: 'ship-a', portId: 'port-a' }
const target = { bodyId: 'ship-b', portId: 'port-b' }
const program = { id: 'terminal-approach', kind: 'rendezvous', targetId: target.bodyId,
  targetLocalOffsetM: [0, 0, -5] as Vec3, clearanceM: 1 } as const
const sample = (_id: string, tick: number, epochS: number): TargetSample => ({
  id: target.bodyId, tick, epochS, frameId: 'fixture-inertial', radiusM: 2, positionM: zero,
  velocityMps: zero, accelerationMps2: zero, rotation, angularAccelerationRadS2: zero,
})
const environment = { target: sample, checkEpoch: () => {}, gravity: () => zero, sweep: () => null }
const flight = createRelativeFlight(environment, actuation, tuning)

test('paid game flight feeds the real ship docking transaction, including refusal, replay and unforced release', async t => {
  const { db, authority } = await fixture(t)
  const initial: RelativeFlightState = { tick: 0, flight: { frameId: 'fixture-inertial', epochS: 0,
    positionM: [-8, 0, 0], velocityMps: [.5, 0, 0], massKg: 100 }, rotation, inertiaKgM2: 100, hullRadiusM: 1,
    power: { version: 1, revision: 0, capacityQ: 101000, freeQ: 100000, safetyQ: 1000, safetyTargetQ: 1000, reservations: [] },
    actuator: freshModule(module), program: null }
  const admitted = flight.admit(initial, program, 50000, 1400)
  assert.equal(admitted.feasible, true)
  let state = admitted.state
  let terminal
  let fundedQ = 0
  let requestedQ = 0
  while (state.program && state.tick < 1400) {
    terminal = flight.step(state, state.tick + 1)
    state = terminal.state
    fundedQ += terminal.fundedQ
    requestedQ += terminal.requestedQ
  }
  assert.equal(terminal?.outcome, 'complete')
  assert.equal(state.program, null)
  assert.deepEqual(state.rotation.heading, heading)
  assert.deepEqual(state.rotation.up, up)
  assert.ok(fundedQ > 0)
  assert.equal(fundedQ, requestedQ)
  assert.equal(validatePowerLedger(initial.power) - validatePowerLedger(state.power), fundedQ)
  assert.equal(state.power.safetyQ, initial.power.safetyQ)
  assert.equal(state.actuator.durability, (1000000 - fundedQ) + '/1')

  const noBudget: RelativeFlightState = { ...admitted.state, power: { ...admitted.state.power,
    reservations: admitted.state.power.reservations.map(item => ({ ...item, remainingQ: 0 })) } }
  const short = flight.step(noBudget, 1)
  const aborted = createRelativeFlight({ ...environment, target: () => null }, actuation, tuning).step(admitted.state, 1)
  assert.equal(short.outcome, 'insufficient-energy')
  assert.ok(short.requestedQ > short.fundedQ)
  assert.equal(aborted.outcome, 'target-lost')
  assert.equal(aborted.fundedQ, 0)
  assert.deepEqual(aborted.state.flight.velocityMps, initial.flight.velocityMps)

  const pose = (position: Vec3, velocity: Vec3, angularVelocity: Vec3) => ({
    version: 1 as const, kind: 'open-space' as const, regionId: 'outpost', supportId: 'fixture-inertial',
    gravityModelId: 'fixture-gravity', position, velocity, angularVelocity, orientation: [0, 0, 0, 1] as const,
  })
  const targetPose = pose(zero, zero, zero)
  const { intent: _intent, ...base } = command('latch')
  const context = { ...base, tick: { tick: String(state.tick), fence: base.tick.fence } }
  const request = { source, target, approachId: program.id }
  function contact(id: string, selected: RelativeFlightState, outcome: 'complete' | 'insufficient-energy' | 'aborted',
      requestedQ: number, fundedQ: number) {
    const tick = { tick: String(selected.tick), fence: context.tick.fence }
    const sourcePose = pose(selected.flight.positionM, selected.flight.velocityMps, selected.rotation.omega)
    const mount = { tick, bodyKind: 'ship' as const, operational: true, occupied: false, interfaceId: 'fixture-port', localUp: up }
    return { _id: id, source: { ...mount, ...source, body: sourcePose, localOffsetM: zero, localOutward: heading },
      target: { ...mount, ...target, body: targetPose, localOffsetM: [-5, 0, 0] as Vec3, localOutward: [-1, 0, 0] as Vec3 },
      approach: { operationId: id, tick, source: { ...source, pose: sourcePose }, target: { ...target, pose: targetPose },
        outcome, requestedQ, fundedQ }, passageId: 'fixture-passage',
      limits: { separationM: .2, relativeSpeedMps: .08, relativeRotationRadS: .03, axisErrorRad: .03, rollErrorRad: .03 } }
  }
  const good = contact(program.id, state, 'complete', requestedQ, fundedQ)
  const record = db.collection('fixture_funded_terminal')
  await record.insertMany([good, contact('underfunded', short.state, 'insufficient-energy', short.requestedQ, short.fundedQ),
    contact('aborted', aborted.state, 'aborted', aborted.requestedQ, aborted.fundedQ)])
  const constraints = db.collection('fixture_constraints')
  const releases = db.collection('fixture_detached_motion')
  let canAttach = false
  const world: ShipDockingWorld = {
    ...authority(db),
    async lockTerminalContact(_context, wanted, session) {
      return record.findOneAndUpdate({ _id: wanted.approachId }, { $inc: { reads: 1 } }, { session, returnDocument: 'after' })
    },
    async installConstraint(_context, link, session) {
      await constraints.insertOne({ _id: link._id, source: good.source.body, target: good.target.body, passageClear: true }, { session })
      return canAttach
    },
    async lockAttachedShips(_context, link, session) {
      return constraints.findOneAndUpdate({ _id: link._id }, { $inc: { reads: 1 } }, { session, returnDocument: 'after' })
    },
    async releaseConstraint(_context, link, release, session) {
      await releases.insertOne({ _id: link._id, source: release.source.detached, target: release.target.detached }, { session })
      return (await constraints.deleteOne({ _id: link._id }, { session })).deletedCount === 1
    },
  }
  const docking = openShipDocking(db, world)
  for (const approachId of ['underfunded', 'aborted']) {
    await assert.rejects(docking.latch({ ...context, operationId: approachId, tick: { ...context.tick, tick: '1' } },
      { ...request, approachId }), /No verified funded/)
  }
  assert.equal(await constraints.countDocuments(), 0)
  assert.equal(await db.collection('docking_port_occupancy').countDocuments(), 0)
  await record.updateOne({ _id: program.id }, { $set: { 'target.body.position': [0, 0, .01] } })
  await assert.rejects(docking.latch(context, request), /No verified funded/)
  await record.replaceOne({ _id: program.id }, good)

  const consumed = db.collection('docking_consumed_approaches')
  await assert.rejects(docking.latch(context, request), /Docking constraint changed/)
  assert.equal(await consumed.countDocuments(), 0)
  assert.equal(await constraints.countDocuments(), 0)
  canAttach = true
  const link = await docking.latch(context, request)
  const replay = openShipDocking(db, world)
  assert.deepEqual(await replay.latch(context, request), link)
  await assert.rejects(replay.latch(context, { ...request, approachId: 'aborted' }), /conflicts with committed intent/)
  assert.equal((await record.findOne({ _id: program.id })).reads, 1)
  assert.equal(await constraints.countDocuments(), 1)
  await constraints.updateOne({ _id: link._id }, { $set: { passageClear: false } })
  const releaseContext = { ...context, operationId: 'release' }
  await assert.rejects(replay.undock(releaseContext, link._id), /No verified docking release/)
  assert.equal(await releases.countDocuments(), 0)
  await constraints.updateOne({ _id: link._id }, { $set: { passageClear: true } })
  assert.deepEqual(await replay.undock(releaseContext, link._id), { dockId: link._id })
  assert.deepEqual(await replay.undock(releaseContext, link._id), { dockId: link._id })
  assert.deepEqual(await releases.findOne({ _id: link._id }),
    { _id: link._id, source: good.source.body, target: good.target.body })
  assert.equal(await constraints.countDocuments(), 0)
  assert.equal(await db.collection('docking_port_occupancy').countDocuments(), 0)
  await assert.rejects(replay.latch({ ...context, operationId: 'reuse-consumed-approach' }, request), /approach already consumed/)
  assert.equal(await constraints.countDocuments(), 0)
  assert.equal(await consumed.countDocuments(), 1)
  t.diagnostic(`fixture paid ${fundedQ} quanta over ${state.tick} ticks, with unchanged protected power`)
})
