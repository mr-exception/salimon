import assert from 'node:assert/strict'
import test from 'node:test'
import { createFlightKernel } from './flightPhysics/kernel.ts'
import { dot, length, normal } from './math.ts'
import { LandingAuthority, startingFlight, startingPower, type SiteConditions } from '../tests/landing-preview/authority.ts'
import { expected, pad, radius, source, spinRadPerS } from '../tests/landing-preview/publication.ts'

const survey: SiteConditions = { slopeDegrees: 0, obstruction: false, liquid: false, widthM: 12, depthM: 10 }

test('admission resolves the published site and rejects ineligible ground, charge or orbit without mutation', t => {
  for (const [override, reason] of [
    [{ slopeDegrees: 12 }, 'slope'], [{ obstruction: true }, 'obstruction'],
    [{ liquid: true }, 'liquid'], [{ widthM: 4 }, 'footprint'],
  ] as const) {
    const authority = new LandingAuthority(startingFlight, startingPower, { ...survey, ...override })
    const original = authority.snapshot()
    assert.deepEqual(authority.approve(pad, true), { kind: 'refused', reason })
    assert.deepEqual(authority.snapshot(), original)
  }
  const authority = new LandingAuthority()
  const original = authority.snapshot()
  assert.deepEqual(authority.approve(pad, false), { kind: 'refused', reason: 'approval' })
  assert.deepEqual(authority.approve({ ...pad, radialM: [0, 105, 0] }, true), { kind: 'refused', reason: 'site' })
  assert.deepEqual(authority.approve({ ...pad, reference: { ...pad.reference, version: 2 } }, true),
    { kind: 'refused', reason: 'site' })
  assert.deepEqual(authority.snapshot(), original)
  const empty = new LandingAuthority(startingFlight, { ...startingPower, freeQ: 83_099 })
  const underfunded = empty.snapshot()
  assert.deepEqual(empty.approve(pad, true), { kind: 'refused', reason: 'funding' })
  assert.deepEqual(empty.snapshot(), underfunded)
  t.diagnostic(JSON.stringify({ mode: 'landing', outcome: 'refused', requiredQ: 83_100,
    freeQ: underfunded.power.freeQ, inputQ: 0, netQ: 0, peakW: 0, protectedQ: underfunded.power.safetyQ }))
  const flyby = new LandingAuthority({ ...startingFlight, velocityMps: [30, 0, 0] })
  assert.deepEqual(flyby.approve(pad, true), { kind: 'refused', reason: 'orbit' })
  const wrongApproach = new LandingAuthority({ ...startingFlight,
    positionM: [0, 120, 0], velocityMps: [Math.sqrt(40_000 / 120), 0, 0] })
  assert.deepEqual(wrongApproach.approve(pad, true), { kind: 'refused', reason: 'approach' })
})

