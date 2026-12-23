import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { test, type TestContext } from 'node:test'
import { createRelativeFlight, type RelativeFlightState, type TargetSample } from '../../../client/src/flightPhysics/relativeFlight.ts'
import { releaseFlight, validatePowerLedger } from '../../../client/src/flightPhysics/powerLedger.ts'
import { add, cross, length, rotateVector, scale, sub, type Vec3 } from '../../../client/src/math.ts'
import { freshModule, type ModuleDefinition } from '../../../client/src/moduleProgression.ts'
import type { StationDockingWorld, StationDockingDesign, openStationDocking as OpenStationDocking } from '../../src/docking/station-adapter.ts'
import type { Inertial, supportTransform as SupportTransform } from '../../src/world/support-frame.ts'

const require = createRequire(import.meta.url)
const { openStationDocking } = require('../../dist/docking/station-adapter') as { openStationDocking: typeof OpenStationDocking }
const { openShipDocking } = require('../../dist/docking/ship-adapter')
const { supportTransform } = require('../../dist/world/support-frame') as { supportTransform: typeof SupportTransform }
const { QualificationRegion, seedQualificationRegion } = require('../../dist/checkpoint-qualification/region')
const { openPresence } = require('../../dist/characters/presence')
const { setup } = require('../characters/pod-binding-fixture.cjs')
const { fixture, frame, command } = require('../characters/fixture.cjs')

// Every number below is a test fixture. None is an approved station, port or limit.
const zero: Vec3 = [0, 0, 0]
const x: Vec3 = [1, 0, 0]
const up: Vec3 = [0, 1, 0]
const spin: Vec3 = [0, 0.014, 0]
const drift: Vec3 = [0.6, 0, 0.1]
const stationId = 'station-a'
const source = { bodyId: 'ship-a', portId: 'nose' }
const target = { bodyId: stationId, portId: 'ring-west' }
const limits = { separationM: .2, relativeSpeedMps: .08, relativeRotationRadS: .03, axisErrorRad: .05, rollErrorRad: .05 }
// Ports held a few centimetres apart on one turning body still differ by omega x gap.
const rigid = { separationM: .2, relativeSpeedMps: 1e-3, relativeRotationRadS: 1e-9, axisErrorRad: .05, rollErrorRad: .05 }
const opening = { stationId, interfaceId: 'fixture-port', localUp: up, minimumClearanceM: 1, openingRadiusM: .6, openingHalfDepthM: .5 }
const design: StationDockingDesign = { contact: limits, attached: rigid, ports: [
  { ...opening, portId: 'ring-west', localOffsetM: [-5, 0, 0], localOutward: [-1, 0, 0] },
  { ...opening, portId: 'ring-east', localOffsetM: [5, 0, 0], localOutward: [1, 0, 0] },
] }

const pose = (position: Vec3, velocity: Vec3, angularVelocity: Vec3, orientation: Inertial['orientation']): Inertial => ({
  version: 1, kind: 'open-space', regionId: 'outpost', supportId: 'fixture-inertial', gravityModelId: 'fixture-gravity',
  position, velocity, angularVelocity, orientation })
/** Body axes are x = heading and y = up. Valid for the small turns used here. */
function attitude(heading: Vec3, bodyUp: Vec3): Inertial['orientation'] {
  const side = cross(heading, bodyUp)
  const w = Math.sqrt(1 + heading[0] + bodyUp[1] + side[2]) / 2
  const q = [(bodyUp[2] - side[1]) / (4 * w), (side[0] - heading[2]) / (4 * w), (heading[1] - bodyUp[0]) / (4 * w), w] as const
  const size = Math.hypot(...q)
  return [q[0] / size, q[1] / size, q[2] / size, q[3] / size]
}
const stationAt = (tick: number) => pose(scale(drift, tick / 60), drift, spin, attitude(rotateVector(x, spin, tick / 60), up))

const module: ModuleDefinition = { id: 'fixture-thruster', kind: 'thruster', baseDurability: '1000000/1', wearPerUnit: '1/1' }
const actuation = { aheadWatts: 1500, reverseWatts: 900, rotationWatts: 180, torqueNm: 450, maxAngularSpeedRadS: 2, priority: 1, module }
const tuning = { positionGain: .8, velocityGain: 1.7, orientationGain: 3, approachSpeedMps: 4, alignmentRad: .35,
  positionToleranceM: .12, velocityToleranceMps: .06, orientationToleranceRad: .03, angularVelocityToleranceRadS: .03 }
