import assert from 'node:assert/strict'
import test from 'node:test'
import type { Vec3 } from '../../src/world/vector.ts'
import { runStabilizers } from './stabilizers.mts'

const yaw: Vec3 = [0, 0, 1], tumble: Vec3 = [1, 1, 1]

test('one unit stops the turn of a loaded Scout within the approved time, energy and wear', () => {
  for (const [degreesPerS, minutes, energyJ, wear] of [[1, 1.1, 32_000, 16], [5, 4.3, 140_000, 65]] as const) for (const axis of [yaw, tumble]) {
    const run = runStabilizers({ program: 'stop', degreesPerS, axis, delivered: 0.9, massKg: 105_000 })
    assert.ok(run.settled && run.left < 1e-5 && run.minutes < minutes && run.energyJ < energyJ && run.worstWear < wear, JSON.stringify(run))
  }
  const one = runStabilizers({ program: 'stop', degreesPerS: 5, axis: tumble }), four = runStabilizers({ program: 'stop', degreesPerS: 5, axis: tumble, count: 4 })
  assert.ok(four.minutes < one.minutes / 3 && four.worstWear < one.worstWear / 3)
})

test('units also match the turn of the station and point a Scout like another one', () => {
  const turn: Vec3 = [0, 0, Math.PI / 180]
  assert.ok(runStabilizers({ program: 'match', degreesPerS: 0, count: 4, turn }).settled)
  assert.ok(runStabilizers({ program: 'align', degreesPerS: 0, count: 4, tiltDeg: 90 }).settled)
})

test('a unit without energy leaves the turn as it is', () => {
  const run = runStabilizers({ program: 'stop', degreesPerS: 1, chargeJ: 0 })
  assert.ok(!run.settled && run.energyJ === 0 && Math.abs(run.left - Math.PI / 180) < 1e-12)
})