test('read-only forecast matches swept paid touchdown in the rotating canonical frame', t => {
  const authority = new LandingAuthority()
  const before = authority.snapshot()
  const forecast = authority.forecast(pad)
  assert.equal(forecast.kind, 'ready')
  assert.deepEqual(authority.snapshot(), before)
  assert.deepEqual(authority.approve(pad, true), forecast)
  const staged = authority.snapshot()
  for (let i = 0; i < 60; i++) {
    const waiting = authority.tick()
    assert.equal(waiting.spentQ, 0)
    assert.equal(waiting.handoff, undefined)
    assert.ok(length(waiting.flight.positionM) > radius + 19)
  }
  let current = authority.snapshot()
  let minPrecontact = Infinity
  let peakW = 0
  for (let i = 60; i < 1400 && current.phase === 'approach'; i++) {
    minPrecontact = Math.min(minPrecontact, length(current.flight.positionM) - radius)
    const previousSpend = current.spentQ
    current = authority.tick()
    peakW = Math.max(peakW, current.spentQ - previousSpend)
  }
  assert.equal(current.phase, 'landed')
  assert.ok(minPrecontact > 0)
  assert.ok(Math.abs(length(current.flight.positionM) - radius) < 1e-12)
  assert.equal(current.flight.epochS, forecast.durationS)
  assert.equal(current.spentQ, 83_100)
  assert.equal(forecast.reserveQ, current.spentQ + current.releasedQ)
  const netQ = startingPower.freeQ - current.power.freeQ
  assert.equal(netQ, current.spentQ)
  assert.equal(peakW, 6000)
  assert.equal(staged.power.freeQ, startingPower.freeQ - forecast.reserveQ)
  assert.equal(current.power.safetyQ, startingPower.safetyQ)
  assert.deepEqual(current.power.reservations, [])
  const handoff = current.handoff!
  assert.deepEqual(handoff.site, pad)
  assert.deepEqual(handoff.approach, forecast.touchdown)
  const [x, , z] = current.flight.positionM
  const [vx, vy, vz] = current.flight.velocityMps
  const independentRelative = [vx - spinRadPerS * z, vy, vz + spinRadPerS * x] as const
  assert.ok(Math.abs(length(independentRelative) - handoff.approach.relativeMps) < 1e-12)
  assert.ok(Math.abs(dot(independentRelative, normal(current.flight.positionM)) - handoff.approach.verticalMps) < 1e-12)
  assert.ok(length(current.flight.velocityMps) > 7 && handoff.approach.relativeMps < .75)
  assert.ok(Math.abs(handoff.approach.localM[0]) < 0.001)
  assert.equal(handoff.approach.frameId, pad.siteId + ':tangent:v1')
  assert.ok(handoff.spawn.localM.every(m => Math.abs(m) < 3))
  assert.ok(Math.abs(handoff.spawn.localM[0] - handoff.approach.localM[0]) >= 2.7 - 1e-12)
  assert.deepEqual(authority.tick(), current)
  assert.deepEqual(authority.approve(pad, true), { kind: 'refused', reason: 'orbit' })
  assert.deepEqual(authority.snapshot().handoff, handoff)
  t.diagnostic(JSON.stringify({ fixture: expected, site: pad.reference, durationS: current.flight.epochS,
    inputQ: current.spentQ, generationQ: 0, netQ, peakW, reservedQ: forecast.reserveQ,
    freeAtAdmissionQ: staged.power.freeQ, freeAtEndQ: current.power.freeQ, protectedQ: current.power.safetyQ,
    minSampledPrecontactClearanceM: minPrecontact, contactRadiusErrorM: Math.abs(length(current.flight.positionM) - radius),
    touchdownRelativeMps: handoff.approach.relativeMps, touchdownVerticalMps: handoff.approach.verticalMps,
    touchdownLocalM: handoff.approach.localM }))
})

test('cancel and blackout keep committed state and a failed contact never creates a handoff', t => {
  const cancelled = new LandingAuthority(), blackout = new LandingAuthority()
  const kernel = createFlightKernel(source, expected)
  let peakW = 0
  for (const authority of [cancelled, blackout]) {
    assert.equal(authority.approve(pad, true).kind, 'ready')
    let spentQ = 0
    for (let i = 0; i < 63; i++) {
      const state = authority.tick()
      peakW = Math.max(peakW, state.spentQ - spentQ)
      spentQ = state.spentQ
    }
  }
  const snapshot = cancelled.snapshot()
  assert.equal(cancelled.cancel(), true)
  assert.deepEqual(cancelled.snapshot().flight, snapshot.flight)
  assert.equal(cancelled.snapshot().power.freeQ, startingPower.freeQ - snapshot.spentQ)
  const passive = kernel.step(snapshot.flight, 1 / 60)
  const interrupted = blackout.tick(false)
  assert.equal(interrupted.phase, 'blackout')
  assert.equal(interrupted.spentQ, snapshot.spentQ)
  assert.ok(passive.kind !== 'rejected')
  assert.deepEqual(interrupted.flight, passive.state)
  let actual = interrupted
  while (actual.phase === 'blackout') {
    const from = actual.flight
    actual = blackout.tick()
    const step = kernel.step(from, 1 / 60)
    assert.ok(step.kind !== 'rejected')
    assert.deepEqual(actual.flight, step.state)
  }
  assert.equal(actual.phase, 'failed')
  assert.equal(actual.failure, 'unsafe-contact')
  assert.equal(actual.handoff, undefined)
  assert.ok(Math.abs(length(actual.flight.positionM) - radius) < 1e-12)
  assert.deepEqual(blackout.tick(), actual)
  const reservedQ = actual.power.reservations.reduce((sum, item) => sum + item.remainingQ, 0)
  const netQ = startingPower.freeQ - actual.power.freeQ - reservedQ
  assert.equal(netQ, actual.spentQ)
  assert.equal(actual.spentQ, 5100)
  assert.equal(peakW, 2550)
  assert.equal(actual.power.safetyQ, startingPower.safetyQ)
  t.diagnostic(JSON.stringify({ mode: 'landing', outcome: actual.failure, inputQ: actual.spentQ, netQ, peakW,
    freeQ: actual.power.freeQ, reservedQ, protectedQ: actual.power.safetyQ,
    contactRadiusErrorM: Math.abs(length(actual.flight.positionM) - radius) }))
})