const program = { id: 'terminal-approach', kind: 'rendezvous', targetId: stationId,
  targetLocalOffsetM: [0, 0, -6] as Vec3, clearanceM: 1 } as const
/** Close in, settle on the moving port, then match the station's attitude and turn rate. */
const phases = [{ program, ticks: 1400 }, { program: { ...program, kind: 'hold-position' as const }, ticks: 600 },
  { program: { id: program.id, kind: 'match-orientation' as const, targetId: stationId, clearanceM: 1 }, ticks: 600 }]
const sample = (_id: string, tick: number, epochS: number): TargetSample => ({ id: stationId, tick, epochS,
  frameId: 'fixture-inertial', radiusM: 2, positionM: scale(drift, epochS), velocityMps: drift, accelerationMps2: zero,
  rotation: { heading: rotateVector(x, spin, epochS), up, omega: spin }, angularAccelerationRadS2: zero })
const environment = { target: sample, checkEpoch: () => {}, gravity: () => zero, sweep: () => null }

/** Fly the real paid approach to the turning port. */
function approachFlight() {
  const flight = createRelativeFlight(environment, actuation, tuning)
  const start: Vec3 = [-9, 0, 0]
  const initial: RelativeFlightState = { tick: 0, flight: { frameId: 'fixture-inertial', epochS: 0, positionM: start,
    velocityMps: add(drift, cross(spin, start)), massKg: 100 }, rotation: { heading: x, up, omega: spin },
    inertiaKgM2: 100, hullRadiusM: 1, power: { version: 1, revision: 0, capacityQ: 101000, freeQ: 100000,
      safetyQ: 1000, safetyTargetQ: 1000, reservations: [] }, actuator: freshModule(module), program: null }
  let state = initial
  let requestedQ = 0, fundedQ = 0
  for (const phase of phases) {
    const admitted = flight.admit(state, phase.program, 30000, phase.ticks)
    assert.equal(admitted.feasible, true, phase.program.kind)
    state = admitted.state
    let outcome: string | undefined
    for (const end = state.tick + phase.ticks; state.program && state.tick < end;) {
      const next = flight.step(state, state.tick + 1)
      ;({ state, outcome } = next)
      requestedQ += next.requestedQ
      fundedQ += next.fundedQ
    }
    if (phase.program.kind === 'hold-position') {
      assert.equal(outcome, undefined)
      state = { ...state, program: null, power: releaseFlight(state.power, state.power.revision, program.id).state }
    } else assert.equal(outcome, 'complete')
  }
  assert.ok(fundedQ > 0)
  assert.equal(fundedQ, requestedQ)
  assert.equal(validatePowerLedger(initial.power) - validatePowerLedger(state.power), fundedQ)
  const started = flight.admit(initial, program, 30000, 1400).state
  const broke = flight.step({ ...started, power: { ...started.power,
    reservations: started.power.reservations.map(item => ({ ...item, remainingQ: 0 })) } }, 1)
  assert.equal(broke.outcome, 'insufficient-energy')
  return { state, requestedQ, fundedQ, broke }
}
const flown = approachFlight()
const dockTick = flown.state.tick
const shipPose = pose(flown.state.flight.positionM, flown.state.flight.velocityMps, flown.state.rotation.omega,
  attitude(flown.state.rotation.heading, flown.state.rotation.up))

const near = (actual: readonly number[], expected: readonly number[], tolerance = 1e-9) => actual.forEach((value, i) =>
  assert.ok(Math.abs(value - expected[i]!) < tolerance, `${actual} differs from ${expected}`))
const nose = { portId: 'nose', localOffsetM: x, localOutward: x, localUp: up, interfaceId: 'fixture-port', operational: true, occupied: false }

