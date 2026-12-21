import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createRequire } from 'node:module'
import { stepRemoteStabilization } from '../../src/stabilization/remote-stabilization.ts'
import { advanceRemoteBody, attitudeError, zero } from '../../src/stabilization/rigid-body.ts'
import { add, cross, length, rotateVector, scale, type Vec3 } from '../../src/world/vector.ts'
import { validatePowerLedger } from '../../src/power/powerLedger.ts'
import { body, continuing, deploy, deployment, heading, input, mount, rating, stop, up } from './stabilization-fixture.mts'

test('deployment charges the actual Core and keeps one unique mounted unit with verified frame and permission', () => {
  const opening = input('1')
  for (const proof of [
    { ...deployment('1'), allowed: false },
    { ...deployment('1'), placementVerified: false },
    { ...deployment('1'), frameId: 'other' },
    { ...deployment('1'), fromM: [-200, 0, 0] as Vec3 },
    { ...deployment('1'), originShip: 'other' },
  ]) assert.throws(() => stepRemoteStabilization({ ...opening, deployment: proof }, deploy), /deployment denied|out of range/)
  assert.throws(() => stepRemoteStabilization({ ...opening, target: { ...opening.target!, permitted: false } }, deploy), /denied/)
  const unfunded = stepRemoteStabilization({ ...opening, power: { ...opening.power, freeQ: 19 } }, deploy)
  assert.equal(unfunded.deployedQ, 0)
  assert.equal(unfunded.module.units[0]!.custody.kind, 'stored')
  const result = stepRemoteStabilization(opening, deploy)
  assert.equal(result.deployedQ, 20)
  assert.deepEqual(result.module.units[0]!.custody, { kind: 'mounted', targetId: 'target', mountId: 'mount-1', frameId: 'inertial' })
  assert.equal(result.module.units[1]!.custody.kind, 'stored')
  assert.deepEqual(result.target, opening.target!.body)
  assert.equal(validatePowerLedger(opening.power) - validatePowerLedger(result.power.state), 20)
  assert.equal(result.power.state.safetyQ, 100)
  assert.throws(() => stepRemoteStabilization(input('1', result.module), continuing), /tick/)
  const next = input('2', result.module)
  const secondProof = { ...deployment('2'), ...mount('2', 'thruster-2', 'mount-2') }
  assert.throws(() => stepRemoteStabilization({ ...next, deployment: secondProof },
    { ...deploy, unitId: 'thruster-2', mountId: 'mount-2' }), /denied/)
  const upgraded = stepRemoteStabilization({ ...next, module: { ...next.module, ratingRevision: 'fixture-mount-v2' }, deployment: secondProof,
    rating: { ...rating, revision: 'fixture-mount-v2', maxAttached: 2 } },
    { ...deploy, unitId: 'thruster-2', mountId: 'mount-2' })
  assert.deepEqual(upgraded.module.units.map(unit => unit.id), result.module.units.map(unit => unit.id))
  assert.ok(upgraded.module.units.every(unit => unit.custody.kind === 'mounted'))
})

