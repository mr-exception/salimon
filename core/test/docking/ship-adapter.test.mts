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
const { QualificationRegion, seedQualificationRegion } = require('../../dist/checkpoint-qualification/region')
const { openPresence } = require('../../dist/characters/presence')
const { setup } = require('../characters/pod-binding-fixture.cjs')
const { fixture, frame, command } = require('../characters/fixture.cjs')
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
  const { db, authority, runs, seed } = await setup(t, fixture)
  await seed('a', 'online')
  const expiresAt = new Date(Date.now() + 60_000)
  await db.collection('accounts').insertOne({ _id: 'account-a', status: 'active', verificationDeadline: expiresAt })
  await db.collection('sessions').insertOne({ _id: 'dock-session', accountId: 'account-a', expiresAt })
  const characters = db.collection('characters')
  await runs.execute(command('fixture-position'), async records => {
    const positioned = await records.setFrame(await records.run('run-a'),
      { ...frame('ship-local', source.bodyId), position: zero })
    await openPresence(db).change(positioned, null, { state: 'online', sessionId: 'dock-session' }, records.session)
    return { positioned: true }
  })
  const passenger = await characters.findOne({ _id: 'run-a' })
  assert.ok(passenger)
  let ownerNow = 0
  await seedQualificationRegion(db, 'outpost', ownerNow)
  const region = new QualificationRegion(db, 'outpost', () => ownerNow)
  let ownerSample = await region.recover()
  assert.equal(ownerSample.kind, 'active')
  async function advanceOwnerTo(tick: number) {
    const end = Math.ceil(tick * 1000 / 60)
    while (ownerNow < end) {
      ownerNow = Math.min(ownerNow + 1000, end)
      ownerSample = await region.pulse()
      assert.equal(ownerSample.kind, 'active')
    }
    assert.equal(ownerSample.tick, String(tick))
  }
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
  const context = { ...base, tick: { tick: String(state.tick), fence: ownerSample.fence } }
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
  const crossings = db.collection('fixture_crossing_motion')
  let canAttach = false
  let crossingAllowed = false
  const actorGate = authority(db)
  const world: ShipDockingWorld = {
    ...actorGate,
    async authorize(command, session) {
      return command.tick.tick === ownerSample.tick && command.tick.fence === ownerSample.fence &&
        await region.guardFixtureWrite(command.regionId, ownerSample, session) &&
        await actorGate.authorize(command, session)
    },
    async lockTerminalContact(_context, wanted, session) {
      return record.findOneAndUpdate({ _id: wanted.approachId }, { $inc: { reads: 1 } }, { session, returnDocument: 'after' })
    },
    async installConstraint(_context, link, session) {
      await constraints.insertOne({ _id: link._id, source: good.source.body, target: good.target.body, passageClear: true }, { session })
      return canAttach
    },
    async cross(_context, link, run, session) {
      if (!crossingAllowed || run.frame.supportId !== link.source.bodyId) return null
      const attached = await constraints.findOneAndUpdate({ _id: link._id, passageClear: true },
        { $inc: { crossings: 1 } }, { session, returnDocument: 'after' })
      if (!attached) return null
      // Both fixture bases are identity. Preserve the inertial position across the change of support.
      const [sx, sy, sz] = attached.source.position
      const [tx, ty, tz] = attached.target.position
      const [x, y, z] = run.frame.position
      const positionM: Vec3 = [sx + x, sy + y, sz + z]
      await crossings.insertOne({ _id: link._id, positionM, velocityMps: attached.source.velocity }, { session })
      return { ...frame('ship-local', link.target.bodyId), position: [positionM[0] - tx, positionM[1] - ty, positionM[2] - tz] }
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
  await advanceOwnerTo(1)
  for (const approachId of ['underfunded', 'aborted']) {
    await assert.rejects(docking.latch({ ...context, operationId: approachId, tick: { ...context.tick, tick: '1' } },
      { ...request, approachId }), /No verified funded/)
  }
  assert.equal(await constraints.countDocuments(), 0)
  assert.equal(await db.collection('docking_port_occupancy').countDocuments(), 0)
  await assert.rejects(docking.latch(context, request), /not authorized/)
  await advanceOwnerTo(state.tick)
  await assert.rejects(docking.latch({ ...context, tick: { ...context.tick, tick: '1' } }, request), /not authorized/)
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
  const passageContext = { ...context, sessionId: 'dock-session', operationId: 'traverse' }
  const passageRequest = { runId: passenger._id, runRevision: passenger.revision, presenceRevision: 0,
    dockId: link._id, passageId: link.passageId }
  await assert.rejects(replay.traverse(passageContext, passageRequest), /No verified physical crossing/)
  assert.equal(await crossings.countDocuments(), 0)
  crossingAllowed = true
  const crossed = await replay.traverse(passageContext, passageRequest)
  assert.equal(crossed.frame.supportId, target.bodyId)
  assert.deepEqual(crossed.frame.position, good.source.body.position)
  assert.deepEqual(await crossings.findOne({ _id: link._id }), { _id: link._id,
    positionM: good.source.body.position, velocityMps: good.source.body.velocity })
  assert.deepEqual(await replay.traverse(passageContext, passageRequest), crossed)
  assert.equal((await characters.findOne({ _id: 'run-a' })).ownedShipId, passenger.ownedShipId)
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
  await assert.rejects(replay.traverse({ ...passageContext, operationId: 'after-release' },
    { ...passageRequest, runRevision: crossed.runRevision }), /passage unavailable/)
  ownerNow += 2100
  const successor = new QualificationRegion(db, 'outpost', () => ownerNow)
  const takeover = await successor.recover()
  assert.equal(takeover.kind, 'active')
  assert.ok(takeover.fence > ownerSample.fence)
  await assert.rejects(replay.latch(context, request), /not authorized/)
  assert.equal(await constraints.countDocuments(), 0)
  assert.equal(await consumed.countDocuments(), 1)
  t.diagnostic(`fixture paid ${fundedQ} quanta over ${state.tick} ticks, with unchanged protected power`)
})