async function scenario(t: TestContext) {
  const env = await setup(t, fixture)
  const { db, authority, runs, seed } = env
  await seed('a', 'online')
  const expiresAt = new Date(Date.now() + 60_000)
  await db.collection('accounts').insertOne({ _id: 'account-a', status: 'active', verificationDeadline: expiresAt })
  await db.collection('sessions').insertOne({ _id: 'dock-session', accountId: 'account-a', expiresAt })
  await runs.execute(command('fixture-position'), async records => {
    const run = await records.setFrame(await records.run('run-a'), frame('ship-local', source.bodyId))
    await openPresence(db).change(run, null, { state: 'online', sessionId: 'dock-session' }, records.session)
    return { positioned: true }
  })
  let ownerNow = 0
  await seedQualificationRegion(db, 'outpost', ownerNow)
  const region = new QualificationRegion(db, 'outpost', () => ownerNow)
  let owner = await region.recover()
  async function advanceTo(tick: number) {
    const end = Math.ceil(tick * 1000 / 60)
    while (ownerNow < end) {
      ownerNow = Math.min(ownerNow + 1000, end)
      owner = await region.pulse()
      assert.equal(owner.kind, 'active')
    }
    assert.equal(owner.tick, String(tick))
  }
  const liveTick = () => ({ tick: owner.tick as string, fence: owner.fence as number })
  const context = (operationId: string, account = 'account-a') => {
    const { intent: _intent, ...base } = command(operationId, account)
    return { ...base, tick: liveTick() }
  }

  const constraints = db.collection('fixture_constraints')
  const motions = db.collection('fixture_motion')
  const releases = db.collection('fixture_releases')
  // Mutable physical facts of the fixture world.
  const facts = { permitted: true, attach: true, detach: true, publish: true, passageClear: true, portOperational: true,
    portOccupied: false, clearanceM: 2, support: {} as Record<string, unknown>, shipBody: {} as Partial<Inertial>,
    approach: {} as Record<string, unknown>, avatar: null as Inertial | null }
  const support = () => ({ stationId, tick: liveTick(), available: true, pose: stationAt(Number(owner.tick)), ...facts.support })
  /** The attached ship turns and translates with the station as one rigid body. */
  async function attached(link: { _id: string; source: { bodyId: string } }, session: unknown) {
    const row = await constraints.findOneAndUpdate({ _id: link._id }, { $inc: { reads: 1 } }, { session, returnDocument: 'after' })
    if (!row || !facts.permitted) return null
    const station = supportTransform('ship-local', link.source.bodyId, stationAt(Number(owner.tick)))
    const body = station.toInertial(row.frame, { velocity: zero, angularVelocity: zero, orientation: row.orientation })
    return { ship: { ...nose, ...link.source, bodyKind: 'ship' as const, occupied: true, tick: liveTick(), body: { ...body, ...facts.shipBody } },
      station: support(), portOperational: facts.portOperational, passageClear: facts.passageClear }
  }
  const gate = authority(db)
  /** ship-a flew here. Any other ship is placed at the mirrored attitude for the requested port. */
  function arriving(request: { source: { bodyId: string }; target: { portId: string } }) {
    if (request.source.bodyId === source.bodyId || request.target.portId === target.portId) return shipPose
    return supportTransform('ship-local', request.source.bodyId, stationAt(dockTick)).toInertial(
      { version: 1, kind: 'ship-local', regionId: 'outpost', supportId: request.source.bodyId, position: [6, 0, 0] },
      { velocity: zero, angularVelocity: zero, orientation: [0, 1, 0, 0] })
  }
  const world: StationDockingWorld = {
    async authorize(request, session) {
      return request.tick.tick === owner.tick && request.tick.fence === owner.fence &&
        await region.guardFixtureWrite(request.regionId, owner, session) && await gate.authorize(request, session)
    },
    async validateFrame() { return true },
    async lockStationSupport() { return support() },
    async lockTerminalContact(_context, request) {
      if (!facts.permitted) return null
      const body = arriving(request)
      return { ship: { ...nose, ...request.source, bodyKind: 'ship', body, tick: liveTick() }, station: support(),
        portOperational: facts.portOperational, portOccupied: facts.portOccupied, clearanceM: facts.clearanceM,
        passageId: `passage-${request.target.portId}`, approach: { operationId: program.id, tick: liveTick(),
          source: { ...request.source, pose: body }, target: { ...request.target, pose: stationAt(dockTick) },
          outcome: 'complete', requestedQ: flown.requestedQ, fundedQ: flown.fundedQ, ...facts.approach } }
    },
    async installConstraint(_context, link, session) {
      const { frame, motion } = supportTransform('ship-local', link.source.bodyId, stationAt(dockTick)).toLocal(arriving(link))
      await constraints.insertOne({ _id: link._id, frame, orientation: motion.orientation }, { session })
      return facts.attach
    },
    async lockCrossing(_context, link, _run, session) {
      const pair = await attached(link, session)
      return pair && facts.avatar && { ...pair, avatar: facts.avatar }
    },
    async commitMotion(request, run, destination, motion, session) {
      await motions.insertOne({ _id: request.operationId, runId: run._id, destination, motion }, { session })
      return facts.publish
    },
    lockAttached: async (_context, link, session) => attached(link, session),
    async releaseConstraint(_context, link, release, session) {
      await releases.insertOne({ _id: link._id, source: release.source.detached, target: release.target.detached }, { session })
      return (await constraints.deleteOne({ _id: link._id }, { session })).deletedCount === 1 && facts.detach
    },
  }
  const request = { source, target, approachId: program.id }
  const docking = openStationDocking(db, world, design)
  const readRun = () => db.collection('characters').findOne({ _id: 'run-a' })
  const actor = (operationId: string) => ({ ...context(operationId), sessionId: 'dock-session' })
  const wanted = async (link: { _id: string; passageId: string }) => ({ runId: 'run-a', dockId: link._id, passageId: link.passageId,
    runRevision: (await readRun()).revision, presenceRevision: 0 })
  /** Someone walking at 1.2 m/s through the opening, slightly off its centre. */
  const walking = (local: Vec3 = [-5.1, .1, 0], velocity: Vec3 = [1.2, 0, 0]) =>
    supportTransform('station-local', stationId, stationAt(Number(owner.tick))).toInertial(
      { version: 1, kind: 'station-local', regionId: 'outpost', supportId: stationId, position: local },
      { velocity, angularVelocity: zero, orientation: [0, 0, 0, 1] })
  return { ...env, db, world, docking, facts, request, context, actor, wanted, walking, readRun, advanceTo, liveTick,
    constraints, motions, releases, expireOwner: () => { ownerNow += 2100; return new QualificationRegion(db, 'outpost', () => ownerNow) },
    occupancy: () => db.collection('docking_port_occupancy').countDocuments() }
}