test('steady, slow and fast targets brake deterministically with finite power, wear and opposing torque', () => {
  for (const speed of [0, 0.04, 1.2]) {
    const opening = input('1', undefined, body([0, speed, 0]))
    let result = stepRemoteStabilization(opening, deploy)
    let spent = result.deployedQ
    for (let tick = 2; tick < 280; tick++) {
      const current = input(String(tick), result.module, result.target!)
      const fuel = result.power.state
      const next = { ...current, power: fuel }
      const intent = tick === 2 ? stop : continuing
      result = stepRemoteStabilization(next, intent)
      assert.deepEqual(result, stepRemoteStabilization(next, intent))
      spent += result.firedQ
      assert.equal(result.power.state.safetyQ, 100)
      assert.ok(result.firedQ <= rating.maxWatts)
      if (!result.module.program) break
    }
    assert.ok(length(result.target!.omega) <= rating.rateTolerance)
    assert.equal(validatePowerLedger(opening.power) - validatePowerLedger(result.power.state), spent)
    assert.ok(speed === 0 ? spent === 20 : spent > 20)
    const [n, d] = result.module.units[0]!.durability.split('/').map(BigInt)
    assert.equal(n! * 3n, (150000n - BigInt(spent - 20)) * d!)
  }
  const moving = body([0, 0.6, 0])
  const mounted = stepRemoteStabilization(input('1'), deploy).module
  const next = input('2', mounted, moving)
  const opposed = stepRemoteStabilization({ ...next, target: { ...next.target!, external: { torqueNm: [0, 120, 0], forceN: zero } } }, stop)
  assert.equal(opposed.status, 'reduced')
  assert.equal(opposed.firedQ, 60)
  assert.ok(opposed.target!.omega[1] > moving.omega[1])
  const heavier = stepRemoteStabilization(input('2', mounted, { ...moving, inertiaKgM2: [120, 120, 120] }), stop)
  const lighter = stepRemoteStabilization(next, stop)
  assert.ok(Math.abs((moving.omega[1] - heavier.target!.omega[1]) * 2 - (moving.omega[1] - lighter.target!.omega[1])) < 1e-12)
})

test('installed failures and energy limits truthfully reduce or interrupt stabilization without losing identity', () => {
  const module = stepRemoteStabilization(input('1'), deploy).module
  const opening = input('2', module, body([0, 0.5, 0]))
  const derated = stepRemoteStabilization({ ...opening, mounts: [{ ...mount('2'), condition: 'damaged', derating: 0.25 }] }, stop)
  assert.equal(derated.firedQ, 15)
  assert.equal(derated.status, 'reduced')
  const partial = stepRemoteStabilization({ ...opening, power: { ...opening.power, freeQ: 12 } }, stop)
  assert.equal(partial.firedQ, 12)
  assert.equal(partial.module.units[0]!.durability, '49996/1')
  assert.equal(partial.power.state.safetyQ, 100)
  const live = stepRemoteStabilization(opening, stop)
  assert.ok(live.module.program)
  const active = input('3', live.module, live.target!)
  for (const lost of [
    { ...active, mounts: [] },
    { ...active, mounts: [{ ...mount('3'), condition: 'destroyed' as const }] },
    { ...active, target: null },
    { ...active, target: { ...active.target!, permitted: false } },
    { ...active, target: { ...active.target!, frameId: 'other' } },
  ]) {
    const result = stepRemoteStabilization(lost, continuing)
    assert.equal(result.status, 'interrupted')
    assert.equal(result.firedQ, 0)
    assert.equal(result.module.units[0]!.id, 'thruster-1')
    assert.equal(result.module.units[0]!.custody.kind, 'unavailable')
    assert.equal(result.module.program, null)
  }
  for (const exhausted of [
    { ...active, power: { ...active.power, freeQ: 0 } },
    { ...active, rating: { ...rating, poweredTicks: 1 } },
    { ...active, module: { ...active.module, units: active.module.units.map(unit => ({ ...unit, durability: '0/1' })) } },
  ]) {
    const result = stepRemoteStabilization(exhausted, continuing)
    assert.equal(result.status, 'interrupted')
    assert.equal(result.firedQ, 0)
    assert.deepEqual(result.target!.omega, active.target!.body.omega)
  }
})