test('a paid approach latches one turning station port, and every unproven contact leaves both ports free', async t => {
  const { db, docking, world, facts, request, context, advanceTo, constraints, occupancy } = await scenario(t)
  await advanceTo(dockTick)
  const refused = async (id: string, change: Partial<typeof facts>, reason = /No verified funded/, wanted = request) => {
    const before = { ...facts }
    Object.assign(facts, change)
    await assert.rejects(docking.latch(context(id), wanted), reason, id)
    Object.assign(facts, before)
    assert.equal(await occupancy(), 0)
    assert.equal(await constraints.countDocuments(), 0)
  }
  await refused('no-permission', { permitted: false })
  await refused('underfunded', { approach: { outcome: 'insufficient-energy', requestedQ: flown.broke.requestedQ, fundedQ: flown.broke.fundedQ } })
  await refused('part-paid', { approach: { fundedQ: flown.fundedQ - 1 } })
  await refused('stale-approach', { approach: { tick: { ...context('x').tick, tick: '1' } } })
  await refused('no-clearance', { clearanceM: .9 })
  await refused('unmeasured-clearance', { clearanceM: NaN })
  await refused('port-failed', { portOperational: false })
  await refused('port-busy', { portOccupied: true })
  await refused('stale-support', { support: { tick: { ...context('x').tick, tick: '1' } } }, /support unavailable/)
  await refused('foreign-support', { support: { stationId: 'station-b' } }, /support unavailable/)
  await refused('lost-support', { support: { available: false } }, /support unavailable/)
  await refused('unauthored-port', {}, /No verified funded/, { ...request, target: { ...target, portId: 'unknown' } })
  // The port has turned away since the ship last matched it.
  await refused('turned-port', { support: { pose: stationAt(dockTick + 600) }, approach: { target: { ...target, pose: stationAt(dockTick + 600) } } })
  await refused('constraint-refused', { attach: false }, /constraint changed/)
  assert.equal(await db.collection('docking_consumed_approaches').countDocuments(), 0)
  await assert.rejects(docking.latch({ ...context('stale-tick'), tick: { ...context('x').tick, tick: '1' } }, request), /not authorized/)

  const rival = { ...request, source: { ...source, bodyId: 'ship-c' } }
  const race = await Promise.allSettled([docking.latch(context('first'), request), docking.latch(context('rival', 'account-c'), rival)])
  assert.equal(race.filter(result => result.status === 'fulfilled').length, 1)
  const lost = race.find(result => result.status === 'rejected') as PromiseRejectedResult
  assert.match(lost.reason.message, /port already occupied/)
  assert.equal(await occupancy(), 2)
  const won = race[0]!.status === 'fulfilled'
  const link = (race[won ? 0 : 1] as PromiseFulfilledResult<{ _id: string }>).value
  const reopened = openStationDocking(db, world, design)
  assert.deepEqual(await reopened.latch(won ? context('first') : context('rival', 'account-c'), won ? request : rival), link)
  assert.equal(await constraints.countDocuments(), 1)

  // The station's other port stays available to another ship.
  await docking.latch(context('east', 'account-c'), { source: { ...source, bodyId: 'ship-d' }, target: { ...target, portId: 'ring-east' }, approachId: program.id })
  assert.equal(await occupancy(), 4)
  t.diagnostic(`fixture paid ${flown.fundedQ} quanta over ${dockTick} ticks to a port moving ${length(cross(spin, [-5, 0, 0])).toFixed(3)} m/s around the station`)
})