test('match, align and maintain use a live same-frame reference without snapping physical attitude', () => {
  const module = stepRemoteStabilization(input('1'), deploy).module
  for (const kind of ['match', 'align', 'maintain'] as const) {
    let current = body()
    let state = module
    let power = input('1').power
    const wanted: Vec3 = [0, 0.08, 0]
    const referenceTurn = kind === 'match' ? wanted : zero
    for (let tick = 2; tick < 850; tick++) {
      const at = String(tick)
      const reference = { id: 'scout', frameId: 'inertial', tick: at, omega: referenceTurn,
        heading: rotateVector(heading, [0, 1, 0], Math.PI / 3), up }
      const program = { kind, targetId: 'target', referenceId: 'scout', relative: { heading, up } }
      const step = stepRemoteStabilization({ ...input(at, state, current), power, reference },
        tick === 2 ? { kind: 'program', program } : continuing)
      if (tick === 2) assert.ok(length(attitudeError(step.target!, reference)) > 1)
      state = step.module
      current = step.target!
      power = step.power.state
      if (step.status === 'settled') {
        if (kind === 'match') assert.ok(Math.abs(wanted[1] - current.omega[1]) <= rating.rateTolerance)
        else assert.ok(length(attitudeError(current, reference)) <= rating.angleTolerance + 0.001)
        assert.equal(!!state.program, kind === 'maintain')
        break
      }
      if (tick === 849) assert.fail(kind + ' did not settle')
    }
  }
})

const { measureDockContact } = createRequire(import.meta.url)('../../dist/docking/contact.js') as
  typeof import('../../src/docking/contact.ts')

test('a remote brake brings an otherwise compatible fixture port inside the docking envelope', t => {
  const spinning = body([0, 1.4, 0])
  let coast = spinning
  let mounted = stepRemoteStabilization(input('1', undefined, spinning), deploy)
  let ship = body()
  const idle = { forceN: zero, torqueNm: zero }
  for (let tick = 2; tick <= 125; tick++) {
    // The approach ship's synthetic 18 Nm rating cannot match 1.4 rad/s
    // inside this window even at full torque.
    ship = advanceRemoteBody(ship, { forceN: zero, torqueNm: [0, 18, 0] }, idle)
    coast = advanceRemoteBody(coast, idle, idle)
    const next = input(String(tick), mounted.module, mounted.target!)
    mounted = stepRemoteStabilization({ ...next, power: mounted.power.state, target: { ...next.target!, kind: 'station' } },
      tick === 2 ? stop : continuing)
  }
  const limits = { separationM: 0.05, relativeSpeedMps: 0.05, relativeRotationRadS: rating.rateTolerance,
    axisErrorRad: 0.01, rollErrorRad: 0.01 }
  const measure = (target: ReturnType<typeof body>, omega: Vec3) => {
    const offset = scale(target.heading, 2)
    const port = { regionId: 'fixture-region', frameId: 'inertial', tick: { fence: 1, tick: '125' },
      bodyId: 'target', portId: 'fixture-port', bodyKind: 'station' as const, operational: true, occupied: false,
      interfaceId: 'fixture-interface', positionM: add(target.positionM, offset),
      pointVelocityMps: add(target.velocityMps, cross(target.omega, offset)),
      angularVelocityRadS: target.omega, outward: target.heading, up: target.up }
    // Hold the other preconditions at a qualified rendezvous pose in both
    // comparisons. Only the angular-rate control differs.
    return measureDockContact({ ...port, bodyId: 'scout', bodyKind: 'ship', outward: scale(port.outward, -1),
      angularVelocityRadS: omega, positionM: add(port.positionM, scale(port.outward, 0.02)) }, port, limits)
  }
  const shipOnly = measure(coast, ship.omega)
  const stabilized = measure(mounted.target!, zero)
  assert.equal(shipOnly.eligible, false)
  assert.equal(stabilized.eligible, true)
  assert.ok(shipOnly.measurements!.relativeRotationRadS > 0.7)
  assert.ok(stabilized.measurements.relativeRotationRadS <= rating.rateTolerance)
  t.diagnostic('fixture angular-speed mismatch ' + shipOnly.measurements!.relativeRotationRadS.toFixed(5) +
    ' rad/s ship-only, ' + stabilized.measurements.relativeRotationRadS.toFixed(5) + ' rad/s after target braking')
})