test('walking through the turning passage keeps physical position, motion and ownership in both directions', async t => {
  const { db, docking, world, facts, request, context, actor, wanted, walking, readRun, advanceTo, motions } = await scenario(t)
  await advanceTo(dockTick)
  const link = await docking.latch(context('latch'), request)
  const before = await readRun()
  await advanceTo(dockTick + 300)
  facts.avatar = walking()
  const refused = async (id: string, change: Partial<typeof facts>, reason = /No verified physical crossing/) => {
    const held = { ...facts }
    Object.assign(facts, change)
    await assert.rejects(docking.traverse(actor(id), await wanted(link)), reason, id)
    Object.assign(facts, held)
    assert.deepEqual(await readRun(), before)
    assert.equal(await motions.countDocuments(), 0)
  }
  await refused('denied', { permitted: false })
  await refused('blocked', { passageClear: false })
  await refused('port-failed', { portOperational: false })
  await refused('beside-opening', { avatar: walking([-5.1, .7, 0]) })
  await refused('beyond-opening', { avatar: walking([-4, 0, 0]) })
  await refused('separated', { shipBody: { velocity: zero } })
  await refused('unpublished', { publish: false })
  await refused('stale-support', { support: { tick: { ...context('x').tick, tick: '1' } } }, /support unavailable/)
  await refused('foreign-support', { support: { stationId: 'station-b' } }, /support unavailable/)
  await refused('lost-support', { support: { available: false } }, /support unavailable/)
  // A ship-to-ship service cannot use or release a station dock.
  const ships = openShipDocking(db, { ...world, cross: async () => frame('ship-local', stationId), lockAttachedShips: async () => null })
  await assert.rejects(ships.traverse(actor('as-ship'), await wanted(link)), /passage unavailable/)
  await assert.rejects(ships.undock(context('ship-release'), link._id), /No verified docking release/)

  const step = await wanted(link)
  const aboard = await docking.traverse(actor('enter'), step)
  assert.equal(aboard.frame.kind, 'station-local')
  assert.equal(aboard.frame.supportId, stationId)
  near(aboard.frame.position, [-5.1, .1, 0])
  const entered = await motions.findOne({ _id: 'enter' })
  near(entered.motion.velocity, [1.2, 0, 0])
  // Independent rigid-body check at this tick: the avatar is where it was, moving as it was.
  const station = stationAt(dockTick + 300)
  const heading = rotateVector(x, spin, (dockTick + 300) / 60)
  const offset = add(scale(heading, aboard.frame.position[0]), scale(up, aboard.frame.position[1]))
  near(add(station.position, offset), facts.avatar!.position)
  near(add(add(drift, cross(spin, offset)), scale(heading, 1.2)), facts.avatar!.velocity)
  assert.deepEqual(await docking.traverse(actor('enter'), step), aboard)
  assert.equal(await motions.countDocuments(), 1)

  await advanceTo(dockTick + 420)
  facts.avatar = walking([-5.1, .1, 0], [-1.2, 0, 0])
  facts.support = { available: false }
  await assert.rejects(docking.traverse(actor('unsupported'), await wanted(link)), /support unavailable/)
  facts.support = {}
  const returned = await docking.traverse(actor('leave'), await wanted(link))
  assert.equal(returned.frame.kind, 'ship-local')
  assert.equal(returned.frame.supportId, source.bodyId)
  // The ship's nose port is one metre ahead of its origin, and the avatar is still in the opening.
  assert.ok(length(sub(returned.frame.position, x)) < .5)
  const { frame: _frame, revision: _revision, ...identity } = await readRun()
  const { frame: _oldFrame, revision: _oldRevision, ...original } = before
  assert.deepEqual(identity, original)
})

test('release waits for a clear passage and a rigid pair, then keeps the motion the station gave the ship', async t => {
  const { db, docking, world, facts, request, context, actor, wanted, walking, readRun, advanceTo, constraints, motions, releases,
    occupancy, expireOwner } = await scenario(t)
  await advanceTo(dockTick)
  const link = await docking.latch(context('latch'), request)
  await advanceTo(dockTick + 600)
  const refused = async (id: string, change: Partial<typeof facts>, reason = /No verified docking release/) => {
    const held = { ...facts }
    Object.assign(facts, change)
    await assert.rejects(docking.undock(context(id), link._id), reason, id)
    Object.assign(facts, held)
    assert.equal(await occupancy(), 2)
    assert.equal(await constraints.countDocuments(), 1)
    assert.equal(await releases.countDocuments(), 0)
  }
  await refused('denied', { permitted: false })
  await refused('someone-crossing', { passageClear: false })
  await refused('not-rigid', { shipBody: { velocity: drift } })
  await refused('uncertain', { detach: false }, /Docking release changed/)
  await refused('lost-support', { support: { available: false } }, /support unavailable/)

  // A crossing and a release at the same moment are ordered: nobody crosses a released dock.
  facts.avatar = walking()
  const crossing = await wanted(link)
  const [walked, released] = await Promise.allSettled([docking.traverse(actor('walk'), crossing), docking.undock(context('release'), link._id)])
  assert.equal(released.status, 'fulfilled')
  if (walked.status === 'rejected') assert.match(walked.reason.message, /passage unavailable/)
  assert.equal(await motions.countDocuments(), walked.status === 'fulfilled' ? 1 : 0)
  assert.equal((await readRun()).frame.kind, walked.status === 'fulfilled' ? 'station-local' : 'ship-local')
  assert.equal(await occupancy(), 0)
  assert.equal(await constraints.countDocuments(), 0)

  const row = await releases.findOne({ _id: link._id })
  const station = stationAt(dockTick + 600)
  assert.deepEqual(row.target, station)
  // Hand calculation of rigid motion: v = v_station + omega x r, not merely the station's velocity.
  const arm = sub(row.source.position, station.position)
  assert.ok(Math.abs(length(arm) - 6) < .2)
  near(row.source.velocity, add(drift, cross(spin, arm)))
  near(row.source.angularVelocity, spin)
  assert.ok(length(sub(row.source.velocity, drift)) > .08)
  assert.deepEqual(await docking.undock(context('release'), link._id), { dockId: link._id })
  assert.equal(await releases.countDocuments(), 1)
  await assert.rejects(docking.traverse(actor('after-release'), await wanted(link)), /passage unavailable/)
  await assert.rejects(docking.undock(context('again'), link._id), /No verified docking release/)

  const successor = expireOwner()
  const takeover = await successor.recover()
  assert.equal(takeover.kind, 'active')
  await assert.rejects(openStationDocking(db, world, design).latch(context('old-owner'), request), /not authorized/)
  assert.equal(await occupancy(), 0)
})

test('authored ports need distinct identities and valid geometry', () => {
  const world = {} as StationDockingWorld
  const [port] = design.ports
  const open = (change: object) => () => openStationDocking({ collection: () => ({}) } as never,
    { ...world, authorize() {}, validateFrame() {}, releaseConstraint() {} } as never, { ...design, ...change })
  assert.doesNotThrow(open({}))
  assert.throws(open({ ports: [port, port] }), /Duplicate station port/)
  for (const change of [{ localUp: [1, 0, 0] }, { localOffsetM: [0, NaN, 0] }, { minimumClearanceM: 0 }, { openingRadiusM: -1 }]) {
    assert.throws(open({ ports: [{ ...port, ...change }] }), /Invalid station port geometry/)
  }
  assert.throws(open({ attached: { ...rigid, relativeSpeedMps: NaN } }), /Invalid docking contact limits/)
})
